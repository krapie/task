import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type CompositionEvent, type FormEvent, type KeyboardEvent, type MouseEvent, type TouchEvent } from 'react'
import { api } from '../lib/api'
import { assistantStore, TASK_DATA_CHANGED, WRITE_TOOLS } from '../lib/assistantStore'
import { confirmDialog } from '../lib/notify'
import { approvalForChat, approvalForTab, useApprovals, useUnlocked } from '../lib/useApprovals'
import { Icon } from './Icons'
import type { AssistantApproval, AssistantPart, BrowserInput, BrowserSession, BrowserSite, BrowserState, BrowserStreamEvent, ReservationInput, WatchInput } from '../types'

type ToolPart = Extract<AssistantPart, { kind: 'tool' }>

function readStore(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}
function writeStore(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* ignore */ }
}

// Tools of the Assistant profile that change the Task app. Each shows what it did, and Undo puts it back.
export const WRITE_TOOL = WRITE_TOOLS
export const isWriteTool = (name: string) => WRITE_TOOL.test(name)
const isLoginTool = (name: string) => /(^|__)browser_request_login$/.test(name)
export const isApprovalTool = (name: string) => /(^|__)(request_approval|browser_request_login)$/.test(name)

// Three kinds of waiting question: approve a risky step, "I'm signed in" after the owner signed in by hand, or allow a site on its first visit.
const approvalWords = (kind?: string) => kind === 'login'
  ? { head: 'Sign in needed', yes: '', no: 'Cancel', yesDone: 'Signed in: the assistant saw your account', noDone: 'Cancelled' } // nothing to press when done: the assistant watches the page
  : kind === 'site'
    ? { head: 'Allow this site?', yes: 'Allow', no: 'Deny', yesDone: 'Allowed and added to your sites', noDone: 'Denied' }
    : { head: 'Needs your approval', yes: 'Approve', no: 'Deny', yesDone: 'Approved', noDone: 'Denied' }

type ItemKind = 'event' | 'todo' | 'task' | 'routine' | 'routine_day' | 'goal_category' | 'goal_item'
interface ActionResult {
  created?: ItemKind; updated?: ItemKind; deleted?: ItemKind
  change_id?: string; id?: string
  title?: string; text?: string; name?: string
  start_date?: string; end_date?: string; time?: string | null; recurrence?: string | null; due_date?: string | null
  slot?: string; slot_date?: string; date?: string
  completed?: boolean; crossed_out?: boolean; done?: boolean; skipped?: boolean
  before?: Record<string, unknown>
  template_completions_removed?: number; event_completions_removed?: number; goal_items_removed?: number
}

function parseResult(part: ToolPart): ActionResult | null {
  if (!part.result || part.result.error) return null
  try { return JSON.parse(part.result.output) as ActionResult } catch { return null }
}

const NOUN: Record<ItemKind, string> = { event: 'event', todo: 'todo', task: 'task', routine: 'routine', routine_day: 'routine', goal_category: 'goal category', goal_item: 'goal' }
const SLOT: Record<string, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', weekend: 'Weekend' }
const show = (v: unknown) => (v === null || v === undefined || v === '' ? 'none' : typeof v === 'string' && !/^[\d:-]+$/.test(v) ? `"${v}"` : String(v))

function describe(r: ActionResult): { kind: string; text: string; icon: 'calendar' | 'routine' | 'flag' } {
  const k = (r.created ?? r.updated ?? r.deleted) as ItemKind
  const icon = k === 'event' ? 'calendar' : k === 'goal_item' || k === 'goal_category' ? 'flag' : 'routine'
  const verb = r.created ? 'Added' : r.deleted ? 'Deleted' : 'Updated'
  let text = r.title ?? r.text ?? r.name ?? ''
  if (k === 'event') {
    const when = r.start_date === r.end_date || !r.end_date ? r.start_date : `${r.start_date} → ${r.end_date}`
    text = `${r.title} · ${when}${r.time ? ` ${r.time}` : ''}${r.recurrence ? ` · ${r.recurrence}` : ''}`
  } else if (k === 'todo' && r.due_date) text += ` · due ${r.due_date}`
  else if (k === 'task' && r.slot_date) text += ` · ${r.slot_date}`
  else if (k === 'routine' && r.slot) text += ` · ${SLOT[r.slot] ?? r.slot}`
  if (k === 'routine_day') {
    const b = r.before ?? {}
    const kind = r.done !== b.done ? (r.done ? 'Marked done' : 'Marked not done') : r.skipped ? 'Hidden for the day' : 'Shown again'
    return { kind, text: `${text} · ${r.date}`, icon }
  }
  // A change of only the done state reads as such; other changes list what they were before.
  const changed = Object.keys(r.before ?? {})
  if (r.updated && changed.length === 1 && changed[0] === 'completed') return { kind: r.completed ? 'Marked done' : 'Marked not done', text, icon }
  if (r.updated && changed.length === 1 && changed[0] === 'crossed_out') return { kind: r.crossed_out ? 'Dropped goal' : 'Restored goal', text, icon }
  if (r.deleted) {
    const gone = [r.template_completions_removed && `${r.template_completions_removed} done days`, r.event_completions_removed && `${r.event_completions_removed} done marks`, r.goal_items_removed && `${r.goal_items_removed} goals`].filter(Boolean)
    if (gone.length) text += ` · with ${gone.join(', ')}`
  }
  if (r.updated && changed.length) text += ` (was ${changed.filter(f => f !== 'details').map(f => `${f.replace('_', ' ')} ${show(r.before?.[f])}`).join(', ') || 'other details'})`
  return { kind: `${verb} ${NOUN[k] ?? 'item'}`, text, icon }
}

export function ActionCard({ part }: { part: ToolPart }) {
  const r = parseResult(part)
  const undoneKey = `kp-undone:${part.id}`
  const [state, setState] = useState<'idle' | 'working' | 'undone'>(() => (readStore(undoneKey) ? 'undone' : 'idle'))
  const [error, setError] = useState<string | null>(null)
  if (!part.result) return <p className="as-meta as-working">Updating your Task app…</p>
  if (!r) return <p className="as-error">Could not change the Task app: {part.result.output}</p>
  const { kind, text, icon } = describe(r)
  // Changes made before the change log (no change_id) can only undo an addition, through the normal delete routes.
  const canUndo = !!r.change_id || (!!r.created && !!r.id && ['event', 'todo', 'task'].includes(r.created))

  const undo = async () => {
    setState('working')
    setError(null)
    try {
      if (r.change_id) await api.assistant.undoChange(r.change_id)
      else if (r.created === 'event') await api.events.remove(r.id!)
      else if (r.created === 'todo') await api.todos.remove(r.id!)
      else await api.daily.removeAddition(r.id!)
      writeStore(undoneKey, '1')
      setState('undone')
      window.dispatchEvent(new Event(TASK_DATA_CHANGED))
    } catch (err) {
      // Undone already (in another tab or device): show it as undone.
      if (err instanceof Error && /already undone/.test(err.message)) { writeStore(undoneKey, '1'); setState('undone'); return }
      setState('idle')
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="as-proposal as-action">
      <div className="as-proposal-head">
        <Icon name={icon} size={14} />
        <span className="as-proposal-kind">{state === 'undone' ? `Undone · ${kind}` : kind}</span>
        <span className="as-proposal-title">{text}</span>
        {canUndo && state !== 'undone' && (
          <button type="button" className="btn-ghost btn-sm as-action-undo" onClick={undo} disabled={state === 'working'}>Undo</button>
        )}
      </div>
      {error && <p className="as-error">{error}</p>}
    </div>
  )
}

// A step the assistant will not take alone: it waits here. Approve opens the browser's gate for a few minutes.
export function ApprovalCard({ part, onOpenBrowser }: { part: ToolPart; onOpenBrowser?: () => void }) {
  const inp = part.input as { summary?: string; site?: string }
  type Answer = 'approved' | 'denied' | 'timed out' | 'cancelled' | 'superseded' | 'failed' | 'no page' | 'error'
  const answered: Answer | null = part.result ? ((): Answer => {
    if (part.result.error) return 'error'
    try {
      const r = (JSON.parse(part.result.output) as { result?: string }).result
      return r === 'approved' || r === 'denied' || r === 'cancelled' || r === 'superseded' || r === 'failed' || r === 'no page' ? r : 'timed out'
    } catch { return 'error' }
  })() : null
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // While waiting, ask the operator which approval of THIS chat is open (the card itself only knows the tool input).
  const chatId = useSyncExternalStore(assistantStore.subscribe, () => assistantStore.get().chat.id)
  const waiting = approvalForChat(useApprovals(1500, !answered).approvals, chatId)
  const unlocked = useUnlocked() // an approval needs the passkey, the chat itself does not
  // The buttons answer the question this card shows, never a later one of the same chat (a stopped turn leaves its card).
  const pending = waiting && (isLoginTool(part.name) ? waiting.kind === 'login' : waiting.kind !== 'login' && waiting.summary === inp?.summary) ? waiting : null

  const decide = async (d: 'approve' | 'deny') => {
    if (!pending) return
    setBusy(true)
    setError(null)
    try { await api.assistant.decide(pending.id, d) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }

  const words = approvalWords(pending?.kind ?? (isLoginTool(part.name) ? 'login' : undefined))
  const summary = inp?.summary ?? pending?.summary ?? (inp?.site ? `Sign in to ${inp.site} in the Browser panel. Then press "I'm signed in".` : '')
  return (
    <div className="as-proposal as-approval">
      <div className="as-proposal-head">
        <Icon name="lock" size={14} />
        <span className="as-proposal-kind">{words.head}</span>
      </div>
      <p className="as-proposal-summary">{summary}</p>
      {pending?.url && <p className="as-meta as-approval-url">{pending.url}</p>}
      {error && <p className="as-error">{error}</p>}
      <div className="as-proposal-actions">
        {answered === 'approved' && <span className="as-meta">{words.yesDone}</span>}
        {answered === 'denied' && <span className="as-meta">{words.noDone}</span>}
        {answered === 'timed out' && <span className="as-meta">No answer in time, nothing was done</span>}
        {answered === 'cancelled' && <span className="as-meta">Cancelled, nothing was done</span>}
        {answered === 'superseded' && <span className="as-meta">Replaced by a newer request, nothing was done</span>}
        {answered === 'failed' && <span className="as-meta">The approval could not be applied (the browser did not answer); nothing was done</span>}
        {answered === 'no page' && <span className="as-meta">No page was open, so nothing was asked</span>}
        {answered === 'error' && <span className="as-meta">Could not ask for approval</span>}
        {!answered && !unlocked && <span className="as-meta">Unlock with your passkey to answer this</span>}
        {!answered && unlocked && (
          <>
            {words.yes && <button type="button" className="btn-primary btn-sm" onClick={() => decide('approve')} disabled={busy || !pending}>{words.yes}</button>}
            <button type="button" className="btn-ghost btn-sm" onClick={() => decide('deny')} disabled={busy || !pending}>{words.no}</button>
            {onOpenBrowser && <button type="button" className="btn-ghost btn-sm" onClick={onOpenBrowser}><Icon name="globe" size={14} /> Show page</button>}
          </>
        )}
      </div>
    </div>
  )
}

// Shown until the owner's list (api.assistant.sites) has loaded, or when it cannot be read.
const FALLBACK_SITES = [
  { label: 'Coupang', url: 'https://www.coupang.com/' },
  { label: 'Catch Table', url: 'https://www.catchtable.co.kr/' },
  { label: 'Naver', url: 'https://www.naver.com/' },
]

function ago(iso: string | null): string {
  if (!iso) return ''
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}
const signInText = (s: BrowserSite) => s.login_status === 'signed_in' ? `Signed in${s.login_checked_at ? ` · checked ${ago(s.login_checked_at)}` : ''}` : s.login_status === 'needs_login' ? 'Needs sign-in' : 'Sign-in not checked'

const NAMED_KEYS = new Set(['Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'Insert', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`)])
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock', 'Hyper', 'Super'])
// Without the live stream (an older worker, a dropped connection) the page is fetched as a screenshot: often while in use, rarely when idle.
const FAST_MS = 250
const IDLE_MS = 1000
const ACTIVE_FOR_MS = 15_000
const clamp01 = (n: number) => Math.max(0, Math.min(1, n))

// "Set up sign-in" in Integrations (a view of the chat area) asks this panel to open the site and watch the sign-in. The panel may not
// be open yet: the request waits until it mounts.
const SIGNIN_EVENT = 'kp-browser-signin'
let signInRequest: BrowserSite | null = null
export function requestSignIn(s: BrowserSite) {
  signInRequest = s
  window.dispatchEvent(new Event(SIGNIN_EVENT))
}

type PanelProps = { onClose: () => void; wide: boolean; canToggle: boolean; onToggleWide: () => void }

// The browser has one tab per chat, reservation run and coding agent. The panel shows the open chat's tab (`session`),
// and can look at any other open one.
export function BrowserPanel({ session, ...props }: PanelProps & { session: string }) {
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => setPicked(null), [session])
  const shown = picked ?? session
  // A sign-in the owner set up lives here, not in the view of one tab: looking at another tab does not end its watch.
  const [signIn, setSignIn] = useState<SignIn | null>(null)
  const signInRef = useRef<SignIn | null>(null)
  signInRef.current = signIn
  // Closing the panel ends the watch; so does the end of the server's 10 minutes (the bar goes with it).
  useEffect(() => () => { if (signInRef.current) api.assistant.stopSignInWatch(signInRef.current.site.id).catch(() => {}) }, [])
  useEffect(() => {
    if (!signIn || signIn.done) return
    let stop = false
    const t = setInterval(() => {
      api.assistant.sites().then(list => {
        const s = list.find(x => x.id === signIn.site.id)
        if (!stop && s?.login_status === 'signed_in' && s.login_checked_at !== signIn.from) setSignIn({ ...signIn, done: true })
      }, () => {})
    }, 3000)
    const end = setTimeout(() => { if (!stop) setSignIn(null) }, 10 * 60_000 + 5000)
    return () => { stop = true; clearInterval(t); clearTimeout(end) }
  }, [signIn])
  useEffect(() => {
    if (!signIn?.done) return
    const t = setTimeout(() => setSignIn(null), 2500)
    return () => clearTimeout(t)
  }, [signIn])
  return <BrowserView key={shown} session={shown} own={session} onPick={setPicked} signIn={signIn} setSignIn={setSignIn} {...props} />
}

// `tab`: where it was started. `from`: the site's last check before it, so a newer one is the sign-in being seen.
interface SignIn { site: BrowserSite; tab: string; from: string | null; done: boolean }

function tabName(t: BrowserSession): string {
  if (t.kind === 'job') return `Reservation: ${t.label ?? t.title}`
  if (t.kind === 'agent') return `Coding agent ${t.id.slice(6, 10)}`
  if (t.kind === 'main') return 'Tab without a chat'
  return `Chat: ${t.label ?? (t.title || 'untitled')}`
}
const hostName = (url: string) => { try { return new URL(url).hostname } catch { return url } }

// One tab of the assistant's browser, live: the real Chrome on the homeserver, used like a browser. Click, drag, double-click,
// scroll with the wheel (or a finger), type (Korean too: the IME's committed text is sent), use shortcuts and paste, right on
// the page. The agent and the owner share it. Events are queued and sent one at a time; moves and wheel turns are merged,
// typed characters are joined, so a fast typist or a fling does not build a backlog.
function BrowserView({ session, own, onPick, onClose, wide, canToggle, onToggleWide, signIn, setSignIn }: PanelProps & { session: string; own: string; onPick: (s: string | null) => void; signIn: SignIn | null; setSignIn: (s: SignIn | null) => void }) {
  const [src, setSrc] = useState<string | null>(null)
  const [info, setInfo] = useState<BrowserState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [addr, setAddr] = useState('')
  const [editingAddr, setEditingAddr] = useState(false)
  const { approvals, forget } = useApprovals(1500)
  const pending = approvalForTab(approvals, session)
  const [tabs, setTabs] = useState<BrowserSession[]>([])
  const [lockedFor, setLockedFor] = useState(0) // a scheduled reservation holds the browser this many seconds more
  const closedRef = useRef(false) // this session has no open tab
  const [deciding, setDeciding] = useState(false)
  const [sites, setSites] = useState<BrowserSite[] | null>(null)
  const last = useRef<string | null>(null)
  const editingAddrRef = useRef(false)
  editingAddrRef.current = editingAddr
  const imgRef = useRef<HTMLImageElement>(null)
  const screenRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const inflight = useRef(false)
  const lastShot = useRef(0)
  const lastState = useRef(0)
  const activeUntil = useRef(0)
  const queue = useRef<BrowserInput[]>([])
  const draining = useRef(false)
  const composing = useRef(false)
  const justEnded = useRef(false)
  const dragging = useRef(false)
  const lastMove = useRef(0)
  const touchY = useRef<number | null>(null)
  const liveRef = useRef(false) // the live stream is delivering frames
  const frameRef = useRef<{ mime: string; data: string } | null>(null)
  const rafRef = useRef(0)

  const refresh = useCallback(async (withState = true) => {
    if (inflight.current) return
    inflight.current = true
    try {
      // The state is read about once a second.
      const needState = withState || Date.now() - lastState.current > 1000
      if (needState) lastState.current = Date.now()
      // The state first: a session without a tab has no picture to ask for.
      const st = needState ? await api.assistant.browserState(session) : null
      if (st) {
        closedRef.current = st.open === false
        setInfo(st)
        if (!editingAddrRef.current) setAddr(closedRef.current ? '' : st.url)
      }
      if (closedRef.current) { setSrc(null); setError(null); return }
      const url = await api.assistant.browserShot(session)
      const old = last.current
      last.current = url
      setSrc(url)
      if (old) setTimeout(() => URL.revokeObjectURL(old), 1000)
      setError(null)
    } catch (err) {
      setError(err instanceof Error && err.message !== 'ASSET_SESSION_EXPIRED' ? err.message : 'Browser is not reachable')
    } finally {
      inflight.current = false
    }
  }, [session])

  // The open tabs (for the switcher) and whether a reservation holds the browser. An older operator has no such list.
  useEffect(() => {
    let stop = false
    const tick = () => { if (!document.hidden) api.assistant.browserSessions().then(r => { if (!stop) { setTabs(r.sessions); setLockedFor(r.locked_seconds) } }, () => {}) }
    tick()
    const t = setInterval(tick, 4000)
    return () => { stop = true; clearInterval(t) }
  }, [])

  // The sites: loaded now, and again whenever the assistant may have recorded a sign-in (the pending question changes).
  const loadSites = useCallback(() => { api.assistant.sites().then(setSites, () => {}) }, [])
  useEffect(() => { loadSites() }, [loadSites, pending?.id])

  useEffect(() => {
    void refresh()
    const t = setInterval(() => {
      if (document.hidden || liveRef.current) return
      const now = Date.now()
      if (now > activeUntil.current && now - lastShot.current < IDLE_MS) return
      lastShot.current = now
      void refresh(false)
    }, FAST_MS)
    return () => { clearInterval(t); if (last.current) URL.revokeObjectURL(last.current) }
  }, [refresh])

  // The live view: frames and page state arrive as a stream; when it cannot (an older worker, a lost connection) the screenshot
  // polling above carries on, and the stream is tried again with a growing pause. It is closed while the tab is hidden.
  useEffect(() => {
    let stop = false
    let ctl: AbortController | null = null
    const onEvent = (ev: BrowserStreamEvent) => {
      if (ev.event === 'frame') {
        liveRef.current = true
        closedRef.current = false
        frameRef.current = ev.data
        if (!rafRef.current) {
          rafRef.current = requestAnimationFrame(() => {
            rafRef.current = 0
            const f = frameRef.current
            frameRef.current = null
            if (f) { setSrc(`data:${f.mime};base64,${f.data}`); setError(null) }
          })
        }
      } else {
        const closed = !ev.data.url // the session has no tab (not opened yet, or closed after being idle)
        closedRef.current = closed
        if (closed) { liveRef.current = false; frameRef.current = null; setSrc(null) }
        setInfo(prev => ({ tabs: prev?.tabs ?? 1, gate_open_seconds: prev?.gate_open_seconds ?? 0, last_url: prev?.last_url, open: !closed, url: ev.data.url, title: ev.data.title }))
        if (!editingAddrRef.current) setAddr(ev.data.url)
      }
    }
    const onVisible = () => { if (document.hidden) ctl?.abort() }
    document.addEventListener('visibilitychange', onVisible)
    // A stream that goes silent without closing (a stalled hop) would freeze the page and keep the screenshot fallback off: after 30 s
    // with nothing (the worker sends a ping every 15 s) it is dropped, which turns the fallback back on, and reopened.
    let lastActivity = Date.now()
    const watchdog = setInterval(() => { if (Date.now() - lastActivity > 30_000) ctl?.abort() }, 5000)
    const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
    void (async () => {
      let misses = 0
      while (!stop) {
        if (document.hidden) { await wait(500); continue }
        ctl = new AbortController()
        let got = false
        try {
          lastActivity = Date.now()
          await api.assistant.browserStream(session, ctl.signal, ev => { got = true; onEvent(ev) }, () => { lastActivity = Date.now() })
        } catch { /* falls back to polling */ }
        liveRef.current = false
        if (stop) return
        misses = got ? 0 : misses + 1
        await wait(got ? 300 : Math.min(30_000, 1000 * 2 ** Math.min(misses, 5)))
      }
    })()
    return () => { stop = true; ctl?.abort(); clearInterval(watchdog); document.removeEventListener('visibilitychange', onVisible); if (rafRef.current) cancelAnimationFrame(rafRef.current) }
  }, [session])

  // Sends queued events one at a time, merging neighbours of the same kind.
  const pump = useCallback(async () => {
    if (draining.current) return
    draining.current = true
    try {
      while (queue.current.length) {
        let ev = queue.current.shift()!
        for (let next = queue.current[0]; next; next = queue.current[0]) {
          if (ev.type === 'mouse' && ev.action === 'move' && next.type === 'mouse' && next.action === 'move') ev = queue.current.shift()!
          else if (ev.type === 'wheel' && next.type === 'wheel') { const n = queue.current.shift() as typeof ev; ev = { ...n, dx: ev.dx + n.dx, dy: ev.dy + n.dy } }
          else if (ev.type === 'text' && next.type === 'text') { ev = { type: 'text', text: ev.text + (queue.current.shift() as typeof ev).text } }
          else break
        }
        await api.assistant.browserInput(ev, session)
      }
      setError(null)
    } catch (err) {
      queue.current = []
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      draining.current = false
    }
    if (!liveRef.current) void refresh(true)
  }, [refresh, session])

  const enqueue = useCallback((ev: BrowserInput) => {
    activeUntil.current = Date.now() + ACTIVE_FOR_MS
    queue.current.push(ev)
    void pump()
  }, [pump])

  // Screen position -> fractions of the page, allowing for the bars the image is letterboxed with.
  const toFrac = (clientX: number, clientY: number) => {
    const img = imgRef.current
    if (!img || !img.naturalWidth) return null
    const r = img.getBoundingClientRect()
    const s = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight)
    const w = img.naturalWidth * s
    const h = img.naturalHeight * s
    if (!w || !h) return null
    return { fx: clamp01((clientX - (r.left + (r.width - w) / 2)) / w), fy: clamp01((clientY - (r.top + (r.height - h) / 2)) / h) }
  }

  const onMouseDown = (e: MouseEvent<HTMLImageElement>) => {
    e.preventDefault() // no native image drag or selection
    inputRef.current?.focus()
    if (e.button !== 0) return // right click would open a native menu nobody can see on the host
    const p = toFrac(e.clientX, e.clientY)
    if (!p) return
    dragging.current = true
    enqueue({ type: 'mouse', action: 'down', ...p, button: 'left', clicks: Math.max(1, Math.min(3, e.detail)) })
  }
  const onMouseMove = (e: MouseEvent<HTMLImageElement>) => {
    const now = performance.now()
    if (now - lastMove.current < 50) return
    lastMove.current = now
    const p = toFrac(e.clientX, e.clientY)
    if (p) enqueue({ type: 'mouse', action: 'move', ...p })
  }
  // The button can be released outside the image (a drag that ran past the edge).
  useEffect(() => {
    const up = (e: globalThis.MouseEvent) => {
      if (!dragging.current) return
      dragging.current = false
      const p = toFrac(e.clientX, e.clientY)
      if (p) enqueue({ type: 'mouse', action: 'up', ...p, button: 'left' })
    }
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [enqueue])

  // The wheel needs a non-passive listener: the page under the panel must not scroll with it.
  useEffect(() => {
    const el = screenRef.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 600 : 1
      const p = toFrac(e.clientX, e.clientY)
      enqueue({ type: 'wheel', dx: e.deltaX * k, dy: e.deltaY * k, ...(p ?? {}) })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [enqueue])

  // A finger drag scrolls the page (a tap still arrives as a click).
  const onTouchStart = (e: TouchEvent<HTMLDivElement>) => { touchY.current = e.touches[0]?.clientY ?? null }
  const onTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    const y = e.touches[0]?.clientY
    if (y == null || touchY.current == null) return
    const dy = touchY.current - y
    touchY.current = y
    if (dy) enqueue({ type: 'wheel', dx: 0, dy: dy * 2 })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // While an IME is composing (Korean, Japanese…) the keys belong to it; the committed text arrives with compositionend.
    if (e.nativeEvent.isComposing || e.key === 'Process' || e.key === 'Dead' || e.nativeEvent.keyCode === 229) return
    if (MODIFIER_KEYS.has(e.key)) return
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.key.toLowerCase() === 'v') return // the paste event carries the text
    if (mod || e.altKey) {
      // Shortcuts go to the page with their modifiers; Cmd acts as Control (the host is Linux).
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
      if (k.length !== 1 && !NAMED_KEYS.has(k)) return
      e.preventDefault()
      enqueue({ type: 'key', key: `${mod ? 'Control+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${k}` })
      return
    }
    if (e.key.length === 1) { e.preventDefault(); enqueue({ type: 'text', text: e.key }); return }
    if (NAMED_KEYS.has(e.key)) { e.preventDefault(); enqueue({ type: 'key', key: `${e.shiftKey ? 'Shift+' : ''}${e.key}` }) }
  }
  const onCompositionEnd = (e: CompositionEvent<HTMLTextAreaElement>) => {
    composing.current = false
    if (e.data) { enqueue({ type: 'text', text: e.data }); justEnded.current = true; setTimeout(() => { justEnded.current = false }, 0) }
    e.currentTarget.value = ''
  }
  // Keyboards that do not send usable key events (phones) deliver their text here.
  const onInput = (e: FormEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget
    const ne = e.nativeEvent as InputEvent
    if (!composing.current && !ne.isComposing && !justEnded.current && ne.data) enqueue({ type: 'text', text: ne.data })
    else if (!composing.current && !ne.isComposing && !ne.data && ne.inputType === 'insertLineBreak') enqueue({ type: 'key', key: 'Enter' })
    if (!composing.current) ta.value = ''
  }
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    const text = e.clipboardData.getData('text/plain')
    if (text) enqueue({ type: 'paste', text })
  }

  const decide = async (d: 'approve' | 'deny') => {
    if (!pending) return
    setDeciding(true)
    try { await api.assistant.decide(pending.id, d); forget(pending.id) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setDeciding(false) }
  }
  const closed = info?.open === false
  // Other open tabs; this chat's own is always offered, open or not.
  const others = tabs.filter(t => t.id !== own && t.kind !== 'check')
  const waitingIn = (id: string) => (approvals.some(a => a.session === id) ? ' · waiting for you' : '')
  const closeTab = async () => {
    if (!(await confirmDialog({ title: 'Close tab', body: 'The page is closed. Sign-ins stay.', confirmLabel: 'Close tab' }))) return
    try { await api.assistant.browserClose(session); closedRef.current = true; await refresh(true) } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
  }
  const go = (e: FormEvent) => {
    e.preventDefault()
    const v = addr.trim()
    if (!v) return
    setEditingAddr(false)
    enqueue({ type: 'open', url: /^https?:\/\//i.test(v) ? v : `https://${v}` })
  }
  // Integrations → "Set up sign-in": open the site on the page and let the assistant watch it. The owner signs in by hand and presses
  // nothing; the operator marks the site signed in when the page shows the account, and the panel notices (it reads the list every 3 s).
  // The bar appears once the watch really runs (and the baseline is the list as it is now), so it never promises a watch that failed.
  const startSignIn = async (s: BrowserSite) => {
    setError(null)
    try {
      const list = await api.assistant.sites()
      setSites(list)
      const from = list.find(x => x.id === s.id)?.login_checked_at ?? null
      await api.assistant.watchSignIn(s.id, session)
      enqueue({ type: 'open', url: s.url })
      setSignIn({ site: s, tab: session, from, done: false })
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
  }
  const startSignInRef = useRef(startSignIn)
  startSignInRef.current = startSignIn
  useEffect(() => {
    const take = () => { const r = signInRequest; signInRequest = null; if (r) void startSignInRef.current(r) }
    take()
    window.addEventListener(SIGNIN_EVENT, take)
    return () => window.removeEventListener(SIGNIN_EVENT, take)
  }, [])
  const cancelSignIn = () => {
    if (signIn) api.assistant.stopSignInWatch(signIn.site.id).catch(() => {})
    setSignIn(null)
  }
  // The list changes when a watched sign-in is seen.
  useEffect(() => { if (signIn?.done) loadSites() }, [signIn?.done, loadSites])

  return (
    <aside className="br-panel" aria-label="Browser">
      <div className="br-head">
        <Icon name="globe" size={14} />
        {others.length > 0 || session !== own ? (
          <select className="as-move-select br-tabs" value={session} onChange={e => onPick(e.target.value === own ? null : e.target.value)} aria-label="Browser tab" title={info?.url}>
            <option value={own}>{own === 'main' ? 'Browser' : "This chat's tab"}{waitingIn(own)}</option>
            {others.map(t => <option key={t.id} value={t.id}>{tabName(t)}{waitingIn(t.id)}</option>)}
            {session !== own && !others.some(t => t.id === session) && <option value={session}>Closed tab</option>}
          </select>
        ) : (
          <span className="br-title" title={info?.url}>{info ? (closed ? 'Browser' : info.title || info.url) : 'Browser'}</span>
        )}
        {tabs.some(t => t.id === session && !t.locked) && !lockedFor && <button className="icon-btn" onClick={() => void closeTab()} aria-label="Close this tab" title="Close this tab (sign-ins stay)"><Icon name="trash" size={16} /></button>}
        <button className="icon-btn br-wide-btn" onClick={onToggleWide} disabled={!canToggle} aria-label={wide ? 'Narrower browser' : 'Wider browser'} aria-pressed={wide} title={!canToggle ? 'No room to widen: close the conversation list' : wide ? 'Narrower' : 'Wider (or drag the edge)'}><Icon name={wide ? 'collapse' : 'expand'} size={16} /></button>
        <button className="icon-btn" onClick={onClose} aria-label="Close browser" title="Close browser"><Icon name="close" size={16} /></button>
      </div>
      {pending && (
        <div className="br-approval">
          <span className="as-proposal-kind"><Icon name="lock" size={12} /> {approvalWords(pending.kind).head}</span>
          <p className="as-proposal-summary">{pending.summary}</p>
          <div className="as-proposal-actions">
            {approvalWords(pending.kind).yes && <button className="btn-primary btn-sm" onClick={() => decide('approve')} disabled={deciding}>{approvalWords(pending.kind).yes}</button>}
            <button className="btn-ghost btn-sm" onClick={() => decide('deny')} disabled={deciding}>{approvalWords(pending.kind).no}</button>
          </div>
        </div>
      )}
      {error && <p className="as-error">{error}</p>}
      {lockedFor > 0 && <p className="as-meta br-locked"><Icon name="lock" size={12} /> A scheduled reservation is running: you can watch, other actions wait until it ends.</p>}
      <div className="br-page">
      <form className="br-addr" onSubmit={go}>
        <button type="button" className="icon-btn" onClick={() => enqueue({ type: 'back' })} aria-label="Back" title="Back"><Icon name="chevronLeft" size={16} /></button>
        <button type="button" className="icon-btn" onClick={() => enqueue({ type: 'forward' })} aria-label="Forward" title="Forward"><Icon name="chevronRight" size={16} /></button>
        <button type="button" className="icon-btn" onClick={() => enqueue({ type: 'reload' })} aria-label="Reload page" title="Reload"><Icon name="refresh" size={16} /></button>
        <input value={addr} onChange={e => setAddr(e.target.value)} onFocus={e => { setEditingAddr(true); e.currentTarget.select() }} onBlur={() => setEditingAddr(false)} placeholder="Address (https://…)" aria-label="Address" autoComplete="off" autoCapitalize="off" spellCheck={false} />
      </form>
      <div className="br-sites">
        {(sites ? sites.filter(s => s.enabled && s.quick_link) : FALLBACK_SITES.map(s => ({ ...s, id: s.url, login_status: 'unknown' as const, login_checked_at: null, login_note: '' }))).map(s => (
          <button key={s.id} className={`btn-ghost btn-sm${s.login_status === 'needs_login' ? ' br-site-warn' : ''}`} onClick={() => enqueue({ type: 'open', url: s.url })} title={'domains' in s ? signInText(s as BrowserSite) : undefined}>{s.label}{s.login_status === 'needs_login' && <span className="br-dot" aria-label="needs sign-in" />}</button>
        ))}
      </div>
      {signIn && signIn.tab === session && (
        <div className="br-signin">
          <span className="as-proposal-kind"><Icon name="lock" size={12} /> {signIn.done ? `Signed in to ${signIn.site.label}` : `Signing in to ${signIn.site.label}`}</span>
          {!signIn.done && <p className="as-meta">Sign in on the page below (a phone confirmation or a robot check too). The assistant watches the page and marks the site signed in by itself; it never sees your password.</p>}
          {!signIn.done && (
            <div className="as-proposal-actions">
              <button type="button" className="btn-ghost btn-sm" onClick={cancelSignIn}>Cancel</button>
            </div>
          )}
        </div>
      )}
      <div className="br-screen" ref={screenRef} onTouchStart={onTouchStart} onTouchMove={onTouchMove} onContextMenu={e => e.preventDefault()}>
        {closed ? (
          <div className="br-closed">
            <p className="as-meta">No tab is open here. Pick a site above or type an address.</p>
            {info?.last_url && <button type="button" className="btn-ghost btn-sm" onClick={() => enqueue({ type: 'reload' })}><Icon name="refresh" size={14} /> Reopen {hostName(info.last_url)}</button>}
          </div>
        ) : src
          ? <img ref={imgRef} src={src} alt="The assistant's browser page" onMouseDown={onMouseDown} onMouseMove={onMouseMove} draggable={false} />
          : !error && <p className="as-meta">Loading…</p>}
        <textarea
          ref={inputRef}
          className="br-input"
          aria-label="Browser input: click the page, then type"
          onKeyDown={onKeyDown}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={onCompositionEnd}
          onInput={onInput}
          onPaste={onPaste}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          rows={1}
        />
      </div>
      <p className="as-meta br-note">The real Chrome on the homeserver, shared with the assistant: each chat has its own tab, sign-ins are shared. Click, drag, scroll, type and paste right on the page; sign in here yourself, the assistant never sees passwords. Right-click and copying out are not forwarded.</p>
      </div>
    </aside>
  )
}

// A reservation the assistant proposed. Nothing is scheduled until the owner approves (the passkey session): then at the
// opening time the operator tries the slots from the latest and confirms the first one it gets, only if it costs nothing.
export function ReservationProposal({ part }: { part: ToolPart }) {
  let p: Partial<ReservationInput> & { status?: string } = {}
  try { p = JSON.parse(part.result?.output ?? '') } catch { /* shown from the input */ }
  const input = { ...(part.input as ReservationInput), ...p }
  const doneKey = `kp-reservation:${part.id}`
  const [state, setState] = useState<'idle' | 'saving' | 'scheduled' | 'dismissed'>(() => (readStore(doneKey) ? 'scheduled' : 'idle'))
  const [when, setWhen] = useState<string | null>(readStore(doneKey))
  const [error, setError] = useState<string | null>(null)
  const naver = /^https:\/\/(m\.)?booking\.naver\.com\//.test(input.shop_url ?? '')
  const slots = [...(input.slots ?? [])].sort()
  if (!naver) slots.reverse()
  const approve = async () => {
    setState('saving')
    setError(null)
    try {
      const j = await api.assistant.addReservation({ shop_name: input.shop_name, shop_url: input.shop_url, party: input.party, slots, open_time: input.open_time, ...(input.date ? { date: input.date } : {}), ...(input.mode ? { mode: input.mode } : {}), ...(naver ? { max_amount_krw: input.max_amount_krw, product: input.product, fallback_urls: input.fallback_urls, from_date: input.from_date, to_date: input.to_date } : {}) })
      const text = `${j.date} ${j.open_time}`
      writeStore(doneKey, text)
      setWhen(text)
      setState('scheduled')
    } catch (err) {
      setState('idle')
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <div className="as-proposal">
      <div className="as-proposal-head">
        <Icon name="calendar" size={14} />
        <span className="as-proposal-kind">{input.mode === 'dry_run' ? 'Reservation dry run' : 'Scheduled reservation'}</span>
        <span className="as-proposal-title">{input.shop_name}</span>
      </div>
      {naver ? (
        <>
          <p className="as-proposal-summary">Opens {input.open_time} KST{input.date ? ` · ${input.date}` : ''} · {input.product ? `${input.product} · ` : ''}pays up to {(input.max_amount_krw ?? 0).toLocaleString('en-US')} KRW</p>
          <p className="as-meta as-page">Page: <a href={input.shop_url} target="_blank" rel="noreferrer">{input.shop_url.split('?')[0].replace('https://', '')}</a></p>
          <p className="as-meta">
            {input.mode === 'dry_run'
              ? 'Goes as far as the booking form and stops: nothing is booked or paid.'
              : 'When it opens, the assistant takes the browser over, waits in Naver’s queue if there is one, takes the earliest day and presses the booking button once, only if the form matches this card. Anything uncertain is left on the page for you. You type any payment password yourself.'}
            {input.from_date || input.to_date ? ` Days: ${input.from_date ?? 'any'} to ${input.to_date ?? 'any'}.` : ''}
            {slots.length ? ` Preferred times: ${slots.join(', ')}.` : ''}
            {input.fallback_urls?.length ? ` Also tries ${input.fallback_urls.length} other item${input.fallback_urls.length === 1 ? '' : 's'} of the shop.` : ''}
          </p>
        </>
      ) : (
        <>
          <p className="as-proposal-summary">Opens {input.open_time} KST{input.date ? ` · ${input.date}` : ''} · {input.party} {input.party === 1 ? 'person' : 'people'} · slots {slots.join(' → ')} (latest first)</p>
          <p className="as-meta">{input.mode === 'dry_run'
            ? 'Goes as far as the final dialog and stops: nothing is booked.'
            : 'When it opens, the assistant takes the browser over (your input pauses), tries the slots in that order and confirms the first one it gets. It confirms only a reservation that costs nothing: a payment or a deposit stops it. You can cancel in Integrations until it runs.'}</p>
        </>
      )}
      {error && <p className="as-error">{error}</p>}
      <div className="as-proposal-actions">
        {state === 'scheduled' && <span className="as-meta">Scheduled for {when}</span>}
        {state === 'dismissed' && <span className="as-meta">Dismissed</span>}
        {(state === 'idle' || state === 'saving') && (
          <>
            <button type="button" className="btn-primary btn-sm" onClick={approve} disabled={state === 'saving'}>Approve and schedule</button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setState('dismissed')} disabled={state === 'saving'}>Dismiss</button>
          </>
        )}
      </div>
    </div>
  )
}

// A reservation watch the assistant proposed for a full Catch Table shop. Nothing starts until Approve (the passkey session): then the browser
// looks at the shop's free slots about every 5 minutes and, when a table inside the window is free, holds the booking form for the owner.
export function WatchProposal({ part }: { part: ToolPart }) {
  let p: Partial<WatchInput> & { status?: string } = {}
  try { p = JSON.parse(part.result?.output ?? '') } catch { /* shown from the input */ }
  const input = { ...(part.input as WatchInput), ...p }
  const doneKey = `kp-watch:${part.id}`
  const [state, setState] = useState<'idle' | 'saving' | 'watching' | 'dismissed'>(() => (readStore(doneKey) ? 'watching' : 'idle'))
  const [until, setUntil] = useState<string | null>(readStore(doneKey))
  const [error, setError] = useState<string | null>(null)
  const dates = [...(input.dates ?? [])].sort()
  const approve = async () => {
    setState('saving')
    setError(null)
    try {
      const w = await api.assistant.addWatch({ shop_name: input.shop_name, shop_url: input.shop_url, party: input.party, dates, from_time: input.from_time, to_time: input.to_time, ...(input.mode ? { mode: input.mode } : {}) })
      writeStore(doneKey, w.expires_on)
      setUntil(w.expires_on)
      setState('watching')
    } catch (err) {
      setState('idle')
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <div className="as-proposal">
      <div className="as-proposal-head">
        <Icon name="calendar" size={14} />
        <span className="as-proposal-kind">{input.mode === 'dry_run' ? 'Table watch dry run' : 'Table watch'}</span>
        <span className="as-proposal-title">{input.shop_name}</span>
      </div>
      <p className="as-proposal-summary">{dates.join(', ')} · {input.from_time}–{input.to_time} · {input.party} {input.party === 1 ? 'person' : 'people'}</p>
      <p className="as-meta">{input.mode === 'dry_run'
        ? 'Looks about every 5 minutes. When a table is free it runs the checks on the real page and reports what a real run would have done: nothing is held for you, opened or booked.'
        : 'Looks about every 5 minutes. When a table inside the window is free, the assistant takes it to the booking form, keeps it for a few minutes and sends you a push; it is booked only when you tap Confirm. Only a reservation that costs nothing. You can cancel the watch in the schedule.'}</p>
      {error && <p className="as-error">{error}</p>}
      <div className="as-proposal-actions">
        {state === 'watching' && <span className="as-meta">Watching{until ? ` until ${until}` : ''}</span>}
        {state === 'dismissed' && <span className="as-meta">Dismissed</span>}
        {(state === 'idle' || state === 'saving') && (
          <>
            <button type="button" className="btn-primary btn-sm" onClick={approve} disabled={state === 'saving'}>Approve and watch</button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setState('dismissed')} disabled={state === 'saving'}>Dismiss</button>
          </>
        )}
      </div>
    </div>
  )
}

// A site the assistant proposed for the browser's list. Nothing is added until Add (the passkey session); the card shows the
// tool input, the operator's result only says whether it exists already.
export function SiteProposal({ part }: { part: ToolPart }) {
  const input = part.input as { label: string; url: string; login_domains?: string[]; note?: string }
  let exists = false
  try { exists = (JSON.parse(part.result?.output ?? '') as { status?: string }).status === 'exists' } catch { /* proposed */ }
  const doneKey = `kp-site-added:${part.id}`
  const [state, setState] = useState<'idle' | 'adding' | 'added' | 'dismissed'>(() => (readStore(doneKey) ? 'added' : 'idle'))
  const [error, setError] = useState<string | null>(null)
  const add = async () => {
    setState('adding')
    setError(null)
    try {
      await api.assistant.addSite({ label: input.label, url: input.url, ...(input.login_domains?.length ? { login_domains: input.login_domains } : {}), ...(input.note ? { note: input.note } : {}), created_by: 'assistant' })
      writeStore(doneKey, '1')
      setState('added')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/already in the list/i.test(msg)) { writeStore(doneKey, '1'); setState('added') } else { setState('idle'); setError(msg) }
    }
  }
  let host = input.url
  try { host = new URL(input.url).hostname } catch { /* shown as typed */ }
  return (
    <div className="as-proposal">
      <div className="as-proposal-head">
        <Icon name="globe" size={14} />
        <span className="as-proposal-kind">{exists ? 'Site already listed' : 'Add site to the browser'}</span>
        <span className="as-proposal-title">{input.label}</span>
      </div>
      <p className="as-proposal-summary">{host}{input.login_domains?.length ? ` · signs in through ${input.login_domains.join(', ')}` : ''}</p>
      {input.note && <p className="as-meta">{input.note}</p>}
      {error && <p className="as-error">{error}</p>}
      <div className="as-proposal-actions">
        {exists && <span className="as-meta">Already in the list</span>}
        {!exists && state === 'added' && <span className="as-meta">Added</span>}
        {!exists && state === 'dismissed' && <span className="as-meta">Dismissed</span>}
        {!exists && (state === 'idle' || state === 'adding') && (
          <>
            <button type="button" className="btn-primary btn-sm" onClick={add} disabled={state === 'adding'}>Add</button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setState('dismissed')} disabled={state === 'adding'}>Dismiss</button>
          </>
        )}
      </div>
    </div>
  )
}

// The first visit of the assistant to a site that is not on the list (browser_open waits for this answer): shown at the end of the
// running turn, where the owner is looking. Allow lists the site for good; the open goes on by itself.
export function SiteConsent() {
  const chatId = useSyncExternalStore(assistantStore.subscribe, () => assistantStore.get().chat.id)
  const { approvals, forget } = useApprovals(1500)
  const ask = approvalForChat(approvals.filter(a => a.kind === 'site'), chatId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!ask) return null
  const decide = async (d: 'approve' | 'deny') => {
    setBusy(true)
    setError(null)
    try { await api.assistant.decide(ask.id, d); forget(ask.id) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const words = approvalWords('site')
  return (
    <div className="as-proposal as-approval">
      <div className="as-proposal-head">
        <Icon name="globe" size={14} />
        <span className="as-proposal-kind">{words.head}</span>
        {ask.site?.label && <span className="as-proposal-title">{ask.site.label}</span>}
      </div>
      <p className="as-proposal-summary">{ask.summary}</p>
      {ask.url && <p className="as-meta as-approval-url">{ask.url}</p>}
      {error && <p className="as-error">{error}</p>}
      <div className="as-proposal-actions">
        <button type="button" className="btn-primary btn-sm" onClick={() => decide('approve')} disabled={busy}>{words.yes}</button>
        <button type="button" className="btn-ghost btn-sm" onClick={() => decide('deny')} disabled={busy}>{words.no}</button>
      </div>
    </div>
  )
}

// The approvals that are waiting, wherever the turns that asked for them were started (a card in a chat only shows its
// own). Polls while mounted; renders nothing when none waits. `hide`: the open chat already shows the card of its own.
export function PendingApproval({ hide }: { hide?: boolean }) {
  const chatId = useSyncExternalStore(assistantStore.subscribe, () => assistantStore.get().chat.id)
  const { approvals, forget } = useApprovals(3000)
  const own = hide ? approvalForChat(approvals, chatId) : null
  const list = useSyncExternalStore(assistantStore.subscribe, () => assistantStore.get().list)
  // A question from a chat that is not the open one says which chat asks.
  const from = (a: AssistantApproval) => (a.conversation_id && a.conversation_id !== chatId ? list?.find(c => c.id === a.conversation_id)?.title ?? 'another chat' : null)
  return <>{approvals.filter(a => a !== own).map(a => <WaitingApproval key={a.id} approval={a} from={from(a)} onDone={() => forget(a.id)} />)}</>
}

function WaitingApproval({ approval, from, onDone }: { approval: AssistantApproval; from: string | null; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const decide = async (d: 'approve' | 'deny') => {
    setBusy(true)
    setError(null)
    try { await api.assistant.decide(approval.id, d); onDone() } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const words = approvalWords(approval.kind)
  return (
    <div className="as-proposal as-approval">
      <div className="as-proposal-head"><Icon name="lock" size={14} /><span className="as-proposal-kind">{words.head}</span></div>
      {from && <p className="as-meta as-approval-url">From chat: {from}</p>}
      <p className="as-proposal-summary">{approval.summary}</p>
      {error && <p className="as-error">{error}</p>}
      <div className="as-proposal-actions">
        {words.yes && <button type="button" className="btn-primary btn-sm" onClick={() => decide('approve')} disabled={busy}>{words.yes}</button>}
        <button type="button" className="btn-ghost btn-sm" onClick={() => decide('deny')} disabled={busy}>{words.no}</button>
      </div>
    </div>
  )
}
