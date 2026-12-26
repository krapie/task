import { api, PASSKEY_NEEDED, STEP_UP_EVENT } from './api'
import type { AssistantChoice, AssistantConversation, AssistantEvent, AssistantFolder, AssistantProfile, AssistantSummary, AssistantTurn } from '../types'

// One assistant conversation shared by the Assistant tab and the chat button
// (bottom right): asking in either adds a turn to the same chat, streamed in
// both places. Module state, not React state, so it survives the tab being
// unmounted while an answer streams. The Assistant agent's chats work locked (the plain session); the Personal
// agent's need the passkey. A lock drops everything fetched and reloads the list without the Personal chats.

// profile = the agent that answers this chat ("assistant" does things and browses, "personal" reads private data);
// null while a new chat has not been routed yet. The two agents keep their own tools: a chat has exactly one.
// draft tells new chats apart while they have no id yet.
// browserSession = the tab of the assistant's browser this chat works on, when it is not its own (a reservation run).
export type Chat = { id: string | null; draft?: string; title: string; turns: AssistantTurn[]; profile: AssistantProfile | null; browserSession?: string }
let drafts = 0
const newChat = (): Chat => ({ id: null, draft: `draft-${++drafts}`, title: 'New chat', turns: [], profile: null })
const chatKey = (c: Chat) => c.id ?? c.draft ?? ''
const chatOf = (c: AssistantConversation, prev: Chat): Chat => ({ id: c.id, title: c.title, turns: c.turns, profile: c.profile ?? prev.profile, browserSession: c.browser_session })
// The browser tab that belongs to a chat; a chat that does not exist yet has the browser's own `main` tab.
export const browserSessionOf = (c: Chat) => c.browserSession ?? (c.id ? `conv:${c.id}` : 'main')
// Fired when the assistant changed something in the Task app (an event, a todo, a task): screens reload their data.
export const TASK_DATA_CHANGED = 'kp-task-data-changed'
// Tools of the Assistant profile that change the Task app (each shows an action card; todo_complete is an older name kept for old chats).
export const WRITE_TOOLS = /(^|__)(event_add|event_update|todo_add|todo_update|todo_complete|task_add|task_update|routine_add|routine_update|routine_day|goal_add|goal_update|goal_category_add|goal_category_update|task_item_delete)$/

// A prompt sent while an answer was still running. It goes out by itself when that answer is over; after a stop, a
// failed answer or a move to another chat it is held until the owner sends or removes it (the agent can change data).
// chat = the chat's id, or its draft key until it has one.
export interface QueuedPrompt { id: string; chat: string; question: string; held: boolean }

export interface AssistantState {
  // The agent a NEW chat gets: "auto" lets the operator route by the first question (the owner can change it later).
  choice: AssistantChoice
  chat: Chat
  list: AssistantSummary[] | null
  // The answer this browser is streaming into the OPEN chat. Other chats may be answering at the same time: they are
  // followed by polling when opened again, and the list marks them.
  live: { conversationId: string | null; turnId: string | null } | null
  loading: boolean
  error: string | null
  queue: QueuedPrompt[]
  // Counts the prompts the owner sent, so the chat views jump to the newest line on each.
  submitted: number
}

const POLL_MS = 2000
const EMPTY: AssistantState = { choice: 'auto', chat: newChat(), list: null, live: null, loading: false, error: null, queue: [], submitted: 0 }

let state: AssistantState = EMPTY
// One stream per question that is being answered. `view` is the opening of a chat it started in: leaving that chat
// detaches it (its events no longer touch the screen), the server keeps answering and saving.
interface Stream { view: number; conversationId: string | null; draft?: string; turnId: string | null; controller: AbortController }
const streams = new Set<Stream>()
let view = 0
// Changes when another chat is opened or a new one started, not when a new chat gets its id.
export const chatView = () => view
const attached = () => [...streams].find(s => s.view === view) ?? null
const liveOf = () => { const s = attached(); return s ? { conversationId: s.conversationId, turnId: s.turnId } : null }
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
  const want = isRemoteStreaming(state) && state.chat.id != null && listeners.size > 0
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

// What a locked chat cannot do (a Personal question, a switch of agent) asks for the passkey.
export const PASSKEY_MESSAGE = 'This needs Personal, which needs your passkey. Unlock and ask again.'
const shown = (msg: string) => (msg === PASSKEY_NEEDED ? PASSKEY_MESSAGE : msg)

function failure(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err)
  if (msg === PASSKEY_NEEDED) set({ error: PASSKEY_MESSAGE })
  else if (msg === 'ASSET_SESSION_EXPIRED') api.assets.clearToken() // the views relock and call reset()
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
  view++
  set({ chat: { id, title: '', turns: [], profile: state.list?.find(c => c.id === id)?.profile ?? null }, live: null, loading: true, error: null, queue: hold(state.queue, chatKey(state.chat)) })
  try {
    const c = await api.assistant.get(id)
    if (state.chat.id === id) set({ chat: chatOf(c, state.chat) })
  } catch (err) {
    if (state.chat.id === id) set({ chat: newChat() })
    failure(err)
  } finally {
    if (state.chat.id === id || !state.chat.id) set({ loading: false })
  }
}

export function startNew() {
  const chat = newChat()
  // A new chat whose first question is still on its way gets an id, and its prompts stay with it. Prompts of any other
  // left new chat would be out of reach: they come along, held.
  const pending = new Set([...streams].filter(s => s.conversationId == null).map(s => s.draft))
  const queue = hold(state.queue, chatKey(state.chat)).map(q => (q.chat.startsWith('draft-') && !pending.has(q.chat) ? { ...q, chat: chat.draft!, held: true } : q))
  view++
  set({ chat, choice: 'auto', live: null, loading: false, error: null, queue })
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
  // (Also while the chat loads: only voice can ask then, and the loaded turns would replace the new one.)
  if (state.live || state.loading || isRemoteStreaming(state) || queuedFor(state).some(q => !q.held)) {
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
  // One answer at a time PER CHAT; other chats can be answering meanwhile (the operator limits how many).
  if (state.live) return
  const base = state.chat
  const tempId = `pending-${Date.now()}`
  const controller = new AbortController()
  const stream: Stream = { view, conversationId: base.id, draft: base.draft, turnId: null, controller }
  streams.add(stream)
  const here = () => stream.view === view // the chat it was asked in is still the open one
  const writes = new Set<string>()
  set({
    chat: { ...base, profile: base.profile ?? (state.choice === 'auto' ? null : state.choice), title: base.turns.length ? base.title : question.slice(0, 80), turns: [...base.turns, { id: tempId, question, parts: [], state: 'streaming' }] },
    error: null,
    live: liveOf(),
  })

  const update = (fn: (t: AssistantTurn) => AssistantTurn) => {
    if (!here()) return
    set({ chat: { ...state.chat, turns: state.chat.turns.map(t => (t.id === (stream.turnId ?? tempId) || t.id === tempId ? fn(t) : t)) } })
  }
  const onEvent = (e: AssistantEvent) => {
    if (e.type === 'conversation') {
      const wasNew = stream.conversationId == null
      stream.conversationId = e.id
      stream.turnId = e.turn_id
      const c = state.chat
      set({
        live: liveOf(),
        // Prompts queued on a new chat follow it to its id.
        queue: wasNew ? state.queue.map(q => (q.chat === base.draft ? { ...q, chat: e.id } : q)) : state.queue,
        chat: here() ? { ...c, id: e.id, draft: undefined, turns: c.turns.map(t => (t.id === tempId ? { ...t, id: e.turn_id } : t)) } : c,
      })
      if (wasNew) void refreshList()
      return
    }
    // A change to the Task app reloads the screens, whether or not its chat is open.
    if (e.type === 'tool' && WRITE_TOOLS.test(e.name)) writes.add(e.id)
    if (e.type === 'tool_result' && !e.error && writes.has(e.id)) window.dispatchEvent(new Event(TASK_DATA_CHANGED))
    update(t => applyEvent(t, e))
  }

  // The stream broke although the owner did not stop it (the phone left the app): once the server has the turn it
  // keeps answering, so the turn stays "streaming" and the poll follows it.
  const lost = (error: string) => {
    if (stream.turnId && !controller.signal.aborted) { if (here()) pollFailed = true; return }
    update(t => (t.state === 'streaming' ? { ...t, state: 'error', error: controller.signal.aborted ? 'stopped' : error } : t))
  }

  try {
    await api.assistant.chat(base.id, question, onEvent, controller.signal, state.choice)
    lost('The answer stream ended early; reopen the chat to see if it finished.')
  } catch (err) {
    const msg = err instanceof Error ? err.message : ''
    if (msg === 'ASSET_SESSION_EXPIRED' || msg === 'STEP_UP_FORBIDDEN') failure(err)
    else lost(shown(msg))
  } finally {
    streams.delete(stream)
    set({ live: liveOf() })
    void refreshList()
    // A new chat is put into a folder a few seconds after its first answer.
    if (base.id == null) setTimeout(() => void refreshList(), 8000)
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

// Stops the answer in the OPEN chat only; what was queued behind it waits.
export function stop() {
  const mine = attached() ?? [...streams].find(s => s.conversationId != null && s.conversationId === state.chat.id) ?? null
  const turnId = mine?.turnId ?? (isRemoteStreaming(state) ? state.chat.turns[state.chat.turns.length - 1]?.id : null)
  stoppedTurn = turnId ?? lastOf(state)?.id
  if (turnId) api.assistant.stop(turnId).catch(() => {})
  set({ queue: hold(state.queue, chatKey(state.chat)) })
  mine?.controller.abort()
}

export async function remove(id: string) {
  try {
    await api.assistant.remove(id)
    for (const s of streams) if (s.conversationId === id) s.controller.abort()
    const open = state.chat.id === id
    if (open) view++
    set({ queue: state.queue.filter(q => q.chat !== id), ...(open ? { chat: newChat(), live: null } : {}) })
    await refreshList()
  } catch (err) {
    failure(err)
  }
}

// Locked or signed out: drop everything fetched (a lock then reloads the Assistant agent's chats).
export function reset() {
  for (const s of streams) s.controller.abort()
  streams.clear()
  view++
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

// The step-up token came or went (Unlock; Lock, expiry, another tab of the app). Locking drops the chat and everything
// fetched, then the list comes back with the Assistant agent's chats only; unlocking adds the Personal ones. Only once
// a view has loaded the list (signed out, nothing loads).
let unlockedNow = api.assets.hasToken()
window.addEventListener(STEP_UP_EVENT, () => {
  const has = api.assets.hasToken()
  if (has === unlockedNow) return
  unlockedNow = has
  const loaded = state.list !== null
  if (!has) reset()
  if (loaded) void refreshList()
})
