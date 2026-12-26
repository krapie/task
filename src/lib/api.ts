import { trackInflight } from './inflight'
import { keepsOpenAway, lapsed, readMarker, writeMarker } from './stepUpMarker'
import type { AssistantApproval, AssistantConversation, BrowserSite, BrowserSiteInput, ReservationInput, ReservationJob, ReservationWatch, WatchInput, BrowserStreamEvent, AssistantChoice, AssistantEvent, AssistantFolder, AssistantProfile, BrowserInput, BrowserSession, BrowserState, Note, NoteSummary, AssistantSummary, Template, Addition, Settings, ExportData, DailyData, Slot, CalendarEvent, EventInput, MailAccount, MailItem, MailThread, MailCategory, MailUnreadCounts, MailFolder, MailRule, MailRuleKind, MailSyncStatus, NewsItem, NewsCategory, NewsSource, Briefing, TodoItem, GoalPeriod, GoalCategory, GoalItem, AssetSummary, FinanceStatus, FinanceNotifySettings, HealthSummary, HealthReport, PushDevice, TraderSummary, RoutineHistory } from '../types'

// Sign-in is on auth.kevinprk.com. Its session cookie (host-only on auth,
// same-site with task) is exchanged for a 15-minute access token that lives
// only in memory. Task also works signed out, so a missing session is not an
// error here: callers just stay in local mode.
const AUTH_URL = 'https://auth.kevinprk.com'

type TokenResponse = {
  access_token: string
  expires_in: number
  user: { username: string }
  error?: string
  login_url?: string
}

let _token: string | null = null
let _tokenExpiresAt = 0
let _username: string | null = null
let _tokenPromise: Promise<string | null> | null = null

function tokenURL(stepUp: boolean, returnTo: string): string {
  return `${AUTH_URL}/api/token?aud=task${stepUp ? '&step_up=1' : ''}&return=${encodeURIComponent(returnTo)}`
}

// Why the last token request returned null: the session is really gone, or auth could not be reached.
export type TokenFailure = 'signed-out' | 'network'
let _failure: TokenFailure = 'signed-out'
const TOKEN_TIMEOUT_MS = 8000

// kp_auth is a non-credential hint cookie on .kevinprk.com: "probably signed in".
export const hasAuthHint = () => document.cookie.split('; ').some(c => c.startsWith('kp_auth='))

// Fired when a request finds the session gone, so the app drops to guest mode without a page reload.
export const AUTH_LOST_EVENT = 'kp-auth-lost'

// Returns a valid access token, refreshing it near expiry. null = no token (see _failure).
async function ensureToken(force = false): Promise<string | null> {
  if (!force && _token && _tokenExpiresAt - 60_000 > Date.now()) return _token
  if (_tokenPromise) return _tokenPromise
  _tokenPromise = (async () => {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), TOKEN_TIMEOUT_MS)
    try {
      const res = await fetch(tokenURL(false, location.href), { credentials: 'include', signal: ctl.signal })
      if (!res.ok) {
        // 401/403: no session or not allowed. Anything else is auth being unwell: keep the old token state.
        if (res.status === 401 || res.status === 403) {
          _token = null
          _username = null
          _failure = 'signed-out'
        } else {
          _failure = 'network'
        }
        return null
      }
      const data = (await res.json()) as TokenResponse
      _token = data.access_token
      _tokenExpiresAt = Date.now() + data.expires_in * 1000
      _username = data.user.username
      return _token
    } catch {
      _failure = 'network'
      return null
    } finally {
      clearTimeout(timer)
      _tokenPromise = null
    }
  })()
  return _tokenPromise
}

function headers(token?: string | null): Record<string, string> {
  const t = token ?? _token
  return {
    'Content-Type': 'application/json',
    ...(t ? { Authorization: `Bearer ${t}` } : {}),
  }
}

const req = <T,>(method: string, path: string, body?: unknown): Promise<T> =>
  trackInflight(reqInner<T>(method, path, body), path.split('/')[1] ?? '')

async function reqInner<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (_token) await ensureToken()
  const res = await fetch(`/api${path}`, {
    method,
    headers: headers(),
    credentials: 'include',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })

  if (res.status === 401 && _token) {
    const newToken = await ensureToken(true)
    if (!newToken) {
      // Really signed out: let the app drop to guest mode. A network failure just fails this request.
      if (_failure === 'signed-out') window.dispatchEvent(new Event(AUTH_LOST_EVENT))
      throw new Error(_failure === 'signed-out' ? 'Session expired' : 'Network error. Try again.')
    }
    const retry = await fetch(`/api${path}`, {
      method,
      headers: headers(newToken),
      credentials: 'include',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    if (!retry.ok) {
      const err = await retry.json().catch(() => ({ error: retry.statusText }))
      throw new Error((err as { error?: string }).error ?? retry.statusText)
    }
    if (retry.status === 204) return undefined as T
    return retry.json() as Promise<T>
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error((err as { error?: string }).error ?? res.statusText)
  }
  if (res.status === 204) return undefined as T
  return res.json() as Promise<T>
}

// The step-up token (Assets + Health share it) is deliberately memory-only,
// never localStorage — unlike the regular session token, a leaked copy of
// this one grants financial and health data directly with no further check.
// A desktop page reload forces a fresh passkey check, which is the intended
// tradeoff for a high-sensitivity token. The token lives until 1 hour after the passkey
// check (no refresh past that). It is also dropped when the app leaves the screen:
// at once on a desktop, after 15 minutes away on a touch device (stepUpSession.ts;
// a restart inside that time mints it again without a prompt). Every lock also
// clears the passkey check on auth, so the next unlock needs a fresh passkey and
// gets a full hour.
export type StepUpView = 'assets' | 'health' | 'trader' | 'overview' | 'assistant'
const STEP_UP_PENDING = 'task-step-up-pending'

// Where the passkey prompt sends the browser back: this very page, hash route included, so the
// user lands on the screen they left (view, Today tab, calendar month). The old ?tab=<view> link
// could not name the Assistant views and fell back to Today.
function stepUpReturn(): string {
  const u = new URL(location.href)
  u.searchParams.delete('tab')
  return u.toString()
}
let _assetToken: string | null = null
let _assetTokenExpiresAt = 0

// Fired whenever the step-up token appears or goes, so every view that depends on it
// (Assets, Health, the Assistant tab and its chat button) follows one lock state.
export const STEP_UP_EVENT = 'kp-step-up'
const stepUpChanged = () => window.dispatchEvent(new Event(STEP_UP_EVENT))

export function setAssetToken(token: string, expiresInSec: number) {
  _assetToken = token
  _assetTokenExpiresAt = Date.now() + expiresInSec * 1000
  if (keepsOpenAway()) writeMarker(Date.now())
  stepUpChanged()
}
export function clearAssetToken() {
  const had = _assetToken !== null
  _assetToken = null
  _assetTokenExpiresAt = 0
  if (!had) return // a restart that has not restored yet keeps its marker
  if (readMarker() !== 0) writeMarker(null)
  stepUpChanged()
}

// Tell auth to forget the passkey check. The marker says the lock is owed until auth has answered, so a lock
// that failed (offline, the page unloading) is sent again before any new step-up token is asked for.
let _lockSent: Promise<boolean> | null = null
function sendStepUpLock(): Promise<boolean> {
  writeMarker(0)
  const sent = fetch(`${AUTH_URL}/api/step-up/lock`, { method: 'POST', credentials: 'include', keepalive: true, signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS) })
    .then(res => res.ok || res.status === 401, () => false) // 401: no session, so nothing to forget
    .then(done => {
      if (done && readMarker() === 0) writeMarker(null)
      return done
    })
  _lockSent = sent
  void sent.finally(() => { if (_lockSent === sent) _lockSent = null })
  return sent
}
// False: an earlier session still has to be locked and auth cannot be reached.
async function settleStepUpLock(): Promise<boolean> {
  if (_lockSent) await _lockSent
  const at = readMarker()
  return at === null || !lapsed(at) ? true : sendStepUpLock()
}

// After a restart on a touch device: unlock again if the app was away for less than the limit and auth still
// counts the passkey check. Never leaves the page for the passkey prompt.
let _restoring: Promise<void> | null = null
function restoreStepUp(): Promise<void> {
  _restoring ??= (async () => {
    if (!keepsOpenAway() || hasAssetToken()) return
    const at = readMarker()
    if (at === null) return
    if (lapsed(at)) { await settleStepUpLock(); return }
    const res = await fetch(tokenURL(true, location.href), { credentials: 'include', signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS) })
    if (res.status === 401 || res.status === 403) {
      if (readMarker() === at) writeMarker(null)
      return
    }
    const data = (await res.json()) as Partial<TokenResponse>
    const now = readMarker() // the request may have slept through the limit
    if (res.ok && data.access_token && data.expires_in && now !== null && !lapsed(now) && !hasAssetToken()) {
      setAssetToken(data.access_token, data.expires_in)
    }
  })()
    .catch(() => { /* offline: the marker stays, the next return tries again */ })
    .finally(() => { _restoring = null })
  return _restoring
}
export function hasAssetToken(): boolean {
  return Boolean(_assetToken) && Date.now() < _assetTokenExpiresAt
}
export function assetTokenRemainingMs(): number {
  return Math.max(0, _assetTokenExpiresAt - Date.now())
}

// A phone that leaves the app can break a request in flight. The unlock survives that now, so a read is sent
// once more when the app is back, instead of leaving the view on "failed".
let _hides = 0
document.addEventListener('visibilitychange', () => { if (document.hidden) _hides++ })
const backOnScreen = () => new Promise<void>(resolve => {
  const go = () => {
    if (document.hidden) return
    document.removeEventListener('visibilitychange', go)
    setTimeout(resolve, 1000) // the network needs a moment
  }
  document.addEventListener('visibilitychange', go)
  go()
})

// `token`: send this step-up token instead of the current one (a save that was asked for before a lock still
// has to go out with the token it was asked for with).
async function assetReq<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
  const hides = _hides
  try {
    return await assetReqOnce<T>(method, path, body, token)
  } catch (err) {
    if (method !== 'GET' || hides === _hides || !(err instanceof TypeError)) throw err // TypeError: the network
    await backOnScreen()
    return assetReqOnce<T>(method, path, body, token) // throws ASSET_SESSION_EXPIRED if it locked meanwhile
  }
}

async function assetReqOnce<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
  if (!token && !hasAssetToken()) {
    clearAssetToken()
    throw new Error('ASSET_SESSION_EXPIRED')
  }
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token ?? _assetToken}` },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  if (res.status === 401) {
    clearAssetToken()
    throw new Error('ASSET_SESSION_EXPIRED')
  }
  if (res.status === 403) {
    // Valid passkey, but this account may not see personal data.
    clearAssetToken()
    throw new Error('STEP_UP_FORBIDDEN')
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error((err as { error?: string }).error ?? res.statusText)
  }
  if (res.status === 204) return undefined as T
  return await (res.json() as Promise<T>)
}

// Notes: the plain session reaches the notes that are not hidden, the step-up token (while unlocked) all of
// them. The server decides by the token, so unlocked requests carry it and locked ones the normal session.
const noteReq = <T,>(method: string, path: string, body?: unknown, stepUpToken?: string | null): Promise<T> =>
  stepUpToken ? assetReq<T>(method, path, body, stepUpToken) : hasAssetToken() ? assetReq<T>(method, path, body) : req<T>(method, path, body)

// The chats of the Assistant agent work without the passkey: unlocked, a chat request carries the step-up token
// (both agents); locked, the plain session (the Assistant agent only, the server decides). What the locked session
// cannot do answers 423, thrown as PASSKEY_NEEDED. The browser, approvals and reservations stay assetReq.
export const PASSKEY_NEEDED = 'PASSKEY_NEEDED'
async function chatToken(): Promise<{ token: string; stepUp: boolean }> {
  if (hasAssetToken()) return { token: _assetToken!, stepUp: true }
  const t = await ensureToken()
  if (!t) throw new Error('Session expired')
  return { token: t, stepUp: false }
}
async function chatReq<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (hasAssetToken()) {
    try { return await assetReq<T>(method, path, body) } catch (err) {
      if (err instanceof Error && err.message === 'This needs your passkey') throw new Error(PASSKEY_NEEDED)
      throw err
    }
  }
  const { token } = await chatToken()
  const res = await fetch(`/api${path}`, { method, headers: headers(token), credentials: 'include', body: body !== undefined ? JSON.stringify(body) : undefined })
  if (res.status === 423) throw new Error(PASSKEY_NEEDED)
  if (res.status === 401) throw new Error('Session expired')
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error((err as { error?: string }).error ?? res.statusText)
  }
  if (res.status === 204) return undefined as T
  return await (res.json() as Promise<T>)
}

// Assistant chat: SSE from the operator via task-api, with the token chatToken picks.
const tab = (session: string) => `?session=${encodeURIComponent(session)}`

async function assistantChat(conversationId: string | null, question: string, onEvent: (e: AssistantEvent) => void, signal: AbortSignal, profile: AssistantChoice = 'auto'): Promise<void> {
  const { token, stepUp } = await chatToken()
  const res = await fetch('/api/assistant/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ conversation_id: conversationId ?? undefined, question, profile: conversationId || profile === 'auto' ? undefined : profile }),
    signal,
  })
  if (res.status === 423) throw new Error(PASSKEY_NEEDED)
  if (res.status === 401) { if (stepUp) { clearAssetToken(); throw new Error('ASSET_SESSION_EXPIRED') } throw new Error('Session expired') }
  if (res.status === 403) { if (stepUp) clearAssetToken(); throw new Error('STEP_UP_FORBIDDEN') }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({})) as { error?: string }
    throw new Error(res.status === 429 ? 'The assistant is already answering in several chats. Try again when one finishes.' : data.error ?? `HTTP ${res.status}`)
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += value
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i)
      buf = buf.slice(i + 2)
      for (const line of frame.split('\n')) {
        if (line.startsWith('data: ')) onEvent(JSON.parse(line.slice(6)) as AssistantEvent)
      }
    }
  }
}

export const api = {
  auth: {
    // Resolves the current SSO session without redirecting.
    session: async (): Promise<{ status: 'in'; username: string } | { status: 'out' } | { status: 'error' }> => {
      const t = await ensureToken(true)
      if (t && _username) return { status: 'in', username: _username }
      return { status: _failure === 'network' ? 'error' : 'out' }
    },
    me: () => req<{ username: string }>('GET', '/auth/me'),
    signIn: () => {
      location.assign(`${AUTH_URL}/login?redirect=${encodeURIComponent(location.href)}`)
    },
    // Ends the central session (every kevinprk.com app), then returns here.
    signOut: () => {
      _token = null
      location.assign(`${AUTH_URL}/logout?redirect=${encodeURIComponent(location.origin + '/')}`)
    },
  },
  templates: {
    getAll: () => req<Record<Slot, Template[]>>('GET', '/templates'),
    create: (slot: Slot, text: string) => req<Template>('POST', '/templates', { slot, text }),
    update: (id: string, text: string) => req<Template>('PUT', `/templates/${id}`, { text }),
    remove: (id: string) => req<void>('DELETE', `/templates/${id}`),
    reorder: (slot: Slot, ids: string[]) => req<void>('PUT', '/templates/reorder', { slot, ids }),
    link: (id: string, targetId: string) => req<Template[]>('POST', `/templates/${id}/link`, { target_id: targetId }),
    unlink: (id: string) => req<{ ok: boolean }>('DELETE', `/templates/${id}/link`),
  },
  routines: {
    history: (today: string, date: string, tz: string) =>
      req<RoutineHistory>('GET', `/routines/history?today=${today}&date=${date}&tz=${encodeURIComponent(tz)}`),
  },
  daily: {
    get: (slotDate: string) => req<DailyData>('GET', `/daily/${slotDate}`),
    addAddition: (slotDate: string, text: string) =>
      req<Addition>('POST', '/daily/additions', { slotDate, text }),
    updateAddition: (id: string, text: string) =>
      req<Addition>('PUT', `/daily/additions/${id}`, { text }),
    removeAddition: (id: string) => req<void>('DELETE', `/daily/additions/${id}`),
    toggleTemplate: (templateId: string, slotDate: string, completed: boolean) =>
      req<{ ok: boolean; groupCompleted: string[] }>('POST', '/daily/toggle', { type: 'template', id: templateId, slotDate, completed }),
    skipTemplate: (templateId: string, slotDate: string, skipped: boolean) =>
      req<{ ok: boolean }>('POST', '/daily/skip', { id: templateId, slotDate, skipped }),
    setDayOff: (slotDates: string[], off: boolean, reason?: string) =>
      req<{ ok: boolean; count: number }>('POST', '/daily/dayoff', { slotDates, off, reason }),
    toggleAddition: (additionId: string, completed: boolean) =>
      req<void>('POST', '/daily/toggle', { type: 'addition', id: additionId, completed }),
    getAdditionsRange: (from: string, to: string) =>
      req<Addition[]>('GET', `/daily/additions/range?from=${from}&to=${to}`),
  },
  events: {
    getAll: () => req<CalendarEvent[]>('GET', '/events'),
    create: (data: EventInput) =>
      req<CalendarEvent>('POST', '/events', data),
    update: (id: string, data: EventInput) =>
      req<CalendarEvent>('PUT', `/events/${id}`, data),
    remove: (id: string) => req<void>('DELETE', `/events/${id}`),
    toggle: (id: string, slot_date: string, completed: boolean) =>
      req<void>('POST', `/events/${id}/toggle`, { slot_date, completed }),
  },
  settings: {
    get: () => req<Settings>('GET', '/settings'),
    update: (s: Partial<Settings>) => req<Settings>('PUT', '/settings', s),
  },
  export: () => req<ExportData>('GET', '/export'),
  import: (data: ExportData, mode: 'merge' | 'replace') =>
    req<void>('POST', '/import', { data, mode }),
  mail: {
    getAccounts: () => req<MailAccount[]>('GET', '/mail/accounts'),
    addAccount: (data: Omit<MailAccount, 'id' | 'last_synced'>) =>
      req<MailAccount>('POST', '/mail/accounts', data),
    removeAccount: (id: string) => req<void>('DELETE', `/mail/accounts/${id}`),
    getItems: (params?: { account_id?: string; unread?: boolean; flagged?: boolean; limit?: number; offset?: number }) => {
      const q = new URLSearchParams()
      if (params?.account_id) q.set('account_id', params.account_id)
      if (params?.unread !== undefined) q.set('unread', String(params.unread))
      if (params?.flagged !== undefined) q.set('flagged', String(params.flagged))
      if (params?.limit) q.set('limit', String(params.limit))
      if (params?.offset) q.set('offset', String(params.offset))
      return req<MailItem[]>('GET', `/mail/items?${q}`)
    },
    getThreads: (params?: { account_id?: string; unread?: boolean; flagged?: boolean; category?: MailCategory; limit?: number; offset?: number }) => {
      const q = new URLSearchParams()
      if (params?.account_id) q.set('account_id', params.account_id)
      if (params?.unread !== undefined) q.set('unread', String(params.unread))
      if (params?.flagged !== undefined) q.set('flagged', String(params.flagged))
      if (params?.category) q.set('category', params.category)
      if (params?.limit) q.set('limit', String(params.limit))
      if (params?.offset) q.set('offset', String(params.offset))
      return req<MailThread[]>('GET', `/mail/threads?${q}`)
    },
    getFolders: () => req<MailFolder[]>('GET', '/mail/folders'),
    createFolder: (name: string) => req<MailFolder>('POST', '/mail/folders', { name }),
    renameFolder: (id: string, name: string) => req<MailFolder>('PATCH', `/mail/folders/${encodeURIComponent(id)}`, { name }),
    // Its mail goes back to the Inbox and its rules are removed; `moved` is how many messages.
    deleteFolder: (id: string) => req<{ ok: boolean; moved: number }>('DELETE', `/mail/folders/${encodeURIComponent(id)}`),
    getRules: () => req<MailRule[]>('GET', '/mail/rules'),
    // Also moves mail already synced that the rule now decides; `moved` is how many messages.
    createRule: (rule: { kind: MailRuleKind; pattern: string; category: MailCategory }) =>
      req<{ rule: MailRule; moved: number }>('POST', '/mail/rules', rule),
    deleteRule: (id: string) => req<{ ok: boolean }>('DELETE', `/mail/rules/${encodeURIComponent(id)}`),
    unreadCounts: () => req<MailUnreadCounts>('GET', '/mail/unread-counts'),
    getThreadItems: (accountId: string, threadId: string) =>
      req<MailItem[]>('GET', `/mail/threads/items?${new URLSearchParams({ account_id: accountId, thread_id: threadId })}`),
    markThreadRead: (accountId: string, threadId: string) =>
      req<void>('POST', '/mail/threads/read', { account_id: accountId, thread_id: threadId }),
    moveThread: (accountId: string, threadId: string, category: MailCategory) =>
      req<{ category: MailCategory }>('POST', '/mail/threads/move', { account_id: accountId, thread_id: threadId, category }),
    toggleThreadFlag: (accountId: string, threadId: string) =>
      req<{ flagged: boolean }>('POST', '/mail/threads/flag', { account_id: accountId, thread_id: threadId }),
    getItem: (id: string) => req<MailItem>('GET', `/mail/items/${id}`),
    markRead: (id: string) => req<void>('POST', `/mail/items/${id}/read`),
    toggleFlag: (id: string) => req<{ flagged: boolean }>('POST', `/mail/items/${id}/flag`),
    // Starts a background sync (or joins the running one); poll syncStatus until running is false.
    sync: (opts?: { account_id?: string; force?: boolean }) => req<MailSyncStatus>('POST', '/mail/sync', opts ?? {}),
    syncStatus: () => req<MailSyncStatus>('GET', '/mail/sync'),
    translate: (id: string, target: 'ko' | 'en') =>
      req<{ translated: string; html: string | null; lang: string; cached: boolean }>('POST', `/mail/items/${id}/translate`, { target }),
  },
  // POST /api/translate: the texts of one view in a single request; the answer has the same length and order.
  translate: (texts: string[], target: 'ko' | 'en') => req<{ texts: string[] }>('POST', '/translate', { texts, target }).then(r => r.texts),
  todos: {
    getAll: () => req<TodoItem[]>('GET', '/todos'),
    create: (text: string, due_date?: string) => req<TodoItem>('POST', '/todos', { text, due_date }),
    update: (id: string, data: Partial<Pick<TodoItem, 'text' | 'completed' | 'due_date'>>) =>
      req<TodoItem>('PATCH', `/todos/${id}`, data),
    remove: (id: string) => req<void>('DELETE', `/todos/${id}`),
  },
  /** The Overview's info line: Seoul's weather and a few market numbers (cached by the server for 10 minutes). */
  briefing: () => req<Briefing>('GET', '/briefing'),
  news: {
    /** perSource caps each publisher before the merge, so a short list is not filled by one busy source. */
    getItems: (q?: { source?: string; category?: string; perSource?: number; limit?: number }) => {
      const p = new URLSearchParams()
      for (const [k, v] of Object.entries(q ?? {})) if (v !== undefined) p.set(k, String(v))
      return req<NewsItem[]>('GET', `/news${p.size ? `?${p}` : ''}`)
    },
    getSources: () => req<{ categories: NewsCategory[]; sources: NewsSource[] }>('GET', '/news/sources'),
    getFlagged: () => req<NewsItem[]>('GET', '/news/flagged'),
    flag: (item: Pick<NewsItem, 'link' | 'title' | 'author' | 'published' | 'preview' | 'source'>) =>
      req<{ flagged: boolean }>('POST', '/news/flag', item),
    unflag: (link: string) => req<{ flagged: boolean }>('POST', '/news/unflag', { link }),
  },
  goals: {
    getAll: () => req<GoalPeriod[]>('GET', '/goals'),
    createPeriod: (year: number, half?: 1 | 2) => req<GoalPeriod>('POST', '/goals/periods', { year, half: half ?? null }),
    getOrCreateGeneral: () => req<GoalPeriod>('POST', '/goals/periods/general'),
    // Yearly retrospective: one period per year with Keep / Problem / Try / Action Items categories.
    // An API that predates retros ignores `kind` and answers with a yearly goals period; refuse that instead of showing it as a retro.
    getOrCreateRetro: (year: number) => req<GoalPeriod>('POST', '/goals/periods', { year, kind: 'retro' }).then(p => {
      if (p.kind !== 'retro') throw new Error('The server does not support retros yet. Try again in a minute.')
      return p
    }),
    deletePeriod: (id: string) => req<void>('DELETE', `/goals/periods/${id}`),
    createCategory: (period_id: string, name: string) => req<GoalCategory>('POST', '/goals/categories', { period_id, name }),
    updateCategory: (id: string, name: string) => req<GoalCategory>('PUT', `/goals/categories/${id}`, { name }),
    deleteCategory: (id: string) => req<void>('DELETE', `/goals/categories/${id}`),
    createItem: (category_id: string, text: string) => req<GoalItem>('POST', '/goals/items', { category_id, text }),
    reorderItems: (category_id: string, ids: string[]) => req<void>('PUT', '/goals/items/reorder', { category_id, ids }),
    updateItem: (id: string, data: Partial<Pick<GoalItem, 'text' | 'completed' | 'crossed_out' | 'note'>>) =>
      req<GoalItem>('PUT', `/goals/items/${id}`, data),
    deleteItem: (id: string) => req<void>('DELETE', `/goals/items/${id}`),
  },
  push: {
    getVapidKey: () => req<{ key: string }>('GET', '/push/vapid-key'),
    subscribe: (sub: PushSubscriptionJSON) => req<{ ok: boolean }>('POST', '/push/subscribe', sub),
    unsubscribe: (endpoint: string) => req<{ ok: boolean }>('DELETE', '/push/unsubscribe', { endpoint }),
    test: () => req<{ sent: number }>('POST', '/push/test'),
    list: () => req<{ subscriptions: PushDevice[] }>('GET', '/push/subscriptions').then(r => r.subscriptions),
  },
  passkey: {
    // Step-up for the Assets and Health tabs: auth issues a step_up token only
    // if a passkey was used in the last hour (the token ends at that hour; a reload
    // inside it re-mints the rest without a prompt, never extended; Lock ends it). Otherwise the browser goes to auth for a passkey prompt and
    // comes back to the page it left (returnTo), where useStepUp retries automatically.
    authenticate: async (view: StepUpView, returnTo = stepUpReturn()) => {
      if (!(await settleStepUpLock())) throw new Error('Could not lock the earlier session. Check the connection and try again.')
      const res = await fetch(tokenURL(true, returnTo), { credentials: 'include' })
      const data = (await res.json().catch(() => ({}))) as Partial<TokenResponse>
      if (res.ok && data.access_token && data.expires_in) {
        setAssetToken(data.access_token, data.expires_in)
        return
      }
      if (data.login_url) {
        writeMarker(null) // an old timestamp must not lock the passkey check made on the way
        sessionStorage.setItem(STEP_UP_PENDING, view)
        location.assign(data.login_url)
        throw new Error('REDIRECTING')
      }
      throw new Error(data.error === 'access_denied' ? 'This account has no access to Task.' : 'Passkey unlock failed')
    },
    // Lock: forget the passkey check on auth, so the next unlock needs a fresh
    // passkey (and gets a full hour). Only when a token is held: the lock that
    // fires when leaving for the passkey prompt must not undo the check. Best effort;
    // the token is dropped locally either way.
    lock: (): void => {
      if (!hasAssetToken()) return
      void sendStepUpLock()
    },
    restore: restoreStepUp,
    // Set before leaving for the auth passkey prompt; consumed on return by
    // the view that started it.
    takeUnlockPending: (view: StepUpView): boolean => {
      const pending = sessionStorage.getItem(STEP_UP_PENDING) === view
      if (pending) sessionStorage.removeItem(STEP_UP_PENDING)
      return pending
    },
    manageURL: `${AUTH_URL}/account`,
  },
  trader: {
    // A body without the expected shape is an outage, not an empty account.
    getSummary: async () => {
      const t = await assetReq<TraderSummary>('GET', '/trader/summary')
      if (!t?.trader || !t.portfolio || !Array.isArray(t.etfs) || !t.buys || !Array.isArray(t.buys.rows)) throw new Error('Trader data unavailable')
      return t
    },
  },
  assets: {
    hasToken: hasAssetToken,
    clearToken: clearAssetToken,
    remainingMs: assetTokenRemainingMs,
    getSummary: () => assetReq<AssetSummary>('GET', '/assets/summary'),
    getStatus: () => assetReq<FinanceStatus>('GET', '/assets/status'),
    sync: () => assetReq<{ rowsTotal: number; rowsNew: number; rowsUpdated: number; sourceFile: string }>('POST', '/assets/sync'),
    getPasswordStatus: () => assetReq<{ isSet: boolean }>('GET', '/assets/password'),
    setPassword: (password: string) => assetReq<{ ok: boolean }>('POST', '/assets/password', { password }),
    getNotifySettings: () => assetReq<FinanceNotifySettings>('GET', '/assets/notify-settings'),
    updateNotifySettings: (s: Partial<FinanceNotifySettings>) => assetReq<{ ok: boolean }>('POST', '/assets/notify-settings', s),
  },
  assistant: {
    chat: assistantChat,
    stop: (turnId: string) => chatReq<{ stopped: boolean }>('POST', '/assistant/chat/stop', { turn_id: turnId }),
    list: () => chatReq<{ conversations: AssistantSummary[] }>('GET', '/assistant/conversations').then(r => r.conversations),
    get: (id: string) => chatReq<AssistantConversation>('GET', `/assistant/conversations/${id}`),
    remove: (id: string) => chatReq<void>('DELETE', `/assistant/conversations/${id}`),
    // Put back one change the assistant made in the Task app (an addition, a change or a deletion).
    undoChange: (changeId: string) => chatReq<{ undone: boolean }>('POST', `/assistant/changes/${encodeURIComponent(changeId)}/undo`),
    update: (id: string, patch: { title?: string; folder?: AssistantFolder; profile?: AssistantProfile }) => chatReq<void>('PATCH', `/assistant/conversations/${id}`, patch),
    // Every question that waits for the owner, oldest first (an older operator answers with one).
    approvals: () => assetReq<{ approval: AssistantApproval | null; approvals?: AssistantApproval[] }>('GET', '/assistant/approval').then(r => r.approvals ?? (r.approval ? [r.approval] : [])),
    // For the voice client (@krapie/mic-client): the token of the chat calls (chatToken), step-up while unlocked.
    voiceHeaders: async (): Promise<Record<string, string>> => ({ Authorization: `Bearer ${(await chatToken()).token}` }), // the plain token is refreshed first
    decide: (id: string, decision: 'approve' | 'deny') => assetReq<{ ok: boolean }>('POST', '/assistant/approval', { id, decision }),
    // `session`: the browser tab a call is about (a chat, a reservation run, a coding agent).
    browserSessions: () => assetReq<{ sessions: BrowserSession[]; locked_seconds: number }>('GET', '/assistant/browser/sessions'),
    browserClose: (session: string) => assetReq<{ closed: boolean }>('POST', `/assistant/browser/close${tab(session)}`, {}),
    browserState: (session: string) => assetReq<BrowserState>('GET', `/assistant/browser/state${tab(session)}`),
    // The sites the browser may use. `synced: false` = saved, but the browser worker has not taken the list yet (it pulls it every 2 minutes).
    sites: () => assetReq<{ sites: BrowserSite[] }>('GET', '/assistant/browser/sites').then(r => r.sites),
    reservations: () => assetReq<{ reservations: ReservationJob[] }>('GET', '/assistant/reservations').then(r => r.reservations),
    addReservation: (r: ReservationInput) => assetReq<{ reservation: ReservationJob }>('POST', '/assistant/reservations', r).then(x => x.reservation),
    cancelReservation: (id: string) => assetReq<{ ok: boolean }>('DELETE', `/assistant/reservations/${id}`),
    confirmHold: (id: string) => assetReq<{ ok: boolean }>('POST', `/assistant/reservations/${id}/confirm`, {}),
    watches: () => assetReq<{ watches: ReservationWatch[] }>('GET', '/assistant/reservation-watches').then(r => r.watches),
    addWatch: (w: WatchInput) => assetReq<{ watch: ReservationWatch }>('POST', '/assistant/reservation-watches', w).then(x => x.watch),
    cancelWatch: (id: string) => assetReq<{ ok: boolean }>('DELETE', `/assistant/reservation-watches/${id}`),
    addSite: (s: BrowserSiteInput) => assetReq<{ site: BrowserSite; synced: boolean }>('POST', '/assistant/browser/sites', s),
    updateSite: (id: string, patch: Partial<Pick<BrowserSite, 'label' | 'url' | 'domains' | 'login_domains' | 'note' | 'quick_link' | 'enabled' | 'login_status'>>) => assetReq<{ site: BrowserSite; synced: boolean }>('PATCH', `/assistant/browser/sites/${id}`, patch),
    // "Set up sign-in": the assistant watches the page and marks the site signed in once it shows the owner's account.
    checkSignIn: (id: string) => assetReq<{ site: string; status: 'signed_in' | 'needs_login' | 'unknown'; note: string }>('POST', `/assistant/browser/sites/${id}/signin-check`, {}),
    watchSignIn: (id: string, session: string) => assetReq<{ watching: string }>('POST', `/assistant/browser/sites/${id}/signin-watch${tab(session)}`, {}),
    stopSignInWatch: (id: string) => assetReq<{ ok: boolean }>('POST', `/assistant/browser/sites/${id}/signin-watch`, { stop: true }),
    removeSite: (id: string) => assetReq<{ ok: boolean; synced: boolean }>('DELETE', `/assistant/browser/sites/${id}`),
    browserInput: (ev: BrowserInput, session: string) => assetReq<{ url: string; title: string }>('POST', `/assistant/browser/input${tab(session)}`, ev),
    // The live view as a stream (server-sent events), read with the step-up token (EventSource cannot send it). Resolves when the
    // stream ends (the server closes it after 10 minutes), rejects when it cannot be opened; the caller reconnects.
    browserStream: async (session: string, signal: AbortSignal, onEvent: (e: BrowserStreamEvent) => void, onActivity?: () => void): Promise<void> => {
      if (!hasAssetToken()) { clearAssetToken(); throw new Error('ASSET_SESSION_EXPIRED') }
      const res = await fetch(`/api/assistant/browser/stream${tab(session)}`, { headers: { Authorization: `Bearer ${_assetToken}`, Accept: 'text/event-stream' }, signal })
      if (res.status === 401) { clearAssetToken(); throw new Error('ASSET_SESSION_EXPIRED') }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        onActivity?.()
        buf += dec.decode(value, { stream: true })
        let i: number
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i)
          buf = buf.slice(i + 2)
          let event = ''
          let data = ''
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7)
            else if (line.startsWith('data: ')) data += line.slice(6)
          }
          if (event === 'frame' || event === 'state') { try { onEvent({ event, data: JSON.parse(data) } as BrowserStreamEvent) } catch { /* a broken block is skipped */ } }
        }
      }
    },
    // The live page as an image: fetched with the step-up token (an <img src> cannot send it), shown from an object URL.
    browserShot: async (session: string): Promise<string> => {
      if (!hasAssetToken()) { clearAssetToken(); throw new Error('ASSET_SESSION_EXPIRED') }
      const res = await fetch(`/api/assistant/browser/screenshot${tab(session)}`, { headers: { Authorization: `Bearer ${_assetToken}` } })
      if (res.status === 401) { clearAssetToken(); throw new Error('ASSET_SESSION_EXPIRED') }
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`)
      return URL.createObjectURL(await res.blob())
    },
  },
  notes: {
    list: (q?: string) => noteReq<NoteSummary[]>('GET', q?.trim() ? `/notes?q=${encodeURIComponent(q.trim())}` : '/notes'),
    get: (key: string) => noteReq<Note>('GET', `/notes/${key}`),
    create: (title: string, body: string, hidden = false, stepUpToken?: string | null) =>
      noteReq<{ key: string; title: string; hidden: boolean; updated_at: string }>('POST', '/notes', hidden ? { title, body, hidden } : { title, body }, stepUpToken),
    // The step-up token as it is now, to pass to create / save: they go out with it even if a lock clears it first.
    auth: (): string | null => (hasAssetToken() ? _assetToken : null),
    save: (key: string, note: { title: string; body: string; base_updated_at?: string | null; hidden?: boolean }, stepUpToken?: string | null) =>
      noteReq<{ key: string; title: string; hidden: boolean; updated_at: string }>('PUT', `/notes/${key}`, note, stepUpToken),
    remove: (key: string) => noteReq<void>('DELETE', `/notes/${key}`),
  },
  health: {
    getSummary: () => assetReq<HealthSummary | null>('GET', '/health-data/summary'),
    getReports: () => assetReq<HealthReport[]>('GET', '/health-data/reports'),
  },
}
