import { api, STEP_UP_EVENT } from './api'
import type { AssistantChoice, AssistantConversation, AssistantEvent, AssistantFolder, AssistantProfile, AssistantSummary, AssistantTurn } from '../types'

// One assistant conversation shared by the Assistant tab and the chat button
// (bottom right): asking in either adds a turn to the same chat, streamed in
// both places. Module state, not React state, so it survives the tab being
// unmounted while an answer streams. Everything is dropped on lock.

// profile = the agent that answers this chat ("assistant" does things and browses, "personal" reads private data);
// null while a new chat has not been routed yet. The two agents keep their own tools: a chat has exactly one.
// draft tells new chats apart while they have no id yet.
export type Chat = { id: string | null; draft?: string; title: string; turns: AssistantTurn[]; profile: AssistantProfile | null }
let drafts = 0
const newChat = (): Chat => ({ id: null, draft: `draft-${++drafts}`, title: 'New chat', turns: [], profile: null })
const chatKey = (c: Chat) => c.id ?? c.draft ?? ''
const chatOf = (c: AssistantConversation, prev: Chat): Chat => ({ id: c.id, title: c.title, turns: c.turns, profile: c.profile ?? prev.profile })
// Fired when the assistant changed something in the Task app (an event, a todo, a task): screens reload their data.
export const TASK_DATA_CHANGED = 'kp-task-data-changed'
const WRITE_TOOLS = /(^|__)(event_add|event_update|todo_add|todo_complete|task_add)$/

// A prompt sent while an answer was still running. It goes out by itself when that answer is over; after a stop, a
// failed answer or a move to another chat it is held until the owner sends or removes it (the agent can change data).
// chat = the chat's id, or its draft key until it has one.
export interface QueuedPrompt { id: string; chat: string; question: string; held: boolean }

export interface AssistantState {
  // The agent a NEW chat gets: "auto" lets the operator route by the first question (the owner can change it later).
  choice: AssistantChoice
  chat: Chat
  list: AssistantSummary[] | null
  // The turn this browser is streaming right now (one at a time).
  live: { conversationId: string | null; turnId: string | null; draft?: string } | null
  loading: boolean
  error: string | null
  queue: QueuedPrompt[]
  // Counts the prompts the owner sent, so the chat views jump to the newest line on each.
  submitted: number
}

const POLL_MS = 2000
const EMPTY: AssistantState = { choice: 'auto', chat: newChat(), list: null, live: null, loading: false, error: null, queue: [], submitted: 0 }

let state: AssistantState = EMPTY
let abort: AbortController | null = null
let poll: ReturnType<typeof setInterval> | null = null
let pollFailed = false
let draining = false
let queued = 0
let stoppedTurn: string | undefined
const listeners = new Set<() => void>()

const writesDone = (turns: AssistantTurn[]) =>
  turns.reduce((n, t) => n + t.parts.filter(p => p.kind === 'tool' && p.result && !p.result.error && WRITE_TOOLS.test(p.name)).length, 0)

function set(patch: Partial<AssistantState>) {
  const prev = state
  state = { ...state, ...patch }
  // After a Stop only what was queued before it waits (stop() holds that); a later prompt is a new instruction and goes out.
  if (justFailed(prev, state) && lastOf(state)?.id !== stoppedTurn) state = { ...state, queue: hold(state.queue, chatKey(state.chat)) }
  listeners.forEach(l => l())
  syncPolling()
  drainQueue()
}

const lastOf = (s: AssistantState): AssistantTurn | undefined => s.chat.turns[s.chat.turns.length - 1]
export const queuedFor = (s: AssistantState) => s.queue.filter(q => q.chat === chatKey(s.chat))
const hold = (queue: QueuedPrompt[], chat: string) => queue.map(q => (q.chat === chat ? { ...q, held: true } : q))

// The shown answer ended in this change, and not well (an error, a stop, a turn cut short).
function justFailed(a: AssistantState, b: AssistantState) {
  const t = lastOf(b)
  if (!t || (t.state !== 'error' && t.done?.ok !== false)) return false
  return a.chat.turns.some(p => p.id === t.id && p.state === 'streaming')
}

// The queued prompt that can go out now: the open chat's first one, once nothing is answering.
const readyPrompt = (s: AssistantState) =>
  s.live || s.loading || lastOf(s)?.state === 'streaming' ? undefined : queuedFor(s).find(q => !q.held)

function drainQueue() {
  if (draining || !readyPrompt(state)) return
  draining = true
  queueMicrotask(() => {
    draining = false
    const next = readyPrompt(state)
    if (!next) return
    state = { ...state, queue: state.queue.filter(q => q.id !== next.id) }
    void run(next.question)
  })
}

// A turn answering somewhere else (a scheduled run, another tab or device): follow it by polling.
export const isRemoteStreaming = (s: AssistantState) =>
  s.chat.turns[s.chat.turns.length - 1]?.state === 'streaming' && !(s.live && s.live.conversationId === s.chat.id)

function syncPolling() {
  const want = isRemoteStreaming(state) && state.chat.id != null && listeners.size > 0 && api.assets.hasToken()
  if (want && !poll) {
    poll = setInterval(() => {
      const id = state.chat.id
      if (!id) return
      api.assistant.get(id).then(c => {
        if (state.chat.id !== id) return
        // The poll also follows a turn whose stream broke: reload the screens it changed meanwhile.
        if (writesDone(c.turns) > writesDone(state.chat.turns)) window.dispatchEvent(new Event(TASK_DATA_CHANGED))
        // A failed request (the phone's network is not back yet) clears itself with the next good poll.
        set(pollFailed ? { chat: chatOf(c, state.chat), error: null } : { chat: chatOf(c, state.chat) })
        pollFailed = false
        if (c.turns[c.turns.length - 1]?.state !== 'streaming') void refreshList()
      }, err => { pollFailed = true; failure(err) })
    }, POLL_MS)
  } else if (!want && poll) {
    clearInterval(poll)
    poll = null
  }
}

function failure(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err)
  if (msg === 'ASSET_SESSION_EXPIRED') api.assets.clearToken() // the views relock and call reset()
  else if (msg === 'STEP_UP_FORBIDDEN') {
    api.assets.clearToken()
    set({ error: 'This account cannot view this data' })
  } else set({ error: msg })
}

function applyEvent(t: AssistantTurn, e: AssistantEvent): AssistantTurn {
  switch (e.type) {
    case 'text': {
      const parts = [...t.parts]
      const last = parts[parts.length - 1]
      if (last?.kind === 'text') parts[parts.length - 1] = { ...last, text: last.text + e.text }
      else parts.push({ kind: 'text', text: e.text })
      return { ...t, parts, status: undefined }
    }
    case 'tool':
      return { ...t, parts: [...t.parts, { kind: 'tool', id: e.id, name: e.name, input: e.input }], status: undefined }
    case 'tool_result':
      if (!e.error && t.parts.some(p => p.kind === 'tool' && p.id === e.id && WRITE_TOOLS.test(p.name))) window.dispatchEvent(new Event(TASK_DATA_CHANGED))
      return { ...t, parts: t.parts.map(p => (p.kind === 'tool' && p.id === e.id ? { ...p, result: { error: e.error, output: e.output } } : p)) }
    case 'status':
      return { ...t, status: e.message }
    case 'reset':
      return { ...t, parts: [], notice: e.notice }
    case 'done':
      return { ...t, done: e, state: 'done' }
    case 'error':
      return { ...t, state: 'error', error: e.message }
    default:
      return t
  }
}

export async function refreshList() {
  try {
    const list = await api.assistant.list()
    // The list is the truth about which agent holds a chat (a new chat is routed after its first question).
    const mine = state.chat.id ? list.find(c => c.id === state.chat.id) : undefined
    set(mine && mine.profile !== state.chat.profile ? { list, chat: { ...state.chat, profile: mine.profile } } : { list })
  } catch (err) {
    failure(err)
  }
}

export async function open(id: string) {
  if (state.chat.id === id) return
  pollFailed = false
  set({ chat: { id, title: '', turns: [], profile: state.list?.find(c => c.id === id)?.profile ?? null }, loading: true, error: null, queue: hold(state.queue, chatKey(state.chat)) })
  try {
    const c = await api.assistant.get(id)
    if (state.chat.id === id) set({ chat: chatOf(c, state.chat) })
  } catch (err) {
    set({ chat: newChat() })
    failure(err)
  } finally {
    set({ loading: false })
  }
}

export function startNew() {
  const chat = newChat()
  // A new chat whose first question is still on its way gets an id, and its prompts stay with it. Prompts of any other
  // left new chat would be out of reach: they come along, held.
  const pending = state.live && state.live.conversationId == null ? state.live.draft : undefined
  const queue = hold(state.queue, chatKey(state.chat)).map(q => (q.chat.startsWith('draft-') && q.chat !== pending ? { ...q, chat: chat.draft!, held: true } : q))
  set({ chat, choice: 'auto', error: null, queue })
}

// The agent of the next new chat (auto = by the question). Not used once a chat exists.
export function setChoice(choice: AssistantChoice) {
  if (!state.chat.id && !state.live) set({ choice })
}

// Hands the open chat to the other agent. Earlier turns stay visible; the new agent only remembers its own turns
// (the operator replays each turn to the agent that gave it), so private-data answers never reach the mail-and-browser agent.
export async function setChatProfile(profile: AssistantProfile) {
  const id = state.chat.id
  if (!id || state.live || isRemoteStreaming(state) || state.chat.profile === profile) return
  try {
    await api.assistant.update(id, { profile })
    if (state.chat.id === id) set({ chat: { ...state.chat, profile } })
    await refreshList()
  } catch (err) {
    failure(err)
  }
}

// Every prompt of the owner comes in here. While something is answering it waits in the queue: none is dropped.
export function ask(question: string) {
  question = question.trim()
  if (!question) return
  const submitted = state.submitted + 1
  if (state.live || isRemoteStreaming(state) || queuedFor(state).some(q => !q.held)) {
    set({ submitted, queue: [...state.queue, { id: `q-${++queued}`, chat: chatKey(state.chat), question, held: false }] })
    return
  }
  state = { ...state, submitted }
  void run(question)
}

// "Send" on a held prompt: now, or after the answer that is running.
export function sendQueued(id: string) {
  const item = state.queue.find(q => q.id === id)
  if (!item) return
  const submitted = state.submitted + 1
  if (state.live || isRemoteStreaming(state)) {
    set({ submitted, queue: state.queue.map(q => (q.id === id ? { ...q, held: false } : q)) })
    return
  }
  state = { ...state, submitted, queue: state.queue.filter(q => q.id !== id) }
  void run(item.question)
}

export const dropQueued = (id: string) => set({ queue: state.queue.filter(q => q.id !== id) })

async function run(question: string) {
  if (state.live) return
  const base = state.chat
  const tempId = `pending-${Date.now()}`
  let convId = base.id
  let turnId: string | null = null
  set({
    chat: { ...base, profile: base.profile ?? (state.choice === 'auto' ? null : state.choice), title: base.turns.length ? base.title : question.slice(0, 80), turns: [...base.turns, { id: tempId, question, parts: [], state: 'streaming' }] },
    error: null,
    live: { conversationId: convId, turnId: null, draft: base.draft },
  })
  const controller = new AbortController()
  abort = controller

  const update = (fn: (t: AssistantTurn) => AssistantTurn) => {
    if (state.chat.id !== convId) return
    set({ chat: { ...state.chat, turns: state.chat.turns.map(t => (t.id === (turnId ?? tempId) || t.id === tempId ? fn(t) : t)) } })
  }
  const onEvent = (e: AssistantEvent) => {
    if (e.type === 'conversation') {
      const wasNew = convId == null
      convId = e.id
      turnId = e.turn_id
      const c = state.chat
      set({
        live: { conversationId: e.id, turnId: e.turn_id },
        // Prompts queued on a new chat follow it to its id.
        queue: wasNew ? state.queue.map(q => (q.chat === base.draft ? { ...q, chat: e.id } : q)) : state.queue,
        chat: chatKey(c) === chatKey(base) ? { ...c, id: e.id, draft: undefined, turns: c.turns.map(t => (t.id === tempId ? { ...t, id: e.turn_id } : t)) } : c,
      })
      if (wasNew) void refreshList()
      return
    }
    update(t => applyEvent(t, e))
  }

  // The stream broke although the owner did not stop it (the phone left the app): once the server has the turn it
  // keeps answering, so the turn stays "streaming" and the poll follows it.
  const lost = (error: string) => {
    if (turnId && !controller.signal.aborted) { pollFailed = true; return }
    update(t => (t.state === 'streaming' ? { ...t, state: 'error', error: controller.signal.aborted ? 'stopped' : error } : t))
  }

  try {
    await api.assistant.chat(base.id, question, onEvent, controller.signal, state.choice)
    lost('The answer stream ended early; reopen the chat to see if it finished.')
  } catch (err) {
    const msg = err instanceof Error ? err.message : ''
    if (msg === 'ASSET_SESSION_EXPIRED' || msg === 'STEP_UP_FORBIDDEN') failure(err)
    else lost(msg)
  } finally {
    if (abort === controller) abort = null
    set({ live: null })
    if (api.assets.hasToken()) {
      void refreshList()
      // A new chat is put into a folder a few seconds after its first answer.
      if (base.id == null) setTimeout(() => { if (api.assets.hasToken()) void refreshList() }, 8000)
    }
  }
}

export async function moveChat(id: string, folder: AssistantFolder) {
  try {
    await api.assistant.update(id, { folder })
    await refreshList()
  } catch (err) {
    failure(err)
  }
}

export function stop() {
  const turnId = state.live?.turnId ?? (isRemoteStreaming(state) ? state.chat.turns[state.chat.turns.length - 1]?.id : null)
  stoppedTurn = turnId ?? lastOf(state)?.id
  if (turnId) api.assistant.stop(turnId).catch(() => {})
  set({ queue: state.queue.map(q => ({ ...q, held: true })) })
  abort?.abort()
}

export async function remove(id: string) {
  try {
    await api.assistant.remove(id)
    set({ queue: state.queue.filter(q => q.chat !== id), ...(state.chat.id === id ? { chat: newChat() } : {}) })
    await refreshList()
  } catch (err) {
    failure(err)
  }
}

// Locked or signed out: drop everything fetched.
export function reset() {
  abort?.abort()
  abort = null
  pollFailed = false
  set({ ...EMPTY, chat: newChat() })
}

export const setError = (error: string | null) => set({ error })

export const assistantStore = {
  get: () => state,
  subscribe: (l: () => void) => {
    listeners.add(l)
    syncPolling()
    return () => {
      listeners.delete(l)
      syncPolling()
    }
  },
}

// The step-up token went away (Lock, idle, expiry, another tab of the app): drop the chat.
window.addEventListener(STEP_UP_EVENT, () => {
  if (!api.assets.hasToken()) reset()
})
