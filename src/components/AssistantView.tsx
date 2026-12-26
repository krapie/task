import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { api } from '../lib/api'
import { useStepUp } from '../lib/useStepUp'
import { confirmDialog } from '../lib/notify'
import { useEscToStop } from '../lib/useEscToStop'
import { useStickToBottom } from '../lib/useStickToBottom'
import { ask, assistantStore, browserSessionOf, chatView, dropQueued, isRemoteStreaming, moveChat, open, queuedFor, refreshList, remove, sendQueued, setChatProfile, setChoice, setError as setStoreError, startNew, stop, type QueuedPrompt } from '../lib/assistantStore'
import { approvalForChat, useApprovals } from '../lib/useApprovals'
import { useAssistantVoice, voiceSupported } from '../lib/useAssistantVoice'
import { refuseDecision, vocabFromTitles } from '../lib/voiceActions'
import { VoiceButton, VoiceStatus } from './VoiceButton'
import { ActionCard, ApprovalCard, BrowserPanel, ReservationProposal, SiteConsent, SiteProposal, WatchProposal, isApprovalTool, isWriteTool, requestSignIn } from './AssistantCards'
import { IntegrationsView, ReservationLine, ScheduleView } from './AssistantTools'
import StepUpBar from './StepUpBar'
import { Icon } from './Icons'
import { Loading } from './Ui'
import { Markdown } from './Markdown'
import ChatChart from './ChatChart'
import { parseChart } from '../lib/chartSpec'
import { parseUi } from '../lib/openui/uiSpec'
import ChatUiLoader from './ChatUiLoader'
import { TranslateButton } from './TranslateButton'
import { useTranslation } from '../lib/translate'
import type { AssistantChoice, AssistantFolder, AssistantPart, AssistantProfile, AssistantSummary, AssistantTurn } from '../types'

export const FOLDERS: { id: AssistantFolder; label: string }[] = [
  { id: 'summaries', label: 'Summaries' },
  { id: 'markets', label: 'Markets' },
  { id: 'money', label: 'Money' },
  { id: 'health', label: 'Health' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'mail', label: 'Mail' },
  { id: 'life', label: 'Life' },
  { id: 'other', label: 'Other' },
]

const SIDEBAR_MIN = 180
const SIDEBAR_MAX = 480
const SIDEBAR_DEFAULT = 280
// The newest chats, listed above the folders (they stay in their folder too).
const RECENT_COUNT = 5
// The browser panel: dragged by its left edge, remembered; from BR_WIDE_AT up it counts as wide.
const BR_MIN = 320
const BR_DEFAULT = 400
const BR_WIDE_AT = 560
const BR_CHAT_MIN = 300
// The least the conversation list takes beside the browser: its own width while the browser can still reach BR_WIDE_AT,
// narrower (down to SIDEBAR_MIN) on a tighter window. The same rule is in index.css (.as-br-open).
const sidebarFloor = (splitW: number, width: number) => Math.max(SIDEBAR_MIN, Math.min(width, splitW - BR_CHAT_MIN - BR_WIDE_AT))
const isPhone = () => window.matchMedia('(max-width: 600px)').matches
// The agent's browser tools (names may carry the MCP server prefix).
const BROWSER_TOOL = /(^|__)browser_(open|snapshot|click|click_text|type|press|select|scroll|back|request_login)$/

// localStorage is a per-viewer convenience: it can be missing or throw, and the view works without it.
function readStore(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}
function writeStore(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* ignore */ }
}

// The questions the owner asks most (counted from the chat history, 2026-12): mail, news, the week, spending,
// Naver reservations, adding an event. The question decides which agent answers (assistant: acts, mail, browser; personal: money, health, notes).
export const SUGGESTIONS = [
  'Summarize my unread emails',
  "Summarize today's news",
  'Summarize my week',
  'How much did I spend this month, by category?',
  'Check my recent reservations in Naver',
  'Add an event today at 15:00: dentist',
]
// Locked, only what the Assistant agent answers (the others need the passkey).
export const LOCKED_SUGGESTIONS = [
  'Summarize my unread emails',
  "Summarize today's news",
  'What is on my calendar this week?',
  'Add an event today at 15:00: dentist',
]
export const PROFILE_LABELS: Record<AssistantProfile, string> = { assistant: 'Assistant', personal: 'Personal' }
export const PROFILE_HINTS: Record<AssistantProfile, string> = {
  assistant: 'Does things: tasks, mail, browser. Cannot see your money, health or notes.',
  personal: 'Reads private data: money, health, notes. Read-only: no mail, no browser.',
}

// Which agent holds a chat, shown on each conversation and in the chat's header.
export function ProfileBadge({ profile }: { profile: AssistantProfile | null | undefined }) {
  if (!profile) return null
  return <span className="as-badge" title={PROFILE_HINTS[profile]}>{PROFILE_LABELS[profile]}</span>
}

function fmtOutput(s: string): string {
  try { return JSON.stringify(JSON.parse(s), null, 2) } catch { return s }
}

function toolArg(p: Extract<AssistantPart, { kind: 'tool' }>): string {
  const i = p.input as Record<string, unknown>
  return Object.values(i ?? {}).filter(v => typeof v === 'string' || typeof v === 'number').join(' · ').slice(0, 120)
}

function ToolCall({ part }: { part: Extract<AssistantPart, { kind: 'tool' }> }) {
  const state = !part.result ? 'running' : part.result.error ? 'error' : 'ok'
  return (
    <details className="tool-call">
      <summary>
        <span className={`tool-state tool-${state}`} aria-label={state} />
        <span className="tool-name">{part.name}</span>
        <span className="tool-arg">{toolArg(part)}</span>
      </summary>
      <div className="tool-body">
        <div className="tool-label">input</div>
        <pre>{JSON.stringify(part.input, null, 2)}</pre>
        {part.result && (
          <>
            <div className="tool-label">{part.result.error ? 'error' : 'output'}</div>
            <pre>{fmtOutput(part.result.output)}</pre>
          </>
        )}
      </div>
    </details>
  )
}

type ToolPart = Extract<AssistantPart, { kind: 'tool' }>

// A tool call that has a card of its own (a chart, a proposal to apply, an approval, a change to undo) stays outside the group.
// Decided by name only, so a call does not jump out of its group when its result arrives.
const PROPOSAL_TOOL = /(^|__)(propose_note|propose_site|propose_reservation|propose_watch)$/
const CHART_TOOL = /(^|__)show_chart$/
const UI_TOOL = /(^|__)show_ui$/
function hasCard(p: ToolPart): boolean {
  return CHART_TOOL.test(p.name) || UI_TOOL.test(p.name) || PROPOSAL_TOOL.test(p.name) || isWriteTool(p.name) || isApprovalTool(p.name)
}

// Consecutive plain tool calls fold into one closed block; cards and text break the run, so the order never changes.
// A group is keyed by its first call's id, so it keeps its open state while later calls stream in.
type Block = { kind: 'part'; part: AssistantPart; key: string } | { kind: 'tools'; parts: ToolPart[]; key: string }
function groupParts(parts: AssistantPart[]): Block[] {
  const out: Block[] = []
  parts.forEach((p, i) => {
    if (p.kind === 'tool' && !hasCard(p)) {
      const prev = out[out.length - 1]
      if (prev && prev.kind === 'tools') prev.parts.push(p)
      else out.push({ kind: 'tools', parts: [p], key: `g${p.id}` })
    } else out.push({ kind: 'part', part: p, key: p.kind === 'tool' ? p.id : `t${i}` })
  })
  return out
}

const succeeded = (p: ToolPart) => !!p.result && !p.result.error
// browser_click_text and browser_click are two ways to do one thing.
const action = (name: string) => name.replace(/_text$/, '')

// The failures a fold still reports. One is made good, and not counted, when the same action succeeded later in the
// answer; the call keeps its own red dot inside. Another call that worked (a snapshot) does not make it good.
function unrecovered(fold: ToolPart[], answer: AssistantPart[]): number {
  return fold.filter(p => p.result?.error
    && !answer.slice(answer.indexOf(p) + 1).some(q => q.kind === 'tool' && succeeded(q) && action(q.name) === action(p.name))).length
}

function ToolGroup({ parts, answer }: { parts: ToolPart[]; answer: AssistantPart[] }) {
  const running = parts.filter(p => !p.result)
  const failed = unrecovered(parts, answer)
  const state = running.length ? 'running' : failed ? 'error' : 'ok'
  return (
    <details className="tool-group">
      <summary>
        <span className={`tool-state tool-${state}`} aria-label={state} />
        <span className="tool-name">{parts.length} {parts.length === 1 ? 'tool call' : 'tool calls'}</span>
        {failed > 0 && <span className="tool-failed">{failed} failed</span>}
        {running.length > 0 && <span className="tool-arg">{running[running.length - 1].name}</span>}
        <svg className="tool-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m19.5 8.25-7.5 7.5-7.5-7.5" /></svg>
      </summary>
      <div className="tool-group-body">
        {parts.map(p => <ToolCall key={p.id} part={p} />)}
      </div>
    </details>
  )
}

// A change the assistant drafted for one of the owner's notes. Nothing is saved
// until Apply; the full text comes from the tool input (the stored result is clipped).
function NoteProposal({ part }: { part: Extract<AssistantPart, { kind: 'tool' }> }) {
  const input = part.input as { key?: string; title: string; body: string; summary: string }
  let base: string | null = null
  try { base = (JSON.parse(part.result?.output ?? '') as { base_updated_at: string | null }).base_updated_at } catch { /* shown as new */ }
  const doneKey = `kp-note-applied:${part.id}`
  const [state, setState] = useState<'idle' | 'applying' | 'applied' | 'dismissed' | 'outdated'>(() => (readStore(doneKey) ? 'applied' : 'idle'))
  const [error, setError] = useState<string | null>(null)

  // After a reload, a change to an existing note counts as applied when the note already holds this text.
  useEffect(() => {
    if (state !== 'idle' || !input.key || !api.assets.hasToken()) return
    api.notes.get(input.key).then(n => {
      if (n.body === input.body) setState('applied')
      else if (n.updated_at !== base) setState('outdated')
    }, () => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const apply = async () => {
    setState('applying')
    setError(null)
    try {
      let key = input.key
      if (key) await api.notes.save(key, { title: input.title, body: input.body, base_updated_at: base })
      else key = (await api.notes.create(input.title, input.body)).key
      writeStore(doneKey, key)
      setState('applied')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/changed since/i.test(msg)) setState('outdated')
      else { setState('idle'); setError(msg) }
    }
  }

  return (
    <div className="as-proposal">
      <div className="as-proposal-head">
        <Icon name="note" size={14} />
        <span className="as-proposal-kind">{input.key ? 'Change to note' : 'New note'}</span>
        <span className="as-proposal-title">{input.title}</span>
      </div>
      <p className="as-proposal-summary">{input.summary}</p>
      <details className="as-proposal-body">
        <summary>Proposed text</summary>
        <pre>{input.body}</pre>
      </details>
      {error && <p className="as-error">{error}</p>}
      <div className="as-proposal-actions">
        {state === 'applied' && <span className="as-meta">Applied</span>}
        {state === 'dismissed' && <span className="as-meta">Dismissed</span>}
        {state === 'outdated' && <span className="as-meta">Outdated: the note changed since this was drafted. Ask again for a fresh draft.</span>}
        {(state === 'idle' || state === 'applying') && (
          <>
            <button type="button" className="btn-primary btn-sm" onClick={apply} disabled={state === 'applying'}>Apply</button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setState('dismissed')} disabled={state === 'applying'}>Dismiss</button>
          </>
        )}
      </div>
    </div>
  )
}

export function TurnView({ turn, onOpenBrowser }: { turn: AssistantTurn; onOpenBrowser?: () => void }) {
  const tools = turn.parts.filter(p => p.kind === 'tool').length
  const last = turn.parts[turn.parts.length - 1]
  const working = turn.state === 'streaming' && last?.kind !== 'text'
  // Offered once the answer is complete; the owner asks for it, per answer.
  const texts = turn.parts.flatMap(p => (p.kind === 'text' ? [p.text] : []))
  const tx = useTranslation(turn.done ? texts : [])
  return (
    <li className="as-turn">
      <div className="as-user"><div className="as-bubble">{turn.question}</div></div>
      <div className="as-answer">
        {turn.notice && <p className="as-meta">{turn.notice}</p>}
        {groupParts(turn.parts).map(b => {
          if (b.kind === 'tools') return <ToolGroup key={`g${b.key}`} parts={b.parts} answer={turn.parts} />
          const p = b.part
          if (p.kind === 'text') return <Markdown key={b.key} text={tx.t(p.text)} />
          const proposalDone = !!p.result && !p.result.error
          // A call that cannot be drawn (refused, or still running) shows as a plain tool call.
          const chart = CHART_TOOL.test(p.name) && proposalDone ? parseChart(p.input) : null
          if (chart) return <ChatChart key={p.id} spec={chart} />
          const page = UI_TOOL.test(p.name) && proposalDone ? parseUi(p.input) : null
          if (page) return <ChatUiLoader key={p.id} spec={page} />
          if (p.name.endsWith('propose_note') && proposalDone) return <NoteProposal key={p.id} part={p} />
          if (p.name.endsWith('propose_site') && proposalDone) return <SiteProposal key={p.id} part={p} />
          if (p.name.endsWith('propose_reservation') && proposalDone) return <ReservationProposal key={p.id} part={p} />
          if (p.name.endsWith('propose_watch') && proposalDone) return <WatchProposal key={p.id} part={p} />
          if (isWriteTool(p.name)) return <ActionCard key={p.id} part={p} />
          if (isApprovalTool(p.name)) return <ApprovalCard key={p.id} part={p} onOpenBrowser={onOpenBrowser} />
          return <ToolCall key={p.id} part={p} />
        })}
        {turn.state === 'streaming' && <SiteConsent />}
        {working && <p className="as-meta as-working">{turn.status ?? (tools ? 'Looking into it…' : 'Thinking…')}</p>}
        {turn.state === 'error' && <p className="as-error">{turn.error}</p>}
        {turn.done && (
          <div className="as-foot">
            <p className="as-meta">
              {(turn.done.duration_ms / 1000).toFixed(0)}s · {tools} {tools === 1 ? 'tool call' : 'tool calls'}
              {!turn.done.ok && ` · stopped: ${turn.done.reason ?? ''}`}
            </p>
            {texts.some(t => t.trim()) && <TranslateButton on={tx.on} busy={tx.busy} error={tx.error} onToggle={tx.toggle} />}
          </div>
        )}
      </div>
    </li>
  )
}

// Prompts waiting for their turn, under the chat they belong to.
export function QueuedPrompts({ items }: { items: QueuedPrompt[] }) {
  return items.map(q => (
    <li key={q.id} className="as-turn as-queued">
      <div className="as-user"><div className="as-bubble">{q.question}</div></div>
      <div className="as-queued-row">
        <span className="as-meta">{q.held ? 'Not sent' : 'Queued'}</span>
        {q.held && <button type="button" className="btn-ghost btn-sm" onClick={() => sendQueued(q.id)}>Send</button>}
        <button type="button" className="btn-ghost btn-sm" onClick={() => dropQueued(q.id)}>Remove</button>
      </div>
    </li>
  ))
}

function Composer({ value, onChange, onSubmit, onStop, busy, placeholder, voice }: {
  voice?: React.ReactNode
  placeholder: string
  value: string
  onChange: (v: string) => void
  onSubmit: () => void
  onStop: () => void
  busy: boolean
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = ''
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [value])
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit() }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onSubmit() }
  }
  return (
    <form className="as-composer" onSubmit={submit}>
      <textarea ref={ref} rows={1} placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)} onKeyDown={onKeyDown} aria-label="Message" />
      {voice}
      {busy && <button type="button" className="as-send" onClick={onStop} aria-label="Stop" title="Stop (Esc)"><Icon name="stop" /></button>}
      {(!busy || value.trim()) && <button type="submit" className="as-send" disabled={!value.trim()} aria-label={busy ? 'Queue' : 'Send'} title={busy ? 'Send after this answer' : 'Send'}><Icon name="send" /></button>}
    </form>
  )
}

interface AssistantViewProps {
  isAuth: boolean
  initialChatId: string | null
  onOpenNotes: () => void
  draft: string | null
  onDraftUsed: () => void
}

// The Assistant tab: one list of chats behind one passkey step-up; each chat is answered by one of two agents of
// the operator. "Assistant" does things (add events and todos, check mail, drive a browser for Coupang, Catch Table
// and Naver, asking before it spends or submits). "Personal" reads private data (money, health, notes, the market).
// A new chat is routed by its first question (Auto), the owner can change the agent in the chat, and each chat shows
// a badge. The agents are not merged: the one that reads untrusted text has no private-data tool. That is also why the
// Assistant agent's chats work without the passkey (the plain session reaches its data anyway), while the Personal
// chats, the browser, approvals and reservations need it, as Assets and Health do; a lock drops everything fetched and
// the list comes back with the Assistant chats only.
// The server owns each turn: leaving the page does not stop an answer, and a
// finished market note is just another conversation here.
// The conversation itself lives in assistantStore, shared with the chat button.
export default function AssistantView({ isAuth, initialChatId, onOpenNotes, draft, onDraftUsed }: AssistantViewProps) {
  const [masked, setMasked] = useState(false)
  const [input, setInput] = useState('')
  const [sidebar, setSidebar] = useState(false)
  const [sbWidth, setSbWidth] = useState(() => {
    const n = Number(readStore('kp-as-sidebar-w'))
    return Number.isFinite(n) && n >= SIDEBAR_MIN && n <= SIDEBAR_MAX ? n : SIDEBAR_DEFAULT
  })
  const [sbHidden, setSbHidden] = useState(() => readStore('kp-as-sidebar-hidden') === '1')
  const [brWidth, setBrWidth] = useState(() => {
    const n = Number(readStore('kp-as-browser-w'))
    return Number.isFinite(n) && n >= BR_MIN && n <= 4000 ? n : BR_DEFAULT
  })
  const [brDragging, setBrDragging] = useState(false)
  const splitRef = useRef<HTMLDivElement>(null)
  const [, setWinTick] = useState(0) // a window resize re-clamps the browser width (the stored one is the owner's choice, not changed)
  useEffect(() => {
    const f = () => setWinTick(n => n + 1)
    window.addEventListener('resize', f)
    return () => window.removeEventListener('resize', f)
  }, [])
  const [dragging, setDragging] = useState(false)
  const [closedFolders, setClosedFolders] = useState<string[]>(() => {
    try { const v = JSON.parse(readStore('kp-as-folders-closed') ?? '[]'); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [] } catch { return [] }
  })
  const [browserOpen, setBrowserOpen] = useState(false)
  const store = useSyncExternalStore(assistantStore.subscribe, assistantStore.get)
  const { choice, chat, list, live, loading: loadingChat, error: chatError, submitted } = store
  const queued = queuedFor(store)
  // The agent of this chat, or of the next new chat when the owner picked one (null = Auto, not routed yet).
  const profile: AssistantProfile | null = chat.profile ?? (chat.id ? null : choice === 'auto' ? null : choice)
  // What the chat area shows: the conversation, or one of the two views opened from the top bar (they used to sit in the browser panel).
  const [tool, setTool] = useState<'chat' | 'integrations' | 'schedule'>('chat')
  const [browserForced, setBrowserForced] = useState(false) // "Set up sign-in" opens the panel whatever the chat's agent is
  const showBrowser = browserOpen && (chat.profile === 'assistant' || browserForced)
  const toggleTool = (t: 'integrations' | 'schedule') => setTool(cur => (cur === t ? 'chat' : t))
  const setUpSignIn = (site: Parameters<typeof requestSignIn>[0]) => { setBrowserForced(true); setBrowserOpen(true); requestSignIn(site) }
  const scrollRef = useStickToBottom(`${chat.id}:${submitted}`, chat.turns)
  const pendingOpen = useRef(initialChatId)

  const onLock = () => { setMasked(false); setInput('') }
  // The open conversation rides in the return address (#/note/chats/<id>), so the passkey prompt gives it back.
  const { unlocked, busy: unlocking, error: unlockError, remaining, lock, unlock } = useStepUp('assistant', isAuth, onLock, () => (chat.id ? `${location.origin}${location.pathname}#/assistant/${chat.id}` : undefined))
  const error = unlockError ?? chatError

  const busy = live != null
  const mainRef = useRef<HTMLElement>(null)
  const remoteStreaming = isRemoteStreaming(store)
  useEscToStop(busy || remoteStreaming, stop, mainRef) // Esc in the chat interrupts the agent; the browser panel keeps its own keys
  // Several chats can answer at once: the list marks the ones that answer and the ones that wait for the owner.
  const { approvals, forget } = useApprovals(3000, unlocked)
  const waiting = new Set(approvals.map(a => a.conversation_id))
  const elsewhere = approvals.filter(a => a.conversation_id && a.conversation_id !== chat.id)
  const answering = !!list?.some(c => c.streaming)
  useEffect(() => {
    if (!answering) return
    const t = setInterval(() => { if (!document.hidden) void refreshList() }, 5000)
    return () => clearInterval(t)
  }, [answering])

  // The Browser panel opens by itself when the agent starts using the browser in an answer (once per answer: closing it
  // keeps it closed until the next answer). Not on a phone, where the panel covers the whole chat: the button opens it.
  const lastTurn = chat.turns[chat.turns.length - 1]
  const browserKey = lastTurn && lastTurn.state === 'streaming' && chat.profile === 'assistant' && lastTurn.parts.some(p => p.kind === 'tool' && BROWSER_TOOL.test(p.name)) ? `${chat.turns.length}:${lastTurn.question}` : null
  const autoOpened = useRef<string | null>(null)
  useEffect(() => {
    if (!browserKey || autoOpened.current === browserKey) return
    autoOpened.current = browserKey
    if (!isPhone()) setBrowserOpen(true)
  }, [browserKey])

  // Signed in: load the list, and the conversation a push notification pointed at. Locked, an Assistant chat opens at
  // once; a Personal one (a routine report) is not found, so it waits for the passkey (the unlock reruns this).
  useEffect(() => {
    if (!isAuth) return
    if (list === null) void refreshList()
    const id = pendingOpen.current
    if (!id) return
    if (unlocked) { pendingOpen.current = null; void open(id); return }
    api.assistant.get(id).then(
      () => { if (pendingOpen.current === id && !api.assets.hasToken()) { pendingOpen.current = null; void open(id) } },
      () => { if (pendingOpen.current === id) setStoreError('This chat needs your passkey. Unlock to open it.') },
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuth, unlocked])

  // A draft from the Notes tab ("Ask about this note") starts the composer.
  useEffect(() => {
    if (draft == null) return
    setInput(draft)
    onDraftUsed()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft])

  const send = (q: string) => { setInput(''); void ask(q) }

  // Voice: what the mic service heard is applied to this chat (lib/voiceActions.ts). The context is read fresh on every
  // action, because the chat, the composer and the waiting question change while the owner talks.
  const inputRef = useRef(input)
  inputRef.current = input
  const approvalsRef = useRef(approvals)
  approvalsRef.current = approvals
  const recentChats = [...(list ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, RECENT_COUNT)
  const voiceNav = useRef<{ list: AssistantSummary[]; id: string | null; open: (id: string) => void; fresh: () => void }>({ list: [], id: null, open: () => {}, fresh: () => {} })
  voiceNav.current = { list: recentChats, id: chat.id, open: id => { setSidebar(false); setTool('chat'); void open(id) }, fresh: () => { startNew(); setSidebar(false); setTool('chat'); inputRef.current = ''; setInput('') } }
  const waitingHere = () => approvalForChat(approvalsRef.current, voiceNav.current.id) // of the chat that is open now
  const voice = useAssistantVoice({
    getInput: () => inputRef.current,
    setInput: v => { inputRef.current = v; setInput(v) },
    ask: q => void ask(q),
    stopAnswer: stop,
    chat: chatView,
    waiting: () => waitingHere()?.id ?? null,
    decide: (d, heard) => {
      const asked = waitingHere()
      return refuseDecision(asked, heard, d) ?? api.assistant.decide(asked!.id, d).then(() => forget(asked!.id))
    },
    go: to => {
      const { list: recent, id, open: openIt, fresh } = voiceNav.current
      if (to === 'new') { fresh(); return true }
      const at = recent.findIndex(c => c.id === id)
      const target = typeof to === 'number' ? recent[to - 1] : recent[to === 'next' ? at + 1 : at < 0 ? 0 : at - 1]
      if (!target || target.id === id) return false
      openIt(target.id)
      return true
    },
  }, () => vocabFromTitles(voiceNav.current.list.map(c => c.title)), tool === 'chat')
  const openChat = (id: string) => { setSidebar(false); setTool('chat'); void open(id) }
  const newChat = () => { startNew(); setSidebar(false); setTool('chat'); setInput('') }
  const removeChat = async (c: AssistantSummary) => {
    if (!await confirmDialog({ title: 'Delete conversation', body: c.title, confirmLabel: 'Delete', danger: true })) return
    await remove(c.id)
  }

  // The browser panel keeps BR_CHAT_MIN for the chat; a window that shrank later is handled by the panel's max-width in CSS.
  const clampBr = (w: number) => {
    const splitW = splitRef.current?.clientWidth ?? window.innerWidth
    return Math.round(Math.max(BR_MIN, Math.min(w, splitW - BR_CHAT_MIN - (sbHidden ? 0 : sidebarFloor(splitW, sbWidth)))))
  }
  const resizeBr = (w: number) => { const v = clampBr(w); setBrWidth(v); writeStore('kp-as-browser-w', String(v)) }
  const brEff = clampBr(brWidth) // what fits now
  // On a window too small for BR_WIDE_AT, "wide" is as wide as it fits; with no room beyond the default the button is off.
  const brMax = clampBr(Infinity)
  const brWide = brEff >= Math.min(BR_WIDE_AT, Math.max(BR_DEFAULT + 1, brMax))
  const canToggleBr = brWide || brMax > BR_DEFAULT
  const toggleBrWide = () => resizeBr(brWide ? BR_DEFAULT : 1100)
  const startBrDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const el = e.currentTarget
    const startX = e.clientX
    const startW = brEff
    el.setPointerCapture(e.pointerId)
    setBrDragging(true)
    const move = (ev: PointerEvent) => setBrWidth(clampBr(startW + startX - ev.clientX)) // the panel is on the right: dragging left widens it
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      setBrDragging(false)
      resizeBr(startW + startX - ev.clientX)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const onBrKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); resizeBr(brEff + 16) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); resizeBr(brEff - 16) }
    else if (e.key === 'Home') { e.preventDefault(); resizeBr(BR_DEFAULT) }
  }
  const clampWidth = (w: number) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(w)))
  const resizeTo = (w: number) => { const v = clampWidth(w); setSbWidth(v); writeStore('kp-as-sidebar-w', String(v)) }
  // Beside the browser the list may be shown narrower than the stored width: resize from what is on screen, up to what fits.
  const sidebarMax = () => (showBrowser ? Math.max(SIDEBAR_MIN, (splitRef.current?.clientWidth ?? window.innerWidth) - BR_CHAT_MIN - brEff) : SIDEBAR_MAX)
  const shownWidth = (resizer: HTMLElement) => (resizer.previousElementSibling as HTMLElement | null)?.offsetWidth ?? sbWidth
  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const el = e.currentTarget
    const startX = e.clientX
    const startW = shownWidth(el)
    const max = sidebarMax()
    el.setPointerCapture(e.pointerId)
    setDragging(true)
    const move = (ev: PointerEvent) => setSbWidth(clampWidth(Math.min(max, startW + ev.clientX - startX)))
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      setDragging(false)
      if (ev.clientX !== startX) resizeTo(Math.min(max, startW + ev.clientX - startX)) // a click alone changes nothing
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const onResizerKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); resizeTo(shownWidth(e.currentTarget) - 16) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); resizeTo(Math.min(sidebarMax(), shownWidth(e.currentTarget) + 16)) }
    else if (e.key === 'Home') { e.preventDefault(); resizeTo(SIDEBAR_DEFAULT) }
  }
  // Phones: the sidebar is a drawer, so closing it only hides the drawer. Desktop: collapse it, remembered.
  const closeSidebar = () => {
    setSidebar(false)
    if (!isPhone()) { setSbHidden(true); writeStore('kp-as-sidebar-hidden', '1') }
  }
  const openSidebar = () => {
    setSidebar(true)
    setSbHidden(false)
    writeStore('kp-as-sidebar-hidden', '0')
  }
  const toggleFolder = (id: string) => {
    const next = closedFolders.includes(id) ? closedFolders.filter(f => f !== id) : [...closedFolders, id]
    setClosedFolders(next)
    writeStore('kp-as-folders-closed', JSON.stringify(next))
  }
  const recent = [...(list ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, RECENT_COUNT)
  const groups = [
    { id: 'recent', label: 'Recent', items: recent },
    ...FOLDERS.map(f => ({ ...f, items: (list ?? []).filter(c => (c.folder ?? 'other') === f.id) })),
  ].filter(g => g.items.length > 0)
  const currentFolder: AssistantFolder = list?.find(c => c.id === chat.id)?.folder ?? 'other'

  const composer = <><Composer placeholder={profile === 'assistant' || (!profile && !unlocked) ? 'Ask me to do something: add an event, check mail, book a table' : profile === 'personal' ? 'Ask about your money, health, notes or the market' : 'Ask me to do something, or about your money, health, notes'} value={input} onChange={setInput} onSubmit={() => send(input)} onStop={stop} busy={busy || remoteStreaming} voice={voiceSupported() ? <VoiceButton state={voice.state} failed={voice.failed} buttonRef={voice.button} onStart={() => void voice.start()} onStop={voice.stop} onUnmute={voice.unmute} /> : undefined} /><VoiceStatus state={voice.state} message={voice.message} /></>

  return (
    <div className="assistant-view">
      <StepUpBar unlocked={unlocked} busy={unlocking} remaining={remaining} masked={masked} onToggleMask={() => setMasked(m => !m)} onUnlock={unlock} onLock={lock} locked={{ chip: 'Personal is locked', unlock: 'Unlock with passkey' }} />
      {error && <p className="assets-error" onClick={() => setStoreError(null)}>{error}</p>}
      <div ref={splitRef} className={`split-view as-split${sidebar ? ' as-sidebar-open' : ''}${sbHidden ? ' as-collapsed' : ''}${dragging ? ' as-dragging' : ''}${brDragging ? ' br-dragging' : ''}${showBrowser ? ' as-br-open' : ''}${masked ? ' as-masked' : ''}`} style={{ '--as-sidebar-w': `${sbWidth}px`, '--br-w': `${brEff}px` } as CSSProperties}>
          <aside className="split-sidebar as-sidebar" aria-label="Conversations">
            {unlocked && <ReservationLine onOpen={() => { setTool('schedule'); setSidebar(false) }} />}
            <div className="as-sidebar-actions">
              <button className="btn-ghost btn-sm" onClick={newChat}><Icon name="plus" size={14} /> New chat</button>
              <button className="btn-ghost btn-sm" onClick={onOpenNotes} title="Your notes, which the Personal agent searches and can propose changes to"><Icon name="note" size={14} /> Notes</button>
              <button className="icon-btn as-sidebar-close" onClick={closeSidebar} aria-label="Close sidebar" title="Close sidebar"><Icon name="close" size={16} /></button>
            </div>
            <ul className="as-history">
              {list === null && <li className="as-meta as-history-empty">Loading…</li>}
              {list?.length === 0 && <li className="as-meta as-history-empty">No conversations yet</li>}
              {groups.map(g => {
                const open = !closedFolders.includes(g.id)
                return [
                  <li key={`folder-${g.id}`} className="as-folder">
                    <button className="as-folder-head" onClick={() => toggleFolder(g.id)} aria-expanded={open}>
                      <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
                      <span>{g.label}</span>
                      <span className="as-folder-count">{g.items.length}</span>
                    </button>
                  </li>,
                  ...(open ? g.items.map(c => (
                    <li key={`${g.id}-${c.id}`} className={`as-chat${c.id === chat.id ? ' active' : ''}`}>
                      <button className="as-history-item" onClick={() => openChat(c.id)} title={c.title}>
                        {waiting.has(c.id)
                          ? <span className="as-waiting-mark" title="Waiting for your approval"><Icon name="lock" size={12} /><span className="as-sr">waiting for your approval</span></span>
                          : c.streaming && <span className="as-live-dot" aria-label="answering" />}
                        <span className="as-history-title">{c.title}</span>
                        <ProfileBadge profile={c.profile} />
                      </button>
                      <button className="as-history-delete" onClick={() => removeChat(c)} aria-label={`Delete ${c.title}`} title="Delete"><Icon name="trash" size={14} /></button>
                    </li>
                  )) : []),
                ]
              })}
            </ul>
          </aside>
          <div
            className="as-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize conversation list"
            aria-valuemin={SIDEBAR_MIN}
            aria-valuemax={SIDEBAR_MAX}
            aria-valuenow={Math.min(sbWidth, sidebarMax())}
            tabIndex={0}
            onPointerDown={startDrag}
            onKeyDown={onResizerKey}
            onDoubleClick={() => resizeTo(SIDEBAR_DEFAULT)}
          />
          {sidebar && <div className="as-scrim" onClick={() => setSidebar(false)} />}

          <section className="as-main" ref={mainRef}>
            <div className="as-topbar">
              <button className="icon-btn as-menu" onClick={openSidebar} aria-label="Show conversations" title="Show conversations"><Icon name="sidebar" /></button>
              <span className="as-topbar-title">{chat.turns.length ? chat.title : ''}</span>
              <label className="as-move">
                <span className="as-meta">Agent</span>
                <select
                  className="as-move-select"
                  value={chat.id ? (chat.profile ?? '') : choice}
                  onChange={e => (chat.id ? void setChatProfile(e.target.value as AssistantProfile) : setChoice(e.target.value as AssistantChoice))}
                  disabled={busy || remoteStreaming || (!unlocked && !!chat.id)}
                  aria-label="Agent"
                  title={!unlocked ? 'Personal and handing a chat to the other agent need your passkey' : chat.id ? 'Hand this chat to the other agent. The new agent only remembers what it answered itself, so private data never reaches the one that reads mail and the web.' : 'Auto picks the agent from your first question'}
                >
                  {chat.id ? (chat.profile ? null : <option value="" disabled>Choosing…</option>) : <option value="auto">Auto</option>}
                  <option value="assistant">Assistant</option>
                  <option value="personal" disabled={!unlocked}>{unlocked ? 'Personal' : 'Personal (passkey)'}</option>
                </select>
              </label>
              {unlocked && <button className={`icon-btn${tool === 'integrations' ? ' icon-btn-active' : ''}`} onClick={() => toggleTool('integrations')} aria-label="Integrations" aria-pressed={tool === 'integrations'} title="Sites the assistant's browser may use, and their sign-in"><Icon name="integrations" /></button>}
              {unlocked && <button className={`icon-btn${tool === 'schedule' ? ' icon-btn-active' : ''}`} onClick={() => toggleTool('schedule')} aria-label="Schedule" aria-pressed={tool === 'schedule'} title="Reservations the assistant runs when a shop opens"><Icon name="calendar" /></button>}
              {unlocked && chat.profile === 'assistant' && (
                <button className={`icon-btn${browserOpen ? ' icon-btn-active' : ''}`} onClick={() => setBrowserOpen(o => !o)} aria-label="Browser" aria-pressed={browserOpen} title="The assistant's browser: watch it, sign in, take over"><Icon name="globe" /></button>
              )}
              {chat.id && (
                <label className="as-move">
                  <span className="as-meta">Folder</span>
                  <select className="as-move-select" value={currentFolder} onChange={e => void moveChat(chat.id!, e.target.value as AssistantFolder)} aria-label="Move to folder">
                    {FOLDERS.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
                  </select>
                </label>
              )}
            </div>
            {elsewhere.map(a => (
              <button key={a.id} type="button" className="as-waiting-line" onClick={() => { setTool('chat'); void open(a.conversation_id!) }}>
                <Icon name="lock" size={14} />
                <span>{list?.find(c => c.id === a.conversation_id)?.title ?? 'Another chat'} is waiting for your approval</span>
                <span className="as-meta">Open</span>
              </button>
            ))}
            {tool !== 'chat' && unlocked ? (
              <div className="as-scroll as-tool">
                <div className="as-tool-head">
                  <h2>{tool === 'integrations' ? 'Integrations' : 'Schedule'}</h2>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setTool('chat')}>Back to the chat</button>
                </div>
                {tool === 'integrations' ? <IntegrationsView onSetUpSignIn={setUpSignIn} /> : <ScheduleView onOpenChat={id => { setTool('chat'); void open(id) }} />}
              </div>
            ) : loadingChat ? (
              <div className="as-scroll"><Loading rows={5} /></div>
            ) : chat.turns.length === 0 && queued.length === 0 ? (
              <div className="as-empty">
                <Icon name="assistant" size={28} className="empty-icon" />
                <h1>{profile === 'assistant' || (!profile && !unlocked) ? 'What should I do?' : profile === 'personal' ? 'What do you want to know?' : 'How can I help?'}</h1>
                <p className="as-meta">{!unlocked && profile !== 'personal'
                  ? 'I add events, todos and tasks, check your mail and answer about your calendar, without your passkey. Unlock for Personal (money, health, notes, the market), the browser and approvals.'
                  : profile === 'assistant'
                  ? 'I add events, todos and tasks, check your mail, and use a browser for the sites you listed. I ask before I spend, book or submit anything.'
                  : profile === 'personal'
                    ? 'Spending and assets, health, your notes and the market. Read-only: I never change anything (use Assistant for that).'
                    : 'Ask me to do something (events, todos, mail, a browser) or about your money, health, notes and the market. The question picks the agent; you can change it in the chat.'}</p>
                <div className="as-empty-composer">{composer}</div>
                <div className="as-suggestions">
                  {(unlocked ? SUGGESTIONS : LOCKED_SUGGESTIONS).map(s => <button key={s} className="as-suggestion" onClick={() => send(s)}>{s}</button>)}
                </div>
              </div>
            ) : (
              <>
                <div className="as-scroll" ref={scrollRef}>
                  <ol className="as-thread">
                    {chat.turns.map(t => <TurnView key={t.id} turn={t} onOpenBrowser={unlocked && chat.profile === 'assistant' ? () => setBrowserOpen(true) : undefined} />)}
                    <QueuedPrompts items={queued} />
                  </ol>
                </div>
                <div className="as-dock">
                  {composer}
                  <p className="as-meta as-hint">{remoteStreaming ? 'Answering in the background · Enter to queue · Esc to stop' : busy ? 'Enter to queue · Esc to stop' : 'Enter to send · shift+enter for a new line'}</p>
                </div>
              </>
            )}
          </section>
          {showBrowser && unlocked && (
            <>
              <div
                className="br-resizer"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize browser"
                aria-valuemin={BR_MIN}
                aria-valuenow={brEff}
                tabIndex={0}
                onPointerDown={startBrDrag}
                onKeyDown={onBrKey}
                onDoubleClick={() => resizeBr(BR_DEFAULT)}
              />
              <BrowserPanel session={chat.profile === 'assistant' ? browserSessionOf(chat) : 'main'} onClose={() => { setBrowserOpen(false); setBrowserForced(false) }} wide={brWide} canToggle={canToggleBr} onToggleWide={toggleBrWide} />
            </>
          )}
      </div>
    </div>
  )
}
