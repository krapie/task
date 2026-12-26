export type Slot = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'weekend'
export type WorkWeek = 'mon-fri' | 'tue-sat' | 'sun-thu'

export interface Template {
  id: string
  slot: Slot
  text: string
  position: number
  group_id: string | null
  created_at: number
}

export interface TemplateWithState extends Template {
  completed: boolean
  skipped: boolean
}

export interface Addition {
  id: string
  slot_date: string
  text: string
  completed: boolean
  created_at: number
}

export interface Settings {
  rotateHour: number
  rotateMinute: number
  keepBonus: boolean
  workWeek: WorkWeek
  taskNotifyEnabled?: boolean
  taskNotifyHour?: number
  taskNotifyMinute?: number
  taskNotifyTz?: string
}

export interface ExportData {
  version: number
  exported_at: string
  templates: Record<Slot, Template[]>
  settings: Settings
}

export interface DailyData {
  slotDate: string
  slot: Slot
  templates: TemplateWithState[]
  completionIds: string[]
  additions: Addition[]
  eventCompletions: string[]
  skipIds?: string[]
  dayOff?: { reason: string } | null
}

// GET /api/routines/history (server/streaks.js): one entry per calendar day, Monday first.
export interface RoutineHistoryDay {
  date: string
  slotDate: string | null
  done: number
  total: number
  off: boolean
  future: boolean
}

export interface RoutineHistory {
  today: string
  start: string
  weeks: number
  days: RoutineHistoryDay[]
  done: number
  currentStreak: number
  bestStreak: number
  /** The best run without today's own day, so the client can recount today after a tick */
  bestBeforeToday: number
}

export type Recurrence = 'weekly' | 'monthly' | 'yearly'

export interface CalendarEvent {
  id: string
  title: string
  start_date: string
  end_date: string
  time: string | null
  recurrence: Recurrence | null
  details?: string // Markdown; absent in events cached before the field existed
  created_at: number
}

export interface EventInput {
  title: string
  start_date: string
  end_date: string
  time?: string
  recurrence?: Recurrence
  details?: string
}

export interface DailyEvent {
  id: string
  title: string
  time: string | null
  completed: boolean
}

export interface MailAccount {
  id: string
  label: string
  email: string
  host: string
  port: number
  tls: boolean
  username: string
  last_synced: string | null
}

// State of the mail-bridge background sync (one runs at a time).
export interface MailSyncStatus {
  running: boolean
  started?: boolean
  finished_at: string | null
  synced: number | null
  error: string | null
}

// general = Inbox (the only one that pushes), others = ads/promotions, or a user folder id (MailFolder.id).
export type MailCategory = string

// Unread messages per category: general, others and one key per folder id.
export type MailUnreadCounts = { general: number; others: number } & Record<string, number>

export interface MailFolder {
  id: string
  name: string
  position: number
}

// Moves mail into a category; list and subject rules win over sender rules (mail-bridge categories.js).
export type MailRuleKind = 'list' | 'subject' | 'sender'
export interface MailRule {
  id: string
  kind: MailRuleKind
  pattern: string
  category: MailCategory
  created_at: string
}

// One To or Cc recipient of a message; null `to_addresses` = not backfilled yet.
export interface MailRecipient {
  kind: 'to' | 'cc'
  name: string | null
  address: string
}

export interface MailItem {
  id: string
  account_id: string
  message_id: string
  thread_id?: string | null
  subject: string
  from_address: string
  from_name: string | null
  to_addresses?: MailRecipient[] | null
  received_at: string
  read: boolean
  flagged: boolean
  category?: MailCategory
  list_id?: string | null
  snippet: string | null
  body?: string | null
  html_body?: string | null
  translated_body?: string | null
  translated_html?: string | null
  translated_lang?: string | null
}

// A conversation: the latest message's fields plus thread-wide counts.
// `id` is the latest message's id (used for push deep links and as a row key helper).
export interface MailThread {
  id: string
  account_id: string
  thread_id: string
  subject: string
  from_address: string
  from_name: string | null
  received_at: string
  snippet: string | null
  count: number
  unread_count: number
  flagged: boolean
  category?: MailCategory
  // List-ID header of the latest message ('' none, null not backfilled yet)
  list_id?: string | null
  participants: string[]
}

export interface TodoItem {
  id: string
  text: string
  completed: boolean
  due_date: string | null
  created_at: string
}

export interface NewsItem {
  title: string
  link: string
  published: string
  author: string
  preview: string | null
  flagged: boolean
  /** Publisher name (GeekNews, 매일경제 …). Older saved stories may have none. */
  source?: string | null
  source_id?: string
  category?: string
}

/** A market number on the Overview's info line (Yahoo Finance, fetched by the server). `pt` changes read in points. */
export interface Quote { id: string; name: string; kind: 'pct' | 'pt'; last: number; prev: number; date: string }

/** Seoul's weather on the Overview's info line (Open-Meteo). `kind` picks the icon: clear (sun or moon) or cloud. */
export interface Weather {
  place: string
  temp: number
  label: string
  kind: 'clear' | 'cloud'
  day: boolean
  max: number | null
  min: number | null
  /** Today's highest chance of rain, in percent. */
  rain: number | null
  at: string | null
}

/** GET /api/briefing: the Overview's info line. A part that is unavailable is null or empty. */
export interface Briefing { weather: Weather | null; quotes: Quote[] }

export interface NewsCategory { id: string; name: string }
export interface NewsSource { id: string; name: string; categories: string[]; ok: boolean; error: string | null }

export interface GoalItem {
  id: string
  category_id: string
  text: string
  completed: boolean
  crossed_out: boolean
  note: string | null
  position: number
}

export interface GoalCategory {
  id: string
  period_id: string
  name: string
  position: number
  items: GoalItem[]
}

export type GoalPeriodKind = 'half' | 'general' | 'year' | 'retro'

export interface GoalPeriod {
  id: string
  kind: GoalPeriodKind
  // 'half': both set. 'year': year set, half null. 'general' singleton: both null.
  year: number | null
  half: 1 | 2 | null
  categories: GoalCategory[]
}

export interface AssetSummary {
  netWorth: number
  totalAssets: number
  totalDebt: number
  creditScore: number | null
  categoryBreakdown: { category: string; amount: number }[]
  investment: { principal: number; value: number; pnl: number }
  // The newest month that has income, else the month of the newest transaction (YYYY-MM; null when there are none); not always the calendar month.
  thisMonth: { month: string | null; income: number; expense: number; netSavings: number }
  // [YYYY-MM, net worth]: one point per month, its last snapshot (the daily snapshots repeat within a month).
  netWorthHistory: [string, number][]
}

export interface FinanceStatus {
  lastIngest: { source_file: string; ingested_at: string; rows_total: number; rows_new: number; rows_updated: number } | null
  transactionCount: number
  dateRange: [string | null, string | null]
}

export interface FinanceNotifySettings {
  financeNotifyEnabled: string
  financeNotifyDay: string
  financeNotifyHour: string
  financeNotifyMinute: string
}

// Apple Health aggregates (GET /api/health-data/summary, passkey step-up).
// Everything is as of `asOf`, the last day of the latest manual export.
export interface HealthSummary {
  asOf: string | null
  exportedAt: string | null
  importedAt: string | null
  day: {
    steps: number | null
    activeKcal: number | null; activeGoal: number | null
    exerciseMin: number | null; exerciseGoal: number | null
    standHours: number | null; standGoal: number | null
  } | null
  week: { stepsAvg: number | null; sleepAvgH: number | null; restingHr: number | null; hrvMs: number | null } | null
  vo2max: { value: number; at: string } | null
  lastNight: {
    night: string; asleepH: number | null; deepH: number | null; coreH: number | null
    remH: number | null; awakeH: number | null; bedtime: string | null; wakeTime: string | null
  } | null
  // The last 14 nights up to asOf, oldest first; a night without a record is absent. Optional: older ingests lack it.
  sleepNights?: { night: string; asleepH: number | null; deepH: number | null; coreH: number | null; remH: number | null; awakeH: number | null }[]
  runs: { at: string; km: number | null; durationMin: number | null; paceMinKm: number | null; avgHr: number | null }[]
}

// Health-checkup results (GET /api/health-data/reports, passkey step-up), newest report first.
// Results only: no name, address or ids ever reach this app.
export interface HealthReportMetric {
  section: string; key: string; label: string
  labelKo?: string | null // the test's name as the Korean report writes it
  value: number | null; text: string | null; unit: string | null
  refLow: number | null; refHigh: number | null; refText: string | null
  flag: 'H' | 'L' | null
}
export interface HealthReport {
  examDate: string
  institution: string | null
  judgement: string | null
  findings: { level: 'follow_up' | 'advice'; title: string; titleKo: string | null; detail: string | null }[]
  metrics: HealthReportMetric[]
}

// A browser subscribed to Web Push (one row per device).
export interface PushDevice {
  endpoint: string
  username: string | null
  user_agent: string | null
  created_at: string
}

// ── Assistant (one tab; each conversation has one of two agents: "assistant" does things, "personal" reads private data) ──
export type AssistantProfile = 'assistant' | 'personal'
// The agent of a new chat: "auto" lets the operator route by the question.
export type AssistantChoice = 'auto' | AssistantProfile
// kind "login": the assistant waits for the owner to sign in by hand; "action": a step that spends or submits.
// `session` / `conversation_id`: the browser tab and the chat that wait (each chat has a tab of its own).
export interface AssistantApproval { id: string; kind?: 'action' | 'login' | 'site'; summary: string; url: string | null; site?: { id: string; label: string } | null; created_at: string; session?: string; conversation_id?: string | null }
// One open tab of the assistant's browser: a chat (conv), a reservation run (job), a coding agent on the host (agent) or `main`.
export interface BrowserSession { id: string; kind: 'main' | 'check' | 'conv' | 'job' | 'agent'; label?: string; conversation_id?: string; url: string; title: string; busy: boolean; idle_seconds: number; locked: boolean }
export type SiteLoginStatus = 'unknown' | 'signed_in' | 'needs_login'
export interface BrowserSite { id: string; label: string; url: string; domains: string[]; login_domains: string[]; quick_link: boolean; enabled: boolean; note: string; login_status: SiteLoginStatus; login_checked_at: string | null; login_note: string; created_by: string }
// A scheduled reservation the owner approved: the operator runs it at the opening time (Catch Table, nothing paid).
export type ReservationState = 'scheduled' | 'preparing' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'expired' | 'dry_run_done' | 'needs_owner'
export interface ReservationAttempt { at: string; kind: string; note?: string }
export interface ReservationJob { id: string; shop_name: string; shop_url: string; party: number; slots: string[]; open_time: string; date: string; mode: 'live' | 'dry_run' | 'live_force'; fire_at: string; state: ReservationState; result: { detail?: string; date?: string; time?: string; booking_number?: string; conversation_id?: string; holding_until?: string; owner_confirmed_at?: string }; attempts: ReservationAttempt[]; created_at: string; options?: ReservationOptions }
// Naver booking only: the menu item, the largest amount that may be paid, other items of the shop, the days to accept.
export interface ReservationOptions { product?: string; max_amount_krw?: number; fallback_urls?: string[]; from_date?: string; to_date?: string; hold?: boolean; watch_id?: string }
export interface ReservationInput extends ReservationOptions { shop_name: string; shop_url: string; party: number; slots: string[]; open_time: string; date?: string; mode?: 'live' | 'dry_run' }
export interface BrowserSiteInput { label: string; url: string; domains?: string[]; login_domains?: string[]; note?: string; quick_link?: boolean; created_by?: 'assistant' }
// The live view: a JPEG (base64) whenever the page changes, and the page's address and title when they change.
export type BrowserStreamEvent = { event: 'frame'; data: { mime: string; data: string; w: number; h: number } } | { event: 'state'; data: { url: string; title: string } }
// `open: false`: the tab of this session is not open (never used, or closed after being idle; `last_url` is where it was).
export interface BrowserState { url: string; title: string; tabs: number; gate_open_seconds: number; open?: boolean; last_url?: string; locked_seconds?: number }
export type BrowserInput =
  | { type: 'click'; fx: number; fy: number } // fractions (0..1) of the screenshot, so the window may be any size
  | { type: 'mouse'; action: 'move' | 'down' | 'up'; fx: number; fy: number; button?: 'left' | 'middle'; clicks?: number }
  | { type: 'wheel'; dx: number; dy: number; fx?: number; fy?: number }
  | { type: 'text'; text: string } // typed characters and text committed by an IME (Korean)
  | { type: 'paste'; text: string }
  | { type: 'key'; key: string } // "Enter", "Tab", "ArrowLeft", "Control+a", "Shift+Tab"
  | { type: 'scroll'; dy: number }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload' }
  | { type: 'open'; url: string }
export type AssistantFolder = 'summaries' | 'markets' | 'money' | 'health' | 'tasks' | 'mail' | 'life' | 'other'
export interface AssistantSummary { id: string; profile: AssistantProfile; title: string; folder: AssistantFolder | null; created_at: string; updated_at: string; turns: number; streaming: boolean }

export type AssistantPart =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; result?: { error: boolean; output: string } }

export interface AssistantTurn {
  id: string
  question: string
  parts: AssistantPart[]
  state: 'streaming' | 'done' | 'error'
  notice?: string | null
  error?: string | null
  status?: string
  done?: { ok: boolean; duration_ms: number; reason?: string } | null
}

export interface AssistantConversation { id: string; profile?: AssistantProfile; title: string; created_at: string; updated_at: string; turns: AssistantTurn[]; browser_session?: string }

export type AssistantEvent =
  | { type: 'conversation'; id: string; turn_id: string }
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; error: boolean; output: string }
  | { type: 'status'; message: string }
  | { type: 'reset'; notice?: string }
  | { type: 'done'; ok: boolean; duration_ms: number; reason?: string }
  | { type: 'error'; message: string }

// ── Notes (searched and read by the assistant) ──
export interface NoteSummary { key: string; title: string; hidden: boolean; created_at: string; updated_at: string; chars: number; snippet: string }
export interface Note { key: string; title: string; body: string; hidden: boolean; created_at: string; updated_at: string }

// ── Trader (summary from ops, passkey step-up; docs/apps/trader.md "Task app") ──
export interface TraderEtf {
  code: string; name: string
  // target, gain_pct and share are fractions (0.65 is 65 %)
  target: number
  qty: number; avg: number; price: number; value: number; gain: number; gain_pct: number; share: number
  series: [string, number][]
}
export interface TraderBuy {
  period: string; date: string; state: string; tier: string | null
  // ret and bench are fractions
  bought: number; value_now: number; ret: number; bench: number
}
// One finished day-trade day: entries opened and the estimated result after costs, in KRW.
export interface TraderDay { date: string; entries: number; net: number }
export interface TraderSummary {
  env: 'paper' | 'real'
  generated_at: string
  trader: { holdings_value: number; invested: number; gain: number; gain_pct: number; daytrade_net: number; cash: number; total_value: number; as_of: string | null; source: 'broker' | 'fills'; history?: [string, number][] }
  portfolio: { value: number; cost: number; gain: number; gain_pct: number; as_of: string | null; history: [string, number, number][] }
  // absent while ops is an older build than this app (deploy order: ops first)
  daytrade?: { days: TraderDay[] }
  etfs: TraderEtf[]
  buys: { rows: TraderBuy[]; n: number; bought: number; value_now: number; ret: number; enough: boolean; min_buys: number }
  checks: { id: string; status: 'ok' | 'info' | 'warn' | 'bad' }[]
  verdict: { level: 'clear' | 'attention' | 'bad'; bad: number; warn: number }
}

// A reservation watch the owner approved: the operator looks at a full Catch Table shop's free slots about every 5 minutes and, when one inside
// the window is free, holds the booking form for the owner, whose tap books it.
export type WatchState = 'active' | 'done' | 'expired' | 'cancelled' | 'stopped'
export interface ReservationWatch { id: string; shop_name: string; shop_url: string; party: number; dates: string[]; from_time: string; to_time: string; mode: 'live' | 'dry_run'; state: WatchState; expires_on: string; last_checked_at: string | null; last_note: string; hits: number; created_at: string }
export interface WatchInput { shop_name: string; shop_url: string; party: number; dates: string[]; from_time: string; to_time: string; mode?: 'live' | 'dry_run' }
