// MSW handlers for the staging build: task-api (/api/*) and auth's token endpoint, from db.ts.
// Anything under /api without a handler returns 501 "not mocked" so a gap is visible in the UI.
// Not mocked yet: the finance import details (a passkey step-up tab). The assistant's chats are kept in memory (convs below) and its answers are scripted (see assistantChat).
import { delay, http, HttpResponse, type HttpHandler } from 'msw'
import type { ReservationJob, ReservationWatch, WatchInput, AssistantTurn, DailyData, GoalCategory, GoalItem, MailThread, Slot, TemplateWithState } from '../types'
import * as db from './db'
import { routineHistory } from '../../server/streaks.js'
import { heldNow } from '../components/AssistantTools'
import { UI_MOCKS } from './uiPages'

// Read once at load: the app rewrites the URL to its #/ route after the first render, which drops the query.
const initialQuery = new URLSearchParams(location.search)
const q = () => initialQuery
const empty = () => q().get('scenario') === 'empty'
// ?scenario=inboxzero: everything else as usual, but no unread mail (the Overview shows News in the Inbox slot)
const inboxZero = () => q().get('scenario') === 'inboxzero'
const latency = () => Number(q().get('latency')) || 120

const ok = async <T>(body: T, status = 200) => {
  await delay(latency())
  return HttpResponse.json(body as never, { status })
}
const none = async () => {
  await delay(latency())
  return new HttpResponse(null, { status: 204 })
}
const list = <T>(xs: T[]): T[] => (empty() ? [] : xs)
// The step-up token is told apart from the plain one so the notes handlers can hide what the passkey hides.
const STEP_UP_TOKEN = 'mock-stepup-token'
const unlocked = (request: Request) => request.headers.get('Authorization') === `Bearer ${STEP_UP_TOKEN}`
const uid = () => Math.random().toString(36).slice(2, 10)

// ── Assistant: a scripted chat (SSE) ──
// "Assistant" profile: a question with table / book / Coupang opens the browser and waits for an approval;
// anything else adds a calendar event. "Personal": a short read-only answer.
// Each chat has a browser tab of its own (`conv:<id>`), so several chats can wait at once.
interface MockApproval { id: string; kind?: 'action' | 'login' | 'site'; summary: string; url: string | null; site?: { id: string; label: string } | null; created_at: string; session: string; conversation_id: string }
let approvals: MockApproval[] = []
const decisions = new Map<string, 'approve' | 'deny'>()
function ask(convId: string, a: Omit<MockApproval, 'id' | 'created_at' | 'session' | 'conversation_id'>): MockApproval {
  const made = { ...a, id: `a-${uid()}`, created_at: new Date().toISOString(), session: `conv:${convId}`, conversation_id: convId }
  approvals = [...approvals.filter((x) => x.conversation_id !== convId), made]
  return made
}
async function decisionOf(a: MockApproval, autoApproveAfter = Infinity): Promise<string> {
  for (let i = 0; i < 600 && !decisions.has(a.id); i++) { await new Promise((r) => setTimeout(r, 200)); if (i === autoApproveAfter) decisions.set(a.id, 'approve') }
  approvals = approvals.filter((x) => x.id !== a.id)
  const d = decisions.get(a.id)
  return d === 'approve' ? 'approved' : d === 'deny' ? 'denied' : 'timed out'
}

// The sites of the browser (a fresh install's list). The scripted chat records a sign-in on them like the real assistant does.
const mockSite = (label: string, url: string, domains: string[], quick_link = true, login_status: 'unknown' | 'signed_in' | 'needs_login' = 'unknown') => ({ id: `s-${uid()}`, label, url, domains, login_domains: [] as string[], quick_link, enabled: true, note: '', login_status, login_checked_at: login_status === 'signed_in' ? new Date().toISOString() : null as string | null, login_note: '', created_by: 'seed' })
let sites = [
  mockSite('Coupang', 'https://www.coupang.com/', ['coupang.com']),
  mockSite('Catch Table', 'https://www.catchtable.co.kr/', ['catchtable.co.kr', 'catchtable.net'], true, 'needs_login'),
  mockSite('Naver', 'https://www.naver.com/', ['naver.com']),
  mockSite('Kakao', 'https://www.kakao.com/', ['kakao.com'], false),
]
const browserUrl = 'https://www.catchtable.co.kr/'
// The open tabs of the mock browser. `main` is always there; one tab of a coding agent shows what the switcher lists.
const tabs = new Map<string, string>([['main', browserUrl], ['agent:3f9a1c2b', 'https://github.com/stablyai/orca']])
const closedTabs = new Map<string, string>() // the address a closed tab had
const sessionParam = (request: Request) => new URL(request.url).searchParams.get('session') ?? 'main'

// The mock page the assistant's browser "shows" (a screenshot, or a frame of the live view).
const mockPageSvg = (url: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"><rect width="1280" height="800" fill="#f4f4f4"/><rect x="0" y="0" width="1280" height="72" fill="#111"/><text x="32" y="46" font-family="sans-serif" font-size="28" fill="#fff">Mock browser page</text><text x="64" y="160" font-family="sans-serif" font-size="32" fill="#111">${url}</text><rect x="64" y="220" width="420" height="64" rx="6" fill="#fff" stroke="#111"/><text x="88" y="262" font-family="sans-serif" font-size="24" fill="#111">Reserve a table for 2</text></svg>`

// Stored chats of the one Assistant list: each has one of the two agents ("assistant" acts, "personal" reads private data).
interface MockConv { id: string; profile: 'assistant' | 'personal'; title: string; folder: string | null; created_at: string; updated_at: string; turns: AssistantTurn[] }
const mockTurn = (id: string, question: string, text: string): AssistantTurn => ({ id, question, parts: [{ kind: 'text', text }], state: 'done', done: { ok: true, duration_ms: 4000 } })
// A stored turn with plain tool calls (they fold into one block), a proposal card (stays visible) and more tool calls after it.
const toolTurn = (): AssistantTurn => {
  const t = (id: string, name: string, input: unknown, output: string, error = false) => ({ kind: 'tool' as const, id, name, input, result: { error, output } })
  return {
    id: 's2b', question: 'Check my mail and the news, then add Yanolja to my sites.', state: 'done', done: { ok: true, duration_ms: 12000 },
    parts: [
      { kind: 'text', text: 'Looking through your mail and the news first.' },
      t('m1', 'mail_search', { query: 'is:unread', limit: 10 }, JSON.stringify({ threads: 2 })),
      t('m2', 'mail_get', { id: 'th-1' }, JSON.stringify({ subject: 'Dentist: confirm Friday' })),
      t('m3', 'news', { topic: 'tech' }, JSON.stringify({ items: 5 })),
      { kind: 'text', text: 'Two mails need a reply. Yanolja is not in the list, so I propose adding it:' },
      t('p2', 'propose_site', { label: 'Yanolja', url: 'https://www.yanolja.com/', note: 'Hotel booking' }, JSON.stringify({ status: 'proposed', label: 'Yanolja', url: 'https://www.yanolja.com/' })),
      t('m4', 'tasks_overview', {}, JSON.stringify({ todos: 3 })),
      t('m5', 'mail_search', { query: 'from:landlord' }, 'upstream timeout', true),
      { kind: 'text', text: 'Press Add on the card and I can use it.' },
    ],
  }
}
// A click that failed once and then worked: its fold reads as succeeded.
const retryTurn = (): AssistantTurn => {
  const t = (id: string, name: string, input: unknown, output: string, error = false) => ({ kind: 'tool' as const, id, name, input, result: { error, output } })
  return {
    id: 's2c', question: 'Open the booking page of the practice room.', state: 'done', done: { ok: true, duration_ms: 9000 },
    parts: [
      t('r1', 'browser_click_text', { text: 'Room No. 5', nth: 1 }, 'error: only 1 visible match(es) for that text', true),
      t('r2', 'browser_snapshot', {}, JSON.stringify({ title: 'Booking (mock)' })),
      t('r3', 'browser_click', { ref: 10 }, JSON.stringify({ title: 'Room No. 5 (mock)' })),
      { kind: 'text', text: 'The booking page of Room No. 5 is open.' },
    ],
  }
}
// Task changes of every kind (add, change, delete, a routine on one day, goals): each card has Undo.
const crudTurn = (): AssistantTurn => {
  const t = (id: string, name: string, input: unknown, output: object) => ({ kind: 'tool' as const, id, name, input, result: { error: false, output: JSON.stringify(output) } })
  return {
    id: 's5', question: 'Move the dentist to 16:00, delete the gym routine on Wednesday, tick today\'s run and drop the piano goal.', state: 'done', done: { ok: true, duration_ms: 8000 },
    parts: [
      t('x0', 'routines_list', { date: '2026-12-24' }, { slots: {} }),
      t('x1', 'event_update', { id: 'e1', time: '16:00' }, { updated: 'event', change_id: 'ch-1', id: 'e1', title: 'Dentist', start_date: '2026-12-26', end_date: '2026-12-26', time: '16:00', recurrence: null, before: { time: '15:00' } }),
      t('x2', 'task_item_delete', { kind: 'routine', id: 'r1' }, { deleted: 'routine', change_id: 'ch-2', id: 'r1', text: 'Gym', slot: 'wed', template_completions_removed: 12 }),
      t('x3', 'routine_day', { id: 'r2', date: '2026-12-24', done: true }, { updated: 'routine_day', change_id: 'ch-3', id: 'r2', text: 'Run 5 km', slot: 'thu', date: '2026-12-24', done: true, skipped: false, before: { done: false, skipped: false } }),
      t('x4', 'goal_update', { id: 'g1', crossed_out: true }, { updated: 'goal_item', change_id: 'ch-4', id: 'g1', text: 'Learn piano', completed: false, crossed_out: true, note: null, before: { crossed_out: false } }),
      t('x5', 'todo_update', { id: 't1', text: 'Call the bank about the card', due_date: '2026-12-30' }, { updated: 'todo', change_id: 'ch-5', id: 't1', text: 'Call the bank about the card', completed: false, due_date: '2026-12-30', before: { text: 'Call bank', due_date: null } }),
      t('x6', 'routine_add', { slot: 'weekend', text: 'Long run' }, { created: 'routine', change_id: 'ch-6', id: 'r3', text: 'Long run', slot: 'weekend' }),
      t('x7', 'task_item_delete', { kind: 'event', id: 'e2' }, { deleted: 'event', change_id: 'ch-7', id: 'e2', title: 'Team dinner', start_date: '2026-12-27', end_date: '2026-12-27', time: '19:00', recurrence: null }),
      { kind: 'text', text: 'Done: the dentist is at **16:00** (was 15:00), the Wednesday **Gym** routine is deleted with its 12 done days, today\'s **Run 5 km** is ticked, and **Learn piano** is dropped. Each card has Undo.' },
    ],
  }
}
// show_chart calls of every type (mock numbers): a trend with a gap, two series per day, categories, parts of a whole,
// four series, and a refused call that stays a plain tool call.
const days = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.now() - (n - 1 - i) * 86_400_000 + 9 * 3600_000).toISOString().slice(0, 10))
const chartCall = (id: string, input: object, error?: string) => ({ kind: 'tool' as const, id, name: 'show_chart', input, result: { error: !!error, output: error ?? JSON.stringify({ status: 'shown' }) } })
const spendingChart = () => ({ type: 'bar', title: '카테고리별 지출 (11월)', unit: 'KRW', x: ['식비', '교통', '쇼핑', '구독·통신', '의료·건강', '문화·여가'], series: [{ name: '11월', values: [612400, 184000, 455900, 98700, 64000, 132500] }], note: '2026-11-01 ~ 11-29 · finance database (mock)' })
const sleepChart = () => ({ type: 'line', title: 'Sleep, last 14 nights', unit: 'h', x: days(14), series: [{ name: 'Asleep', values: [6.8, 7.2, 6.1, 7.5, 8.0, 7.1, 6.4, null, 6.9, 7.3, 7.7, 6.2, 7.0, 7.4] }], note: 'Apple Health (mock); one night has no record' })
const chartTurn = (): AssistantTurn => ({
  id: 's4', question: 'Show my sleep, exercise and spending as charts.', state: 'done', done: { ok: true, duration_ms: 14000 },
  parts: [
    { kind: 'tool', id: 'c0', name: 'health_summary', input: { from: days(14)[0], to: days(14)[13] }, result: { error: false, output: '{}' } },
    { kind: 'text', text: 'You slept about 7 hours a night; the shortest night was 6.1 hours.' },
    chartCall('c1', sleepChart()),
    { kind: 'text', text: 'Exercise reached the goal on 4 of the last 7 days.' },
    chartCall('c2', { type: 'column', title: 'Exercise against the goal', unit: 'min', x: days(7), series: [{ name: 'Done', values: [42, 18, 55, 0, 31, 64, 22] }, { name: 'Goal', values: [30, 30, 30, 30, 30, 30, 30] }], note: 'Last 7 days (mock)' }),
    chartCall('c3', spendingChart()),
    chartCall('c4', { type: 'share', title: 'Portfolio by cost', unit: 'KRW', x: ['S&P 500 ETF', 'Nasdaq 100 ETF', 'Dividend ETF', 'Covered-call ETF', 'Cash'], series: [{ name: 'Cost', values: [18400000, 12100000, 6200000, 4300000, 150000] }], note: 'Snapshot 2026-11-20 (mock)' }),
    chartCall('c5', { type: 'line', title: 'Monthly spending by type, a long title that has to wrap on a phone', unit: 'KRW', x: ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'], series: [{ name: 'Food', values: [520000, 610000, 575000, 640000, 590000, 612400] }, { name: 'Shopping', values: [210000, 480000, 190000, 350000, 270000, 455900] }, { name: 'Transport', values: [150000, 162000, 171000, 149000, 190000, 184000] }, { name: 'Culture', values: [90000, 60000, 230000, 110000, 80000, 132500] }] }),
    chartCall('c6', { type: 'column', title: 'Profit and loss by month', unit: 'KRW', x: ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'], series: [{ name: 'P&L', values: [320000, -180000, 0, 540000, -60000] }] }),
    chartCall('c7', { type: 'bar', title: 'Spending, October and November', unit: 'KRW', x: ['식비', '쇼핑', '교통'], series: [{ name: 'October', values: [1590000, 270000, 9000] }, { name: 'November', values: [612400, 455900, 184000] }] }),
    chartCall('c9', { type: 'line', title: 'Long series names', unit: 'KRW', x: ['2026-09', '2026-10', '2026-11'], series: [{ name: 'Subscriptions and phone bills (mock)', values: [18400000, 12100000, 6200000] }, { name: 'Medical, health and insurance (mock)', values: [4300000, 150000, 900000] }] }),
    chartCall('c10', { type: 'column', title: 'Nothing recorded', unit: 'min', x: days(5), series: [{ name: 'Exercise', values: [0, 0, 0, 0, 0] }] }),
    chartCall('c8', { type: 'line', title: 'Refused', x: ['a'], series: [{ name: 'a', values: [1] }] }, 'error: a line chart takes 2 to 120 x entries, got 1'),
  ],
})
// Lists as the agent writes them: sub-items by 2, 3 or 4 spaces, blank lines between numbers, a wrapped line, tasks.
const nestedLists = [
  '### 이번 주 요약 (mock)',
  '',
  '- **수면**: 평균 7시간 10분',
  '  - 가장 짧은 밤은 11-19의 6.1시간으로, 평소보다 한 시간 가까이 적었습니다. 늦게 잠든 것이 원인으로 보입니다.',
  '  - 11-24는 기록이 없습니다.',
  '- **운동**: 4회',
  '    - 러닝 2회',
  '        - 5.2 km, 31분',
  '    - 근력 2회',
  '- 할 일 15개 중 12개 완료',
  '',
  '1. **식비** 612,400 KRW',
  '   - 외식 400,000',
  '   - 장보기 212,400',
  '',
  '2. **쇼핑** 455,900 KRW',
  '',
  '   - 옷 300,000',
  '3. **교통** 184,000 KRW',
  '   지난달보다 적습니다 (an indented line that continues the item).',
  '',
  '- [ ] Book a checkup',
  '  - [x] Find a clinic',
  '',
  'A plain paragraph after the lists.',
].join('\n')
const undone = new Set<string>()
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString()
const convs: MockConv[] = [
  { id: '00000000-0000-4000-8000-000000000001', profile: 'personal', title: 'How much did I spend in October?', folder: 'money', created_at: hoursAgo(30), updated_at: hoursAgo(30), turns: [mockTurn('s1', 'How much did I spend in October?', 'In October you spent about ₩1,240,000 (mock numbers), mostly food and transport.')] },
  { id: '00000000-0000-4000-8000-000000000002', profile: 'assistant', title: 'Any unread mail that needs a reply?', folder: 'mail', created_at: hoursAgo(5), updated_at: hoursAgo(5), turns: [mockTurn('s2', 'Any unread mail that needs a reply?', 'Two unread mails need a reply: the dentist (confirm Friday) and the landlord (lease question).'), toolTurn(), retryTurn()] },
  { id: '00000000-0000-4000-8000-000000000003', profile: 'personal', title: 'Summarize my week', folder: 'summaries', created_at: hoursAgo(70), updated_at: hoursAgo(70), turns: [mockTurn('s3', 'Summarize my week', 'Four workouts, 7h 10m of sleep on average, and 12 of 15 tasks done (mock numbers).'), mockTurn('s3b', 'Break it down.', nestedLists)] },
  { id: '00000000-0000-4000-8000-000000000005', profile: 'assistant', title: 'Tidy up my calendar and routines', folder: null, created_at: hoursAgo(1), updated_at: hoursAgo(1), turns: [crudTurn()] },
  { id: '00000000-0000-4000-8000-000000000004', profile: 'personal', title: 'Show my sleep, exercise and spending as charts', folder: 'health', created_at: hoursAgo(90), updated_at: hoursAgo(90), turns: [chartTurn()] },
]
// Scheduled reservations (the Integrations list and the proposal card's approval).
const hAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString()
const tomorrow = new Date(Date.now() + 86_400_000)
const reservations: ReservationJob[] = [
  // tomorrow's, as the owner approved it
  { id: 'rv-seed-0', shop_name: '고디바 롯데월드몰점', shop_url: 'https://app.catchtable.co.kr/ct/shop/godiva_lotteworldmall', party: 1, slots: ['16:30', '15:30', '14:30', '12:30', '11:30', '10:30'], open_time: '09:00', date: new Date(tomorrow.getTime() + 9 * 3600_000).toISOString().slice(0, 10), mode: 'live', fire_at: new Date(new Date(tomorrow.getTime() + 9 * 3600_000).toISOString().slice(0, 10) + 'T09:00:00+09:00').toISOString(), state: 'scheduled', result: {}, attempts: [], created_at: hAgo(1) },
  // yesterday's run, to show what the history looks like
  { id: 'rv-seed-1', shop_name: '고디바 롯데월드몰점', shop_url: 'https://app.catchtable.co.kr/ct/shop/godiva_lotteworldmall', party: 1, slots: ['16:30', '15:30', '14:30', '12:30', '11:30', '10:30'], open_time: '09:00', date: '2026-11-17', mode: 'live', fire_at: hAgo(30), state: 'succeeded', result: { time: '15:30', booking_number: '1411125955', detail: 'booked', conversation_id: '00000000-0000-4000-8000-000000000002' },
    attempts: [{ at: hAgo(30.5), kind: 'preflight', note: 'sign-in: signed_in' }, { at: hAgo(30.02), kind: 'prepare' }, { at: hAgo(30), kind: 'open', note: 'looked 3 times, 4100 ms' }, { at: hAgo(29.99), kind: 'refused', note: '16:30 is not shown on the page' }, { at: hAgo(29.98), kind: 'gate', note: '15:30 for 1' }], created_at: hAgo(40) },
  // a Naver run that handed the form to the owner
  { id: 'rv-seed-2', shop_name: '노오 룸', shop_url: 'https://m.booking.naver.com/booking/13/bizes/1523139/items/7531097', party: 1, slots: [], open_time: '21:00', date: '2026-12-08', mode: 'live', options: { product: '시그니처 이미지 컨설팅 ( 이론+실습 )', max_amount_krw: 550000 }, fire_at: hAgo(3), state: 'needs_owner', result: { detail: 'the final button was pressed: finish the Npay payment yourself, then check Naver 예약 내역' },
    attempts: [{ at: hAgo(3), kind: 'open', note: 'started 40 ms after the opening' }, { at: hAgo(2.99), kind: 'queue_join' }, { at: hAgo(2.8), kind: 'queue_enter' }, { at: hAgo(2.79), kind: 'picked', note: '2027-01-08 18:00' }, { at: hAgo(2.78), kind: 'form' }, { at: hAgo(2.77), kind: 'gate', note: '2027-01-08 18:00 550000 KRW' }], created_at: hAgo(5) },
]
const kstDay = (d: Date) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10)
// A table the watch found and holds at the booking form until the owner taps Confirm (30 minutes here, so a staging look does not run out).
const heldDay = kstDay(new Date(Date.now() + 3 * 86_400_000))
reservations.unshift({ id: 'rv-held', shop_name: '딘타이펑 롯데월드몰점', shop_url: 'https://app.catchtable.co.kr/ct/shop/dintaipeong_lwm', party: 2, slots: ['19:00'], open_time: '12:00', date: heldDay, mode: 'live', options: { hold: true, watch_id: 'wt-seed-0' }, fire_at: new Date(Date.now() - 60_000).toISOString(), state: 'running',
  result: { holding_until: new Date(Date.now() + 30 * 60_000).toISOString() }, attempts: [{ at: hAgo(0.02), kind: 'prepare', note: 'hold: a free table was seen' }, { at: hAgo(0.015), kind: 'open', note: 'hold started 800 ms after the watch saw it' }, { at: hAgo(0.012), kind: 'hold', note: 'the form for 19:00 waits for the owner' }], created_at: hAgo(0.02) })
const watches: ReservationWatch[] = [
  { id: 'wt-seed-0', shop_name: '딘타이펑 롯데월드몰점', shop_url: 'https://app.catchtable.co.kr/ct/shop/dintaipeong_lwm', party: 2, dates: [heldDay, kstDay(new Date(Date.now() + 4 * 86_400_000))], from_time: '18:00', to_time: '20:30', mode: 'live', state: 'active', expires_on: kstDay(new Date(Date.now() + 4 * 86_400_000)), last_checked_at: hAgo(0.05), last_note: `${heldDay.slice(5)} AVAILABLE free 19:00; ${kstDay(new Date(Date.now() + 4 * 86_400_000)).slice(5)} CLOSED`, hits: 1, created_at: hAgo(26) },
]

// The operator routes a new chat by its first question (keyword rule); unclear goes to personal.
const mockRoute = (q: string): 'assistant' | 'personal' =>
  /mail|inbox|reply|event|todo|remind|book|reserve|order|table|cancellation|coupang|쿠팡|메일|일정|예약|주문|빈자리|로그인|sign in|site|사이트/i.test(q) && !/spend|spent|sleep|health|stock|market|note|지출|건강|자산/i.test(q) ? 'assistant' : 'personal'

function assistantChat({ request }: { request: Request }) {
  return request.json().then((b) => {
    const { question = '', profile: hint, conversation_id } = b as { question?: string; profile?: string; conversation_id?: string }
    let conv = conversation_id ? convs.find((c) => c.id === conversation_id) : undefined
    const profile = conv?.profile ?? (hint === 'assistant' || hint === 'personal' ? hint : mockRoute(question))
    const convId = conv?.id ?? `00000000-0000-4000-8000-${uid().padEnd(12, '0').slice(0, 12)}`
    if (!conv) {
      conv = { id: convId, profile, title: question.slice(0, 80), folder: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), turns: [] }
      convs.unshift(conv)
    }
    const saved: AssistantTurn = { id: `t-${uid()}`, question, parts: [], state: 'streaming' }
    conv.turns.push(saved)
    const enc = new TextEncoder()
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const stream = new ReadableStream({
      async start(c) {
        const send = (o: object) => {
          c.enqueue(enc.encode(`data: ${JSON.stringify(o)}\n\n`))
          const e = o as { type: string; text?: string; id?: string; name?: string; input?: unknown; error?: boolean; output?: string }
          if (e.type === 'text') {
            const last = saved.parts[saved.parts.length - 1]
            if (last?.kind === 'text') last.text += e.text ?? ''
            else saved.parts.push({ kind: 'text', text: e.text ?? '' })
          } else if (e.type === 'tool') saved.parts.push({ kind: 'tool', id: e.id!, name: e.name!, input: e.input })
          else if (e.type === 'tool_result') { const p = saved.parts.find((x) => x.kind === 'tool' && x.id === e.id); if (p && p.kind === 'tool') p.result = { error: !!e.error, output: e.output ?? '' } }
        }
        if (q().get('latency')) await sleep(latency()) // a slow first event: a new chat has no id until it arrives
        send({ type: 'conversation', id: convId, turn_id: saved.id })
        await sleep(300)
        if (/\bpage:(trip|analysis|choice)\b/i.test(question)) {
          // show_ui pages (docs/assistant.md, "Rich answers"): ask "page:trip", "page:analysis" or "page:choice" in staging.
          const key = (question.match(/page:(trip|analysis|choice)/i)?.[1].toLowerCase() ?? 'trip') as keyof typeof UI_MOCKS
          send({ type: 'text', text: key === 'trip' ? 'Here is a three-day plan (mock numbers).' : key === 'analysis' ? 'November at a glance (mock numbers).' : 'Tell me what to try:' })
          const id = `u-${uid()}`
          send({ type: 'tool', id, name: 'show_ui', input: UI_MOCKS[key] })
          await sleep(300)
          send({ type: 'tool_result', id, error: false, output: JSON.stringify({ status: 'shown', title: UI_MOCKS[key].title }) })
          send({ type: 'text', text: key === 'choice' ? 'Press the button when it looks right.' : 'Tell me what to change.' })
        } else if (profile === 'assistant' && /sign in|log ?in|로그인/i.test(question)) {
          const site = sites.find(s => s.label === 'Catch Table')!
          send({ type: 'text', text: 'Catch Table shows a sign-in page. I will ask you to sign in.' })
          send({ type: 'tool', id: 'l1', name: 'browser_request_login', input: { site: site.label, message: 'approve the sign-in on your phone if it asks' } })
          tabs.set(`conv:${convId}`, site.url)
          // the watch "sees the account" after a few seconds unless the owner cancels
          const result = await decisionOf(ask(convId, { kind: 'login', summary: `Sign in to ${site.label} in the Browser panel: approve the sign-in on your phone if it asks. Nothing to press: the assistant watches the page and carries on once it shows your account.`, url: site.url, site: { id: site.id, label: site.label } }), 17)
          send({ type: 'tool_result', id: 'l1', error: false, output: JSON.stringify({ result }) })
          if (result === 'approved') {
            send({ type: 'tool', id: 'l2', name: 'site_login_status', input: { site: site.label, status: 'signed_in', note: 'shows the account menu' } })
            site.login_status = 'signed_in'; site.login_checked_at = new Date().toISOString(); site.login_note = 'shows the account menu'
            send({ type: 'tool_result', id: 'l2', error: false, output: JSON.stringify({ site: site.label, sign_in: 'signed_in' }) })
            send({ type: 'text', text: 'You are signed in to Catch Table; I recorded it.' })
          } else send({ type: 'text', text: 'Okay, I did not continue with Catch Table.' })
        } else if (profile === 'assistant' && /cancellation|빈자리|자리 나|watch the table|table watch/i.test(question)) {
          send({ type: 'text', text: '라 쿠치나 청담점은 지금 모두 마감입니다. 취소 자리를 지켜보는 감시를 제안합니다.' })
          const prop = { status: 'proposed', shop_name: '라 쿠치나 청담점', shop_url: 'https://app.catchtable.co.kr/ct/shop/la_cucina_cheongdam', party: 2, dates: [kstDay(new Date(Date.now() + 6 * 86_400_000)), kstDay(new Date(Date.now() + 7 * 86_400_000))], from_time: '18:00', to_time: '20:30', mode: 'live', note: 'Waiting for the owner to approve the card.' }
          send({ type: 'tool', id: 'w1', name: 'propose_watch', input: prop })
          await sleep(300)
          send({ type: 'tool_result', id: 'w1', error: false, output: JSON.stringify(prop) })
          send({ type: 'text', text: '카드를 승인하면 5분마다 확인하고, 자리가 나면 예약 화면까지 잡아 두고 알려 드립니다. 확정은 직접 누르셔야 하고 결제는 없습니다.' })
        } else if (profile === 'assistant' && /네이버|naver|노오/i.test(question)) {
          const prop = { status: 'proposed', shop_name: '노오 룸', shop_url: 'https://m.booking.naver.com/booking/13/bizes/1523139/items/7531097', party: 1, slots: [], open_time: '21:00', mode: 'live', product: '시그니처 이미지 컨설팅 ( 이론+실습 )', max_amount_krw: 550000, fallback_urls: ['https://m.booking.naver.com/booking/13/bizes/1523139/items/7575706'] }
          send({ type: 'tool', id: 'rn1', name: 'propose_reservation', input: prop })
          await sleep(300)
          send({ type: 'tool_result', id: 'rn1', error: false, output: JSON.stringify(prop) })
          send({ type: 'text', text: '카드를 승인하면 21:00에 시도합니다. 결제 비밀번호는 직접 입력해 주세요.' })
        } else if (profile === 'assistant' && /when it opens|schedule.*reserv|예약 오픈|오픈.*예약|godiva|고디바/i.test(question)) {
          send({ type: 'text', text: '고디바 롯데월드몰점은 매일 오전 9:00에 당일 예약이 열립니다. 늦은 시간부터 시도하는 예약을 제안합니다.' })
          const prop = { status: 'proposed', shop_name: '고디바 롯데월드몰점', shop_url: 'https://app.catchtable.co.kr/ct/shop/godiva_lotteworldmall', party: 1, slots: ['16:30', '15:30', '14:30', '12:30', '11:30', '10:30'], open_time: '09:00', mode: 'live', note: 'Waiting for the owner to approve the card.' }
          send({ type: 'tool', id: 'r1', name: 'propose_reservation', input: { ...prop, slots: ['10:30', '11:30', '12:30', '14:30', '15:30', '16:30'] } })
          await sleep(300)
          send({ type: 'tool_result', id: 'r1', error: false, output: JSON.stringify(prop) })
          send({ type: 'text', text: '카드를 승인하면 내일 오전 9시에 시도합니다. 결제가 필요한 예약은 하지 않습니다.' })
        } else if (profile === 'assistant' && /first visit|hotel|호텔/i.test(question)) {
          // browser_open on a site that is not listed: the call waits for the owner's Allow, then the site is listed and opens.
          const url = 'https://www.yanolja.com/hotel'
          send({ type: 'text', text: 'I will look at hotels on Yanolja.' })
          send({ type: 'tool', id: 'f1', name: 'browser_open', input: { url } })
          const waiting = ask(convId, { kind: 'site', summary: 'Allow the browser to use yanolja.com and its subdomains? It is added to your site list for good (switch it off or remove it in Integrations).', url, site: { id: '', label: 'yanolja.com' } })
          const result = await decisionOf(waiting)
          if (result === 'approved') {
            sites = [...sites, { ...mockSite('yanolja.com', 'https://www.yanolja.com/', ['yanolja.com'], false), note: 'Added on the first visit, with your consent', created_by: 'consent' }]
            tabs.set(`conv:${convId}`, url)
            send({ type: 'tool_result', id: 'f1', error: false, output: JSON.stringify({ url, title: 'Yanolja (mock)' }) })
            send({ type: 'text', text: 'Yanolja is open and now in your site list.' })
          } else {
            send({ type: 'tool_result', id: 'f1', error: true, output: 'the owner said no to yanolja.com: do not open it and do not ask again in this chat' })
            send({ type: 'text', text: 'Okay, I did not open Yanolja.' })
          }
        } else if (profile === 'assistant' && /add .*site|new site|사이트 추가|opentable|yanolja/i.test(question)) {
          send({ type: 'text', text: 'Yanolja is not in the browser\'s list. I propose adding it:' })
          send({ type: 'tool', id: 'p1', name: 'propose_site', input: { label: 'Yanolja', url: 'https://www.yanolja.com/', note: 'Hotel booking' } })
          await sleep(300)
          send({ type: 'tool_result', id: 'p1', error: false, output: JSON.stringify({ status: 'proposed', label: 'Yanolja', url: 'https://www.yanolja.com/' }) })
          send({ type: 'text', text: 'Press Add on the card and I can use it.' })
        } else if (profile === 'assistant' && /table|book|coupang|쿠팡|예약/i.test(question)) {
          send({ type: 'text', text: 'Opening Catch Table to look for a table for two on Friday at 19:00.' })
          send({ type: 'tool', id: 'b1', name: 'browser_open', input: { url: browserUrl } })
          await sleep(400)
          tabs.set(`conv:${convId}`, browserUrl)
          send({ type: 'tool_result', id: 'b1', error: false, output: JSON.stringify({ url: browserUrl, title: 'Catch Table (mock)' }) })
          const waiting = ask(convId, { summary: 'Reserve 2 people at Restaurant X (Gangnam) on Friday 19:00. No deposit. Tap Approve to confirm the reservation.', url: browserUrl })
          send({ type: 'tool', id: 'a1', name: 'request_approval', input: { summary: waiting.summary } })
          const result = await decisionOf(waiting)
          send({ type: 'tool_result', id: 'a1', error: false, output: JSON.stringify({ result }) })
          send({ type: 'text', text: result === 'approved' ? 'Reserved: 2 people, Restaurant X, Friday 19:00.' : 'Okay, I did not book anything.' })
        } else if (profile === 'assistant') {
          const date = new Date(); const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
          const ev = { id: `e-${uid()}`, title: 'Dentist', start_date: iso, end_date: iso, time: '15:00', recurrence: null, created_at: Date.now() }
          send({ type: 'tool', id: 'r1', name: 'tasks_overview', input: {} })
          await sleep(500)
          send({ type: 'tool_result', id: 'r1', error: false, output: JSON.stringify({ events: [] }) })
          send({ type: 'tool', id: 'r2', name: 'mail_search', input: { query: 'is:unread' } })
          await sleep(500)
          send({ type: 'tool_result', id: 'r2', error: false, output: JSON.stringify({ threads: 2 }) })
          send({ type: 'tool', id: 'w1', name: 'event_add', input: { title: ev.title, start_date: iso, time: '15:00' } })
          await sleep(300)
          db.events.push(ev as (typeof db.events)[number])
          send({ type: 'tool_result', id: 'w1', error: false, output: JSON.stringify({ created: 'event', id: ev.id, title: ev.title, start_date: iso, end_date: iso, time: '15:00' }) })
          send({ type: 'text', text: `Added **Dentist** today (${iso}) at 15:00.` })
        } else if (/chart|graph|sleep|차트|그래프|수면/i.test(question)) {
          const input = /sleep|수면/i.test(question) ? sleepChart() : spendingChart()
          send({ type: 'text', text: 'Here it is (mock numbers).' })
          send({ type: 'tool', id: `c-${uid()}`, name: 'show_chart', input })
          const id = (saved.parts[saved.parts.length - 1] as { id: string }).id
          await sleep(300)
          send({ type: 'tool_result', id, error: false, output: JSON.stringify({ status: 'shown' }) })
          send({ type: 'text', text: 'Open Data under the chart for the figures.' })
        } else {
          send({ type: 'text', text: 'This month you spent about ₩1,240,000 (mock numbers). Hand this chat to Assistant if you want me to change something.' })
        }
        send({ type: 'done', ok: true, duration_ms: 1500 })
        saved.state = 'done'; saved.done = { ok: true, duration_ms: 1500 }
        conv!.updated_at = new Date().toISOString()
        conv!.folder = conv!.folder ?? (profile === 'assistant' ? (/mail|메일/i.test(question) ? 'mail' : 'tasks') : 'money')
        c.close()
      },
    })
    return new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  })
}

const slotOf = (date: string): Slot => (['weekend', 'mon', 'tue', 'wed', 'thu', 'fri', 'weekend'] as Slot[])[new Date(`${date}T12:00:00`).getDay()]

function daily(slotDate: string): DailyData {
  const slot = slotOf(slotDate)
  const templates: TemplateWithState[] = (empty() ? [] : db.templates[slot]).map((t) => ({ ...t, completed: db.completions.has(`${t.id}|${slotDate}`), skipped: db.skips.has(`${t.id}|${slotDate}`) }))
  return {
    slotDate, slot, templates,
    completionIds: templates.filter((t) => t.completed).map((t) => t.id),
    additions: list(db.additions.filter((a) => a.slot_date === slotDate)),
    eventCompletions: [...db.eventCompletions].filter((k) => k.endsWith(`|${slotDate}`)).map((k) => k.split('|')[0]),
    skipIds: templates.filter((t) => t.skipped).map((t) => t.id),
    dayOff: db.daysOff.has(slotDate) ? { reason: db.daysOff.get(slotDate) ?? '' } : null,
  }
}

const threads = (): MailThread[] =>
  db.mailItems.map((m) => ({ id: m.id, account_id: m.account_id, thread_id: m.thread_id ?? m.id, subject: m.subject, from_address: m.from_address, from_name: m.from_name, received_at: m.received_at, snippet: m.snippet, count: 1, unread_count: m.read ? 0 : 1, flagged: m.flagged, category: m.category ?? 'general', participants: [m.from_name ?? m.from_address] }))

// A real dry run's answer (2026-12-26, real feeds and quotes, nothing stored), as GET /api/news/digest returns it.
const DIGEST_V2 = {
  "v": 2,
  "quotes": [
    {
      "id": "sp500",
      "name": "S&P 500",
      "kind": "pct",
      "last": 7430.93,
      "prev": 7378.44,
      "date": "2026-12-24"
    },
    {
      "id": "nasdaq",
      "name": "Nasdaq 100",
      "kind": "pct",
      "last": 28003.51,
      "prev": 27865.04,
      "date": "2026-12-24"
    },
    {
      "id": "sox",
      "name": "SOX",
      "kind": "pct",
      "last": 9743.25,
      "prev": 9831.27,
      "date": "2026-12-24"
    },
    {
      "id": "kospi",
      "name": "KOSPI",
      "kind": "pct",
      "last": 5246.43,
      "prev": 5223.44,
      "date": "2026-12-24"
    },
    {
      "id": "usdkrw",
      "name": "USD/KRW",
      "kind": "pct",
      "last": 1336.25,
      "prev": 1336.33,
      "date": "2026-12-24"
    },
    {
      "id": "us10y",
      "name": "US 10Y",
      "kind": "pt",
      "last": 5.03,
      "prev": 5.03,
      "date": "2026-12-24"
    },
    {
      "id": "vix",
      "name": "VIX",
      "kind": "pct",
      "last": 14.82,
      "prev": 15.68,
      "date": "2026-12-24"
    }
  ],
  "sections": [
    {
      "id": "tech",
      "name": "Tech",
      "items": [
        {
          "text": "트럼프 대통령이 반도체 법안에 서명할 예정이다.",
          "impact": "medium",
          "assets": [
            {
              "asset": "semis",
              "name": "Semis",
              "direction": "mixed"
            }
          ],
          "link": "https://www.bloomberg.com/news/audio/2026-12-25/finland-downs-suspected-russian-missile-trump-to-sign-chip-bill",
          "title": "Finland Downs Suspected Russian Missile, Trump to Sign Chip Bill",
          "source": "Bloomberg",
          "publishers": 1
        },
        {
          "text": "네이버클라우드 공공 클라우드가 해킹돼 관리자 정보가 유출됐다.",
          "impact": "medium",
          "assets": [],
          "link": "https://www.chosun.com/economy/tech_it/2026/12/25/GFRDGYRXMM2TSOBXMM3TINZQGQ/",
          "title": "네이버클라우드, 공공기관용 서비스 해킹… 관리자 정보 일부 유출",
          "source": "조선일보",
          "publishers": 1
        },
        {
          "text": "로블록스가 텍사스 아동안전 소송을 7500만달러에 합의했다.",
          "impact": "medium",
          "assets": [],
          "link": "https://techcrunch.com/2026/12/24/roblox-to-pay-75m-to-settle-texas-child-safety-lawsuit/",
          "title": "Roblox to pay $75M to settle Texas child safety lawsuit",
          "source": "TechCrunch",
          "publishers": 1
        },
        {
          "text": "AI 연구자들이 안전 우려로 잇따라 퇴사하며 규제 요구가 커졌다.",
          "impact": "medium",
          "assets": [],
          "link": "https://techcrunch.com/mock-ai-safety",
          "title": "AI researchers quit over safety concerns (mock)",
          "source": "TechCrunch",
          "publishers": 1
        }
      ]
    },
    {
      "id": "market",
      "name": "Market",
      "items": [
        {
          "text": "외국인 매도로 코스피 외국인 비중이 8개월 만에 최저다.",
          "impact": "high",
          "assets": [
            {
              "asset": "kospi",
              "name": "KOSPI",
              "direction": "down"
            }
          ],
          "link": "https://www.mk.co.kr/news/stock/12243136",
          "title": "“새해에는 제발 돌아와라”…코스피 외국인 비중 8개월 만에 최저",
          "source": "매일경제",
          "publishers": 1
        },
        {
          "text": "핀란드가 영공을 침범한 러시아 추정 미사일을 격추했다.",
          "impact": "medium",
          "assets": [],
          "link": "https://www.chosun.com/international/international_general/2026/12/26/H6S5D2JEONER3EDGGMO6RL4XSU/",
          "title": "핀란드, 러 미사일 추정 비행체 격추...“매우 심각하고 이례적인 사건”",
          "source": "조선일보",
          "publishers": 3
        },
        {
          "text": "증권사들이 내년 코스피 전망을 낮춰 잡고 있다.",
          "impact": "medium",
          "assets": [
            {
              "asset": "kospi",
              "name": "KOSPI",
              "direction": "down"
            }
          ],
          "link": "https://www.mk.co.kr/news/stock/12243148",
          "title": "“왕창 물린 채 해 넘어가네요”…증권가는 내년 코스피 전망 슬그머니 낮춰",
          "source": "매일경제",
          "publishers": 1
        },
        {
          "text": "엔비디아가 차세대 AI 칩 출하 일정을 앞당긴다고 밝혔다.",
          "impact": "medium",
          "assets": [
            {
              "asset": "semis",
              "name": "Semis",
              "direction": "up"
            }
          ],
          "link": "https://www.cnbc.com/mock-nvidia",
          "title": "Nvidia pulls forward next AI chip (mock)",
          "source": "CNBC",
          "publishers": 1
        }
      ]
    },
    {
      "id": "korea",
      "name": "Korea",
      "items": [
        {
          "text": "대법원장 탄핵소추안 가결에 반발하는 학생 집회가 확산 중이다.",
          "impact": "high",
          "assets": [],
          "link": "https://www.chosun.com/national/national_general/2026/12/26/5XV4RCAJINDD3GJ2HXGM3UOKDY/",
          "title": "다시 번지는 대학가 학생총회, 연말연시 83곳 예정... 중·고교생도 국회 앞 집회",
          "source": "조선일보",
          "publishers": 2
        },
        {
          "text": "송파 아파트값이 주간 0.73% 내리며 잠실 대단지가 하락했다.",
          "impact": "medium",
          "assets": [],
          "link": "https://www.mk.co.kr/news/realestate/12243129",
          "title": "“32억이 27억 됐다”…잠실 대단지 집값 하락 ‘속수무책’",
          "source": "매일경제",
          "publishers": 1
        },
        {
          "text": "서울 영하 13도 등 올겨울 최강 한파가 전국을 덮쳤다.",
          "impact": "medium",
          "assets": [],
          "link": "https://www.chosun.com/national/welfare-medical/2026/12/26/WH5YQ5UNRBGKHPL67JNC6V73QE/",
          "title": "영하 16도 강추위, 내일까지 전국 덮친다",
          "source": "조선일보",
          "publishers": 2
        },
        {
          "text": "내년 1월부터 대출 규제가 수도권 전역으로 확대된다.",
          "impact": "medium",
          "assets": [],
          "link": "https://www.mk.co.kr/mock-loan",
          "title": "수도권 대출 규제 확대 (mock)",
          "source": "매일경제",
          "publishers": 1
        }
      ]
    }
  ],
  "important": [],
  "brief": []
} as const

export const handlers: HttpHandler[] = [
  // ?scenario=stepup: the first step-up token request answers with a login_url that comes straight back
  // (a full page load, like auth's passkey page), the next one passes. Tests the return-to-screen flow.
  http.get('https://auth.kevinprk.com/api/token', async ({ request }) => {
    const u = new URL(request.url)
    if (u.searchParams.get('step_up') && q().get('scenario') === 'stepup' && sessionStorage.getItem('kp-mock-stepup') !== 'done') {
      sessionStorage.setItem('kp-mock-stepup', 'done')
      const back = new URL(u.searchParams.get('return') ?? location.href)
      back.searchParams.set('stepup', 'back') // a different URL, so the browser really reloads
      return ok({ login_url: back.toString() }, 401)
    }
    return ok({ access_token: u.searchParams.get('step_up') ? STEP_UP_TOKEN : 'mock-token', expires_in: 900, user: { username: 'kevinprk' } })
  }),
  http.post('https://auth.kevinprk.com/api/step-up/lock', none),
  http.get('/api/auth/me', async () => ok({ username: 'kevinprk' })),

  http.get('/api/templates', async () => ok(empty() ? { mon: [], tue: [], wed: [], thu: [], fri: [], weekend: [] } : db.templates)),
  http.post('/api/templates', async ({ request }) => {
    const b = (await request.json()) as { slot: Slot; text: string }
    const t = { id: `t-${uid()}`, slot: b.slot, text: b.text, position: db.templates[b.slot].length, group_id: null, created_at: Date.now() }
    db.templates[b.slot].push(t)
    return ok(t, 201)
  }),
  http.put('/api/templates/reorder', none),
  http.put('/api/templates/:id', async ({ params, request }) => {
    const t = Object.values(db.templates).flat().find((x) => x.id === params.id)
    if (t) t.text = ((await request.json()) as { text: string }).text
    return ok(t)
  }),
  http.delete('/api/templates/:id', async ({ params }) => {
    for (const s of Object.keys(db.templates) as Slot[]) db.templates[s] = db.templates[s].filter((t) => t.id !== params.id)
    return none()
  }),

  http.get('/api/daily/additions/range', async () => ok(list(db.additions))),
  http.post('/api/daily/additions', async ({ request }) => {
    const b = (await request.json()) as { slotDate: string; text: string }
    const a = { id: `a-${uid()}`, slot_date: b.slotDate, text: b.text, completed: false, created_at: Date.now() }
    db.additions.push(a)
    return ok(a, 201)
  }),
  http.put('/api/daily/additions/:id', async ({ params, request }) => {
    const a = db.additions.find((x) => x.id === params.id)
    if (a) a.text = ((await request.json()) as { text: string }).text
    return ok(a)
  }),
  http.delete('/api/daily/additions/:id', async ({ params }) => {
    db.additions.splice(0, db.additions.length, ...db.additions.filter((a) => a.id !== params.id))
    return none()
  }),
  http.post('/api/daily/toggle', async ({ request }) => {
    const b = (await request.json()) as { type: 'template' | 'addition'; id: string; slotDate?: string; completed: boolean }
    if (b.type === 'addition') {
      const a = db.additions.find((x) => x.id === b.id)
      if (a) a.completed = b.completed
      return ok({ ok: true, groupCompleted: [] })
    }
    const key = `${b.id}|${b.slotDate}`
    if (b.completed) db.completions.add(key)
    else db.completions.delete(key)
    return ok({ ok: true, groupCompleted: [] })
  }),
  http.post('/api/daily/skip', async ({ request }) => {
    const b = (await request.json()) as { id: string; slotDate: string; skipped: boolean }
    const key = `${b.id}|${b.slotDate}`
    if (b.skipped) db.skips.add(key)
    else db.skips.delete(key)
    return ok({ ok: true })
  }),
  http.post('/api/daily/dayoff', async ({ request }) => {
    const b = (await request.json()) as { slotDates: string[]; off: boolean; reason?: string }
    for (const d of b.slotDates) {
      if (b.off) db.daysOff.set(d, b.reason ?? '')
      else db.daysOff.delete(d)
    }
    return ok({ ok: true, count: b.slotDates.length })
  }),
  http.get('/api/daily/:date', async ({ params }) => ok(daily(String(params.date)))),
  http.get('/api/routines/history', async ({ request }) => {
    const params = new URL(request.url).searchParams
    const today = params.get('today') ?? db.day()
    return ok(routineHistory({
      templates: empty() ? [] : Object.values(db.templates).flat(),
      completions: db.completions, skips: db.skips, daysOff: new Set(db.daysOff.keys()),
      workWeek: db.settings.workWeek, today, date: params.get('date') ?? undefined, weeks: 53,
    }))
  }),

  http.get('/api/events', async () => ok(list(db.events))),
  http.post('/api/events', async ({ request }) => {
    const e = { id: `e-${uid()}`, time: null, recurrence: null, details: '', created_at: Date.now(), ...((await request.json()) as object) } as (typeof db.events)[number]
    db.events.push(e)
    return ok(e, 201)
  }),
  http.post('/api/events/:id/toggle', async ({ params, request }) => {
    const b = (await request.json()) as { slot_date: string; completed: boolean }
    const key = `${params.id}|${b.slot_date}`
    if (b.completed) db.eventCompletions.add(key)
    else db.eventCompletions.delete(key)
    return none()
  }),
  http.put('/api/events/:id', async ({ params, request }) => {
    const e = db.events.find((x) => x.id === params.id)
    if (e) Object.assign(e, await request.json())
    return ok(e)
  }),
  http.delete('/api/events/:id', async ({ params }) => {
    db.events.splice(0, db.events.length, ...db.events.filter((e) => e.id !== params.id))
    return none()
  }),

  http.get('/api/settings', async () => ok(db.settings)),
  http.put('/api/settings', async ({ request }) => {
    Object.assign(db.settings, await request.json())
    return ok(db.settings)
  }),

  http.get('/api/todos', async () => ok(list(db.todos))),
  http.post('/api/todos', async ({ request }) => {
    const b = (await request.json()) as { text: string; due_date?: string }
    const t = { id: `td-${uid()}`, text: b.text, completed: false, due_date: b.due_date ?? null, created_at: new Date().toISOString() }
    db.todos.unshift(t)
    return ok(t, 201)
  }),
  http.patch('/api/todos/:id', async ({ params, request }) => {
    const t = db.todos.find((x) => x.id === params.id)
    if (t) Object.assign(t, await request.json())
    return ok(t)
  }),
  http.delete('/api/todos/:id', async ({ params }) => {
    db.todos.splice(0, db.todos.length, ...db.todos.filter((t) => t.id !== params.id))
    return none()
  }),

  http.get('/api/goals', async () => ok(list(db.goals))),
  http.post('/api/goals/periods/general', async () => ok(db.goals[1])),
  http.post('/api/goals/periods', async ({ request }) => {
    const b = (await request.json()) as { year: number; half: 1 | 2 | null; kind?: 'retro' }
    const existing = b.kind === 'retro' ? db.goals.find((x) => x.kind === 'retro' && x.year === b.year) : undefined
    if (existing) return ok(existing)
    const p = { id: `gp-${uid()}`, kind: b.kind ?? (b.half ? 'half' : 'year'), year: b.year, half: b.half ?? null, categories: [] } as (typeof db.goals)[number]
    if (p.kind === 'retro') p.categories = ['Keep', 'Problem', 'Try', 'Action Items'].map((name, i) => ({ id: `gc-${uid()}`, period_id: p.id, name, position: i + 1, items: [] }))
    db.goals.push(p)
    return ok(p, 201)
  }),
  http.delete('/api/goals/periods/:id', async ({ params }) => {
    db.goals.splice(0, db.goals.length, ...db.goals.filter((p) => p.id !== params.id))
    return none()
  }),
  http.post('/api/goals/categories', async ({ request }) => {
    const b = (await request.json()) as { period_id: string; name: string }
    const c: GoalCategory = { id: `gc-${uid()}`, period_id: b.period_id, name: b.name, position: 99, items: [] }
    db.goals.find((p) => p.id === b.period_id)?.categories.push(c)
    return ok(c, 201)
  }),
  http.put('/api/goals/categories/:id', async ({ params, request }) => {
    const c = db.goals.flatMap((p) => p.categories).find((x) => x.id === params.id)
    if (c) c.name = ((await request.json()) as { name: string }).name
    return ok(c)
  }),
  http.delete('/api/goals/categories/:id', async ({ params }) => {
    for (const p of db.goals) p.categories = p.categories.filter((c) => c.id !== params.id)
    return none()
  }),
  http.post('/api/goals/items', async ({ request }) => {
    const b = (await request.json()) as { category_id: string; text: string }
    const it: GoalItem = { id: `gi-${uid()}`, category_id: b.category_id, text: b.text, completed: false, crossed_out: false, note: null, position: 99 }
    db.goals.flatMap((p) => p.categories).find((c) => c.id === b.category_id)?.items.push(it)
    return ok(it, 201)
  }),
  http.put('/api/goals/items/reorder', async ({ request }) => {
    const b = (await request.json()) as { category_id: string; ids: string[] }
    const c = db.goals.flatMap((p) => p.categories).find((x) => x.id === b.category_id)
    c?.items.sort((a, z) => b.ids.indexOf(a.id) - b.ids.indexOf(z.id))
    return ok({ ok: true })
  }),
  http.put('/api/goals/items/:id', async ({ params, request }) => {
    const it = db.goals.flatMap((p) => p.categories).flatMap((c) => c.items).find((x) => x.id === params.id)
    if (it) Object.assign(it, await request.json())
    return ok(it)
  }),
  http.delete('/api/goals/items/:id', async ({ params }) => {
    for (const c of db.goals.flatMap((p) => p.categories)) c.items = c.items.filter((i) => i.id !== params.id)
    return none()
  }),

  http.get('/api/news/flagged', async () => ok(list(db.news.filter((n) => n.flagged)))),
  // ?scenario=nodigest: no summary yet (the Overview lists the stories); ?scenario=olddigest: one from 20 hours ago.
  // The default is a real dry run's answer (2026-12-26).
  http.get('/api/news/digest', async () => {
    const sc = q().get('scenario')
    if (sc === 'nodigest') return ok(null)
    return ok({ generated_at: new Date(Date.now() - (sc === 'olddigest' ? 20 * 3_600_000 : 2 * 3_600_000)).toISOString(), ...DIGEST_V2 })
  }),
  http.get('/api/news/sources', async () => ok({ categories: db.newsCategories, sources: db.newsSources })),
  http.get('/api/news', async ({ request }) => {
    const q = new URL(request.url).searchParams
    const per = Number(q.get('perSource')) || Infinity
    const lim = Number(q.get('limit')) || Infinity
    const seen = new Map<string, number>()
    // Like the server: newest first, then the per-source cap, then the limit.
    const out = [...db.news].sort((a, b) => b.published.localeCompare(a.published))
      .filter((n) => (!q.get('source') || n.source_id === q.get('source')) && (!q.get('category') || n.category === q.get('category')))
      .filter((n) => { const c = (seen.get(n.source_id ?? '') ?? 0) + 1; seen.set(n.source_id ?? '', c); return c <= per })
      .slice(0, lim)
    return ok(list(out))
  }),
  http.post('/api/news/flag', async ({ request }) => {
    const b = (await request.json()) as { link: string }
    const n = db.news.find((x) => x.link === b.link)
    if (n) n.flagged = true
    return ok({ flagged: true })
  }),
  http.post('/api/news/unflag', async ({ request }) => {
    const b = (await request.json()) as { link: string }
    const n = db.news.find((x) => x.link === b.link)
    if (n) n.flagged = false
    return ok({ flagged: false })
  }),

  // Undo of one assistant change: the second press answers 409 like task-api.
  http.post('/api/assistant/changes/:id/undo', async ({ params }) => {
    await delay(300)
    if (undone.has(String(params.id))) return HttpResponse.json({ error: 'already undone' }, { status: 409 })
    undone.add(String(params.id))
    return HttpResponse.json({ undone: true })
  }),
  http.get('/api/assistant/conversations', async () =>
    ok({ conversations: [...convs].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map((c) => ({ id: c.id, profile: c.profile, title: c.title, folder: c.folder, created_at: c.created_at, updated_at: c.updated_at, turns: c.turns.length, streaming: c.turns.some((t) => t.state === 'streaming') })) })),
  http.get('/api/assistant/conversations/:id', async ({ params }) => {
    const c = convs.find((x) => x.id === params.id)
    return c ? ok(c) : HttpResponse.json({ error: 'not found' }, { status: 404 })
  }),
  http.patch('/api/assistant/conversations/:id', async ({ request, params }) => {
    const c = convs.find((x) => x.id === params.id)
    if (!c) return HttpResponse.json({ error: 'conversation not found' }, { status: 400 })
    const b = (await request.json()) as { title?: string; folder?: string; profile?: string }
    if (b.title) c.title = b.title
    if (b.folder) c.folder = b.folder
    if (b.profile === 'assistant' || b.profile === 'personal') c.profile = b.profile
    return new HttpResponse(null, { status: 204 })
  }),
  http.delete('/api/assistant/conversations/:id', async ({ params }) => {
    const i = convs.findIndex((x) => x.id === params.id)
    if (i >= 0) convs.splice(i, 1)
    return new HttpResponse(null, { status: 204 })
  }),
  http.post('/api/assistant/chat', assistantChat),
  http.post('/api/assistant/chat/stop', async () => ok({ stopped: true })),
  // Voice: every sentence "heard" is the same one. ?scenario=novoice: the mic service is down.
  http.post('/api/assistant/mic/:kind', async ({ params }) => {
    if (q().get('scenario') === 'novoice') return ok({ error: 'Voice is unavailable right now' }, 503)
    if (params.kind === 'session') return ok({ protocol: 1, session: 'mock', auto_send_s: 3, wake_required: false, wake: [] })
    return ok({ actions: params.kind === 'utterance' ? [{ kind: 'type', text: 'Any unread mail that needs a reply? ' }] : [], send_in_s: null, auto_send_s: 3 })
  }),
  http.get('/api/assistant/reservations', async () => ok({ reservations })),
  http.post('/api/assistant/reservations', async ({ request }) => {
    const b = (await request.json()) as { shop_name: string; shop_url: string; party: number; slots: string[]; open_time: string; date?: string; mode?: 'live' | 'dry_run'; max_amount_krw?: number; product?: string }
    if (reservations.some((r) => ['scheduled', 'preparing', 'running'].includes(r.state) && r.shop_url === b.shop_url)) return HttpResponse.json({ error: 'that shop is already scheduled for that day' }, { status: 409 })
    const date = b.date ?? kstDay(new Date(Date.now() + 86_400_000))
    const j: ReservationJob = { id: `rv-${uid()}`, shop_name: b.shop_name, shop_url: b.shop_url, party: b.party, slots: [...b.slots].sort().reverse(), open_time: b.open_time, date, mode: b.mode ?? 'live', ...(b.max_amount_krw === undefined ? {} : { options: { max_amount_krw: b.max_amount_krw, product: b.product } }), fire_at: new Date(`${date}T${b.open_time}:00+09:00`).toISOString(), state: 'scheduled', result: {}, attempts: [], created_at: new Date().toISOString() }
    reservations.unshift(j)
    return HttpResponse.json({ reservation: j }, { status: 201 })
  }),
  http.delete('/api/assistant/reservations/:id', async ({ params }) => {
    const j = reservations.find((r) => r.id === params.id)
    if (!j || !['scheduled', 'preparing', 'running'].includes(j.state)) return HttpResponse.json({ error: 'not found or already finished' }, { status: 409 })
    j.state = 'cancelled'
    j.result = { detail: 'cancelled by the owner' }
    return ok({ ok: true })
  }),
  http.post('/api/assistant/reservations/:id/confirm', async ({ params }) => {
    const j = reservations.find((r) => r.id === params.id)
    if (!j || !heldNow(j)) return HttpResponse.json({ error: 'nothing is held for you to confirm (it ran out, was confirmed, or was cancelled)' }, { status: 409 })
    j.result = { ...j.result, owner_confirmed_at: new Date().toISOString() }
    setTimeout(() => { j.state = 'succeeded'; j.result = { ...j.result, time: j.slots[0], booking_number: '1411126001', detail: 'booked' } }, 1500)
    return ok({ ok: true })
  }),
  http.get('/api/assistant/reservation-watches', async () => ok({ watches })),
  http.post('/api/assistant/reservation-watches', async ({ request }) => {
    const b = (await request.json()) as WatchInput
    if (watches.some((w) => w.state === 'active' && w.shop_url === b.shop_url)) return HttpResponse.json({ error: 'that shop is already watched' }, { status: 409 })
    const dates = [...b.dates].sort()
    const w: ReservationWatch = { id: `wt-${uid()}`, shop_name: b.shop_name, shop_url: b.shop_url, party: b.party, dates, from_time: b.from_time, to_time: b.to_time, mode: b.mode ?? 'live', state: 'active', expires_on: dates[dates.length - 1], last_checked_at: null, last_note: '', hits: 0, created_at: new Date().toISOString() }
    watches.unshift(w)
    return HttpResponse.json({ watch: w }, { status: 201 })
  }),
  http.delete('/api/assistant/reservation-watches/:id', async ({ params }) => {
    const w = watches.find((x) => x.id === params.id)
    if (!w || w.state !== 'active') return HttpResponse.json({ error: 'no such active watch' }, { status: 404 })
    w.state = 'cancelled'
    return ok({ ok: true })
  }),
  http.get('/api/assistant/approval', async () => ok({ approval: approvals[0] ?? null, approvals })),
  http.post('/api/assistant/approval', async ({ request }) => {
    const b = (await request.json()) as { id: string; decision: 'approve' | 'deny' }
    if (approvals.some((a) => a.id === b.id)) { decisions.set(b.id, b.decision); approvals = approvals.filter((a) => a.id !== b.id) }
    return ok({ ok: true })
  }),
  http.get('/api/assistant/browser/sessions', async () => ok({
    locked_seconds: 0,
    sessions: [...tabs].map(([id, url]) => {
      const kind = id === 'main' ? 'main' : id.split(':')[0]
      const conv = convs.find((c) => `conv:${c.id}` === id)
      return { id, kind, url, title: 'Mock page', busy: false, idle_seconds: 20, locked: false, ...(conv ? { label: conv.title, conversation_id: conv.id } : {}) }
    }),
  })),
  http.post('/api/assistant/browser/close', async ({ request }) => {
    const id = sessionParam(request)
    const url = tabs.get(id)
    if (url) closedTabs.set(id, url)
    tabs.delete(id)
    return ok({ closed: !!url })
  }),
  http.get('/api/assistant/browser/sites', async () => ok({ sites })),
  http.post('/api/assistant/browser/sites', async ({ request }) => {
    const b = (await request.json()) as { label?: string; url?: string; login_domains?: string[]; domains?: string[]; created_by?: string }
    if (!b.label?.trim() || !/^https:\/\//.test(b.url ?? '')) return HttpResponse.json({ error: 'url must be a full https address, like https://www.example.com/' }, { status: 400 })
    const host = new URL(b.url!).hostname.replace(/^www\./, '')
    const s = { ...mockSite(b.label.trim(), b.url!, b.domains ?? [host]), login_domains: b.login_domains ?? [], created_by: b.created_by ?? 'owner' }
    sites = [...sites, s]
    return HttpResponse.json({ site: s, synced: true }, { status: 201 })
  }),
  http.patch('/api/assistant/browser/sites/:id', async ({ request, params }) => {
    const b = (await request.json()) as Partial<(typeof sites)[number]>
    sites = sites.map(s => (s.id === params.id ? { ...s, ...b } : s))
    return ok({ site: sites.find(s => s.id === params.id), synced: false })
  }),
  http.post('/api/assistant/browser/sites/:id/signin-check', async ({ params }) => {
    const s = sites.find(x => x.id === params.id)
    if (!s) return HttpResponse.json({ error: 'no such site' }, { status: 400 })
    await delay(600)
    // the account pages of Catch Table and Naver answer; another site has none
    const known = /catchtable|naver/.test(s.domains.join(' '))
    if (known) sites = sites.map(x => (x.id === s.id ? { ...x, login_status: 'signed_in' as const, login_checked_at: new Date().toISOString(), login_note: 'checked on the account page' } : x))
    return ok({ site: s.label, status: known ? 'signed_in' : 'unknown', note: known ? 'signed in' : `no account page is known for ${s.label}: use Set up sign-in` })
  }),
  http.post('/api/assistant/browser/sites/:id/signin-watch', async ({ request, params }) => {
    const b = (await request.json().catch(() => ({}))) as { stop?: boolean }
    // the watch sees the account a few seconds after the owner signs in (here: after 4 s)
    if (!b.stop) setTimeout(() => { sites = sites.map(s => (s.id === params.id ? { ...s, login_status: 'signed_in' as const, login_checked_at: new Date().toISOString(), login_note: 'seen after you signed in' } : s)) }, 4000)
    return ok({ ok: true })
  }),
  http.delete('/api/assistant/browser/sites/:id', async ({ params }) => {
    sites = sites.filter(s => s.id !== params.id)
    return ok({ ok: true, synced: true })
  }),
  http.get('/api/assistant/browser/state', async ({ request }) => {
    const id = sessionParam(request)
    const url = tabs.get(id)
    return ok(url ? { open: true, url, title: 'Catch Table (mock)', tabs: 1, gate_open_seconds: 0, locked_seconds: 0 } : { open: false, url: 'about:blank', title: '', tabs: 0, gate_open_seconds: 0, locked_seconds: 0, last_url: closedTabs.get(id) })
  }),
  http.get('/api/assistant/browser/screenshot', async ({ request }) => {
    const url = tabs.get(sessionParam(request))
    return url ? new HttpResponse(mockPageSvg(url), { headers: { 'Content-Type': 'image/svg+xml' } }) : HttpResponse.json({ error: 'no tab is open in this session' }, { status: 404 })
  }),
  // The live view: the same page pushed as events, like the worker's screencast (an SVG stands in for the JPEG).
  http.get('/api/assistant/browser/stream', async ({ request }) => {
    const id = sessionParam(request)
    const enc = new TextEncoder()
    let timer: ReturnType<typeof setInterval> | undefined
    const stream = new ReadableStream({
      start(c) {
        const send = (event: string, data: object) => c.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
        const push = () => {
          try {
            const url = tabs.get(id)
            send('state', url ? { url, title: 'Catch Table (mock)' } : { url: '', title: '' })
            if (url) send('frame', { mime: 'image/svg+xml', data: btoa(unescape(encodeURIComponent(mockPageSvg(url)))), w: 1280, h: 800 })
          } catch { clearInterval(timer) }
        }
        push()
        timer = setInterval(push, 1000)
      },
      cancel() { clearInterval(timer) },
    })
    return new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  }),
  http.post('/api/assistant/browser/input', async ({ request }) => {
    const b = (await request.json()) as { type: string; url?: string }
    const id = sessionParam(request)
    if (b.type === 'open' && b.url) tabs.set(id, b.url)
    else if (b.type === 'reload' && !tabs.has(id) && closedTabs.has(id)) tabs.set(id, closedTabs.get(id)!)
    return ok({ url: tabs.get(id) ?? 'about:blank', title: 'Catch Table (mock)' })
  }),
  // The staging translation marks every paragraph so the swap is visible; the real one is Haiku (server/translate.js).
  http.post('/api/translate', async ({ request }) => {
    const { texts } = (await request.json()) as { texts: string[] }
    await new Promise(r => setTimeout(r, 400))
    return ok({ texts: texts.map(t => `[한국어] ${t}`) })
  }),
  http.get('/api/mail/accounts', async () => ok(list(db.mailAccounts))),
  http.get('/api/mail/threads/items', async () => ok(list(db.mailItems))),
  http.get('/api/mail/threads', async ({ request }) => {
    const url = new URL(request.url)
    const category = url.searchParams.get('category')
    const flagged = url.searchParams.get('flagged') === 'true'
    const unread = url.searchParams.get('unread') === 'true'
    const limit = Number(url.searchParams.get('limit')) || undefined
    return ok(list(threads().filter((t) => (!category || t.category === category) && (!flagged || t.flagged) && (!unread || (t.unread_count > 0 && !inboxZero())))).slice(0, limit))
  }),
  http.post('/api/mail/threads/move', async ({ request }) => {
    const { thread_id, category } = (await request.json()) as { thread_id: string; category: 'general' | 'others' }
    db.mailItems.forEach((m) => { if ((m.thread_id ?? m.id) === thread_id) m.category = category })
    return ok({ category })
  }),
  http.get('/api/mail/sender-rules', async () => ok(list(db.mailSenderRules))),
  http.put('/api/mail/sender-rules', async ({ request }) => {
    const { from_address, category } = (await request.json()) as { from_address: string; category: 'general' | 'others' }
    const addr = from_address.toLowerCase()
    db.mailSenderRules.splice(0, db.mailSenderRules.length, { from_address: addr, category, created_at: new Date().toISOString() }, ...db.mailSenderRules.filter((r) => r.from_address !== addr))
    let moved = 0
    db.mailItems.forEach((m) => { if (m.from_address.toLowerCase() === addr && (m.category ?? 'general') !== category) { m.category = category; moved++ } })
    return ok({ from_address: addr, category, moved })
  }),
  http.delete('/api/mail/sender-rules', async ({ request }) => {
    const addr = (new URL(request.url).searchParams.get('from_address') ?? '').toLowerCase()
    db.mailSenderRules.splice(0, db.mailSenderRules.length, ...db.mailSenderRules.filter((r) => r.from_address !== addr))
    return ok({ ok: true })
  }),
  http.get('/api/mail/unread-counts', async () => {
    const unread = (c: string) => (empty() || inboxZero() ? [] : db.mailItems).filter((m) => !m.read && (m.category ?? 'general') === c).length
    return ok({ general: unread('general'), others: unread('others') })
  }),
  http.get('/api/mail/items/:id', async ({ params }) => ok(db.mailItems.find((m) => m.id === params.id))),
  http.get('/api/mail/items', async () => ok(list(db.mailItems))),
  http.post('/api/mail/threads/read', async () => ok({ ok: true })),
  http.post('/api/mail/items/:id/read', async () => ok({ ok: true })),
  http.get('/api/mail/sync', async () => ok({ running: false, finished_at: new Date().toISOString(), synced: 0, error: null })),
  http.post('/api/mail/sync', async () => ok({ running: false, finished_at: new Date().toISOString(), synced: 0, error: null })),

  // The private data behind the passkey step-up: the same mocked token opens all of it.
  http.get('/api/assets/summary', async () => ok(db.assetSummary)),
  http.get('/api/assets/status', async () => ok(db.assetStatus)),
  http.post('/api/assets/sync', async () => ok({ rowsTotal: 2275, rowsNew: 0, rowsUpdated: 0, sourceFile: 'banksalad-export.zip' })),
  http.get('/api/assets/password', async () => ok({ isSet: true })),
  http.post('/api/assets/password', async () => ok({ ok: true })),
  http.get('/api/assets/notify-settings', async () => ok({ financeNotifyEnabled: 'true', financeNotifyDay: '22', financeNotifyHour: '9', financeNotifyMinute: '0' })),
  http.post('/api/assets/notify-settings', async () => ok({ ok: true })),
  http.get('/api/health-data/summary', async () => ok(empty() ? null : db.healthSummary)),
  http.get('/api/health-data/reports', async () => ok(empty() ? [] : db.healthReports)),
  http.get('/api/trader/summary', async () => ok(empty() ? { ...db.traderSummary, etfs: [], portfolio: { ...db.traderSummary.portfolio, history: [] }, buys: { ...db.traderSummary.buys, n: 0, rows: [] }, daytrade: { days: [] } } : db.traderSummary)),

  // Notes: like task-api, a plain session sees the notes that are not hidden, the step-up token all of them.
  // ?scenario=noteconflict answers every save with 409; ?scenario=notefail with 500.
  http.get('/api/notes', async ({ request }) => {
    const term = new URL(request.url).searchParams.get('q')?.trim().toLowerCase() ?? ''
    const rows = db.notes
      .filter((n) => (unlocked(request) || !n.hidden) && (!term || `${n.title} ${n.body}`.toLowerCase().includes(term)))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map((n) => ({ key: n.key, title: n.title, hidden: n.hidden, created_at: n.created_at, updated_at: n.updated_at, chars: n.body.length, snippet: n.body.replace(/\s+/g, ' ').slice(0, 140) }))
    return ok(list(rows))
  }),
  http.get('/api/notes/:key', async ({ params, request }) => {
    const n = db.notes.find((x) => x.key === params.key && (unlocked(request) || !x.hidden))
    return n ? ok(n) : ok({ error: 'not found' }, 404)
  }),
  http.post('/api/notes', async ({ request }) => {
    const b = (await request.json()) as { title: string; body: string; hidden?: boolean }
    if (b.hidden && !unlocked(request)) return ok({ error: 'Passkey needed to hide a note' }, 401)
    const now = new Date().toISOString()
    const n = { key: `n-${uid().slice(0, 8)}`, title: b.title, body: b.body, hidden: b.hidden === true, created_at: now, updated_at: now }
    db.notes.push(n)
    return ok({ key: n.key, title: n.title, hidden: n.hidden, updated_at: n.updated_at }, 201)
  }),
  http.put('/api/notes/:key', async ({ params, request }) => {
    if (q().get('scenario') === 'noteconflict') return ok({ error: 'The note changed since this version was made' }, 409)
    if (q().get('scenario') === 'notefail') return ok({ error: 'Internal error' }, 500)
    const b = (await request.json()) as { title?: string; body: string; hidden?: boolean; base_updated_at?: string | null }
    if (b.hidden !== undefined && !unlocked(request)) return ok({ error: 'Passkey needed to hide or show a note' }, 401)
    const n = db.notes.find((x) => x.key === params.key && (unlocked(request) || !x.hidden))
    if (!n) return ok({ error: 'not found' }, 404)
    if (b.base_updated_at && Date.parse(b.base_updated_at) !== Date.parse(n.updated_at)) return ok({ error: 'The note changed since this version was made' }, 409)
    n.body = b.body
    if (b.title !== undefined) n.title = b.title
    if (b.hidden !== undefined) n.hidden = b.hidden
    n.updated_at = new Date().toISOString()
    return ok({ key: n.key, title: n.title, hidden: n.hidden, updated_at: n.updated_at })
  }),
  http.delete('/api/notes/:key', async ({ params, request }) => {
    const i = db.notes.findIndex((x) => x.key === params.key && (unlocked(request) || !x.hidden))
    if (i < 0) return ok({ error: 'not found' }, 404)
    db.notes.splice(i, 1)
    return none()
  }),

  http.get('/api/push/vapid-key', async () => ok({ key: '' })),
  http.get('/api/push/subscriptions', async () => ok({ subscriptions: [] })),

  http.all('/api/*', async ({ request }) => ok({ error: `not mocked: ${request.method} ${new URL(request.url).pathname}` }, 501)),
  http.all('https://auth.kevinprk.com/*', async ({ request }) => ok({ error: `not mocked: ${request.method} ${new URL(request.url).pathname}` }, 501)),
]
