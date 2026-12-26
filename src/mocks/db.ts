// Synthetic, in-memory state for the staging build (docs/staging.md). Nothing here is real data.
// Typed against the app's own types so a changed shape fails `tsc`. A page reload resets it.
import type { Addition, AssetSummary, CalendarEvent, FinanceStatus, GoalPeriod, HealthReport, HealthSummary, MailAccount, MailFolder, MailItem, MailRule, NewsItem, Note, Settings, Slot, Template, TodoItem, TraderSummary } from '../types'

const day = (offset = 0) => {
  const d = new Date(Date.now() + offset * 86_400_000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
export { day }
// "2026-10" for the month `back` months ago.
const month = (back = 0) => {
  const d = new Date()
  d.setDate(1)
  d.setMonth(d.getMonth() + back)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const tpl = (id: string, slot: Slot, text: string, position: number, group_id: string | null = null): Template => ({ id, slot, text, position, group_id, created_at: Date.now() - 86_400_000 * 200 })

export const templates: Record<Slot, Template[]> = {
  mon: [tpl('t1', 'mon', 'Plan the week', 0), tpl('t2', 'mon', 'Review goals', 1)],
  tue: [tpl('t3', 'tue', 'Gym', 0)],
  wed: [tpl('t4', 'wed', 'Read 20 pages', 0), tpl('t5', 'wed', 'Gym', 1)],
  thu: [tpl('t6', 'thu', 'Gym', 0)],
  fri: [tpl('t7', 'fri', 'Weekly review', 0), tpl('t8', 'fri', 'Backup check', 1)],
  weekend: [tpl('t9', 'weekend', 'Long walk', 0), tpl('t10', 'weekend', 'Meal prep', 1)],
}
export const completions = new Set<string>() // `${templateId}|${slotDate}`
// Six months of routine history for the heatmap: mostly done, some gaps, and the last
// ten slot days fully done (a streak). Deterministic, so screenshots compare.
{
  let seed = 7
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const SLOT_BY_DOW: Slot[] = ['weekend', 'mon', 'tue', 'wed', 'thu', 'fri', 'weekend']
  for (let i = 180; i >= 1; i--) {
    const d = new Date(Date.now() - i * 86_400_000)
    if (d.getDay() === 0) continue // Sunday shares Saturday's slot date
    const slotDate = day(-i)
    const r = rand()
    for (const t of templates[SLOT_BY_DOW[d.getDay()]]) {
      if (i <= 12 || r > 0.35 || (r > 0.12 && rand() > 0.5)) completions.add(`${t.id}|${slotDate}`)
    }
  }
}
export const skips = new Set<string>()
export const daysOff = new Map<string, string>() // slotDate -> reason
export const additions: Addition[] = [
  { id: 'a1', slot_date: day(), text: 'Renew passport (mock)', completed: false, created_at: Date.now() - 3_600_000 },
  { id: 'a2', slot_date: day(), text: 'Call the dentist (mock)', completed: true, created_at: Date.now() - 7_200_000 },
]
export const eventCompletions = new Set<string>() // `${eventId}|${slotDate}`

export const settings: Settings = { rotateHour: 4, rotateMinute: 0, keepBonus: true, workWeek: 'mon-fri', taskNotifyEnabled: false, taskNotifyHour: 9, taskNotifyMinute: 0, taskNotifyTz: 'Asia/Seoul' }

export const events: CalendarEvent[] = [
  { id: 'e4', title: 'Standup (mock)', start_date: day(), end_date: day(), time: '09:30', recurrence: null, created_at: Date.now() },
  { id: 'e1', title: 'Dentist (mock)', start_date: day(2), end_date: day(2), time: '14:30', recurrence: null, created_at: Date.now(), details: '## Booking\n- Ref **AB12CD**\n- [x] Insurance card\n- [ ] Old X-ray\n\n| Leg | Time |\n| --- | --- |\n| Bus 101 | 13:40 |\n| Walk | 14:15 |\n\n[Clinic map](https://example.com/map)' },
  { id: 'e2', title: 'Rent due (mock)', start_date: day(-5), end_date: day(-5), time: null, recurrence: 'monthly', created_at: Date.now() },
  { id: 'e5', title: 'Team lunch (mock)', start_date: day(4), end_date: day(4), time: '12:00', recurrence: null, created_at: Date.now() },
  { id: 'e6', title: 'Piano lesson (mock)', start_date: day(1), end_date: day(1), time: '19:00', recurrence: 'weekly', created_at: Date.now() },
  { id: 'e7', title: 'Parents visit (mock)', start_date: day(19), end_date: day(19), time: null, recurrence: null, created_at: Date.now() },
  { id: 'e3', title: 'Trip (mock)', start_date: day(6), end_date: day(9), time: null, recurrence: null, created_at: Date.now() },
]

export const todos: TodoItem[] = [
  { id: 'td1', text: 'Book flights (mock)', completed: false, due_date: day(3), created_at: iso(60 * 20) },
  { id: 'td2', text: 'Reply to landlord (mock)', completed: false, due_date: day(-1), created_at: iso(60 * 48) },
  { id: 'td4', text: 'Send the invoice (mock)', completed: false, due_date: day(), created_at: iso(60 * 5) },
  { id: 'td5', text: 'Sort the photo backlog (mock)', completed: false, due_date: null, created_at: iso(60 * 70) },
  { id: 'td3', text: 'Buy a keyboard (mock)', completed: true, due_date: null, created_at: iso(60 * 90) },
]

const year = new Date().getFullYear()
const half = new Date().getMonth() < 6 ? 1 : 2
export const goals: GoalPeriod[] = [
  { id: 'gp1', kind: 'year', year, half: null, categories: [
    { id: 'gc1', period_id: 'gp1', name: 'Health', position: 0, items: [
      { id: 'gi1', category_id: 'gc1', text: 'Run a 10k', completed: true, crossed_out: false, note: null, position: 0 },
      { id: 'gi2', category_id: 'gc1', text: 'Sleep 7h on weekdays', completed: false, crossed_out: false, note: 'Mock note', position: 1 },
    ] },
    { id: 'gc2', period_id: 'gp1', name: 'Work', position: 1, items: [
      { id: 'gi3', category_id: 'gc2', text: 'Ship the staging environment', completed: false, crossed_out: false, note: null, position: 0 },
    ] },
  ] },
  { id: 'gp3', kind: 'half', year, half, categories: [
    { id: 'gc4', period_id: 'gp3', name: 'Health', position: 0, items: [
      { id: 'gi5', category_id: 'gc4', text: 'Run twice a week', completed: true, crossed_out: false, note: null, position: 0 },
      { id: 'gi6', category_id: 'gc4', text: 'Book a checkup', completed: false, crossed_out: false, note: null, position: 1 },
    ] },
    { id: 'gc5', period_id: 'gp3', name: 'Work', position: 1, items: [
      { id: 'gi7', category_id: 'gc5', text: 'Write the Q4 plan', completed: false, crossed_out: false, note: null, position: 0 },
      { id: 'gi8', category_id: 'gc5', text: 'Ship the staging environment', completed: true, crossed_out: false, note: null, position: 1 },
      { id: 'gi9', category_id: 'gc5', text: 'Retire the old cron host', completed: false, crossed_out: false, note: null, position: 2 },
    ] },
  ] },
  { id: 'gp2', kind: 'general', year: null, half: null, categories: [
    { id: 'gc3', period_id: 'gp2', name: 'Someday', position: 0, items: [
      { id: 'gi4', category_id: 'gc3', text: 'Learn to sail', completed: false, crossed_out: false, note: null, position: 0 },
    ] },
  ] },
  { id: 'gp4', kind: 'retro', year: year - 1, half: null, categories: [
    { id: 'gc6', period_id: 'gp4', name: 'Keep', position: 1, items: [
      { id: 'gi10', category_id: 'gc6', text: 'Kept the weekly review', completed: false, crossed_out: false, note: null, position: 1 },
    ] },
    { id: 'gc7', period_id: 'gp4', name: 'Problem', position: 2, items: [
      { id: 'gi14', category_id: 'gc7', text: 'Slept late on weekends', completed: false, crossed_out: false, note: null, position: 1 },
    ] },
    { id: 'gc8', period_id: 'gp4', name: 'Try', position: 3, items: [
      { id: 'gi15', category_id: 'gc8', text: 'A fixed lights-out time', completed: false, crossed_out: false, note: 'Start with 1am', position: 1 },
      { id: 'gi16', category_id: 'gc8', text: 'Read before sleeping', completed: false, crossed_out: false, note: null, position: 2 },
    ] },
    { id: 'gc9', period_id: 'gp4', name: 'Action Items', position: 4, items: [
      { id: 'gi11', category_id: 'gc9', text: 'Stretch every morning', completed: true, crossed_out: false, note: 'About three days a week', position: 1 },
      { id: 'gi12', category_id: 'gc9', text: 'Cook lunch at home instead of ordering it on office days', completed: false, crossed_out: true, note: null, position: 2 },
      { id: 'gi13', category_id: 'gc9', text: 'Take the vitamins', completed: false, crossed_out: false, note: null, position: 3 },
    ] },
  ] },
]

export const newsCategories = [
  { id: 'korea', name: 'Korea' }, { id: 'finance', name: 'Finance' }, { id: 'tech', name: 'Tech' }, { id: 'world', name: 'World' },
]
export const newsSources = [
  { id: 'geeknews', name: 'GeekNews', categories: ['tech'], ok: true, error: null },
  { id: 'mk', name: '매일경제', categories: ['finance', 'korea'], ok: true, error: null },
  { id: 'chosun', name: '조선일보', categories: ['finance', 'korea', 'world'], ok: true, error: null },
  { id: 'bloomberg', name: 'Bloomberg', categories: ['finance', 'tech'], ok: true, error: null },
  { id: 'cnn', name: 'CNN', categories: ['world'], ok: false, error: 'status 503' },
]
const story = (title: string, link: string, mins: number, source_id: string, category: string, preview: string | null, flagged = false): NewsItem => ({
  title, link, published: iso(mins), author: newsSources.find((s) => s.id === source_id)!.name, source: newsSources.find((s) => s.id === source_id)!.name, source_id, category, preview, flagged,
})
export const news: NewsItem[] = [
  story('Another mock headline about open-source licensing and what it means for small teams', 'https://example.test/c', 1, 'geeknews', 'tech', null),
  story('코스피 소폭 상승 마감, 외국인 순매수 이어져 (mock)', 'https://example.test/d', 12, 'mk', 'finance', '코스피가 소폭 올랐다. 외국인은 사흘째 순매수를 이어갔다.'),
  story('Mock markets: yields edge lower as traders weigh the next rate decision', 'https://example.test/e', 25, 'bloomberg', 'finance', 'Treasuries rose for a second day.'),
  story('국회 본회의 예산안 처리 앞두고 여야 막판 협상 (mock)', 'https://example.test/f', 40, 'chosun', 'korea', null),
  story('A mock headline about databases', 'https://example.test/a', 60 * 3, 'geeknews', 'tech', 'Short preview text of the article.'),
  story('반도체 수출 호조, 11월 무역수지 흑자 (mock)', 'https://example.test/g', 60 * 4, 'mk', 'korea', '수출이 두 자릿수 증가했다.'),
  story('Another mock headline about the weather', 'https://example.test/b', 60 * 8, 'geeknews', 'tech', null, true),
  story('환율 1,450원대 진입, 수입 물가 부담 커져 (mock)', 'https://example.test/h', 18, 'mk', 'finance', null),
  story('메모리 가격 반등에 반도체주 강세 (mock)', 'https://example.test/i', 30, 'mk', 'finance', null),
  story('Mock markets: oil slips as demand worries return', 'https://example.test/j', 50, 'bloomberg', 'finance', null),
  story('여야, 내년 예산안 합의 처리 (mock)', 'https://example.test/k', 22, 'chosun', 'korea', null),
  story('수도권 한파 특보, 출근길 빙판 주의 (mock)', 'https://example.test/l', 55, 'chosun', 'korea', null),
  // Older ones, so the Overview's sections hold more than four and scroll.
  story('정부, 내년 경제정책 방향 발표 (mock)', 'https://example.test/m', 60 * 2, 'mk', 'korea', null),
  story('전국 독감 유행 주의보 확대 (mock)', 'https://example.test/n', 60 * 5, 'chosun', 'korea', null),
  story('부동산 대출 규제 새해부터 강화 (mock)', 'https://example.test/o', 60 * 7, 'mk', 'korea', null),
  story('Mock markets: chip stocks lead a late rally', 'https://example.test/p', 60 * 2, 'bloomberg', 'finance', null),
  story('외국인, 반도체 대형주 사흘째 순매수 (mock)', 'https://example.test/q', 60 * 3, 'chosun', 'finance', null),
  story('Mock tech: a new open model tops the coding benchmarks', 'https://example.test/r', 60 * 5, 'bloomberg', 'tech', null),
  story('A mock headline about a browser release', 'https://example.test/s', 60 * 10, 'geeknews', 'tech', null),
]

export const mailAccounts: MailAccount[] = [{ id: 'ma1', label: 'Personal', email: 'kevin@example.test', host: 'imap.example.test', port: 993, tls: true, username: 'kevin', last_synced: iso(12) }]
export const mailFolders: MailFolder[] = [{ id: 'otel', name: 'OTel', position: 1 }, { id: 'f-bills', name: 'Bills', position: 2 }]
export const mailRules: MailRule[] = [
  { id: 'r1', kind: 'list', pattern: 'open-telemetry.github.com', category: 'otel', created_at: iso(60 * 24 * 3) },
  { id: 'r2', kind: 'sender', pattern: 'bank@example.test', category: 'f-bills', created_at: iso(60 * 24 * 2) },
  { id: 'r3', kind: 'sender', pattern: 'notifications@github.com', category: 'general', created_at: iso(60 * 24 * 40) },
]
export const mailItems: MailItem[] = [
  { id: 'mi1', account_id: 'ma1', message_id: '<1@example.test>', thread_id: 'th1', subject: 'Your invoice for October (mock)', from_address: 'billing@example.test', from_name: 'Billing', to_addresses: [{ kind: 'to', name: 'Kevin', address: 'kevin+billing@example.test' }], received_at: iso(90), read: false, flagged: false, snippet: 'Amount due 12,000 KRW by Friday.', body: 'Amount due 12,000 KRW by Friday.' },
  { id: 'mi5', account_id: 'ma1', message_id: '<5@example.test>', thread_id: 'th5', subject: 'Standup notes from this morning (mock)', from_address: 'lee@example.test', from_name: 'Minji Lee', to_addresses: [{ kind: 'to', name: null, address: 'kevin@example.test' }, { kind: 'to', name: 'Sora Kim', address: 'sora@example.test' }, { kind: 'cc', name: 'Team', address: 'team@example.test' }], received_at: iso(200), read: false, flagged: false, snippet: 'Notes attached.', body: 'Notes attached.' },
  { id: 'mi6', account_id: 'ma1', message_id: '<6@example.test>', thread_id: 'th6', subject: 'Your package is out for delivery (mock)', from_address: 'ship@example.test', from_name: 'Parcel Service', received_at: iso(60 * 5), read: false, flagged: false, snippet: 'Arriving today.', body: 'Arriving today.' },
  { id: 'mi7', account_id: 'ma1', message_id: '<7@example.test>', thread_id: 'th7', subject: 'Re: Dinner on Friday? (mock)', from_address: 'friend2@example.test', from_name: 'Jun Park', received_at: iso(60 * 9), read: false, flagged: false, snippet: 'Works for me.', body: 'Works for me.' },
  { id: 'mi8', account_id: 'ma1', message_id: '<8@example.test>', thread_id: 'th8', subject: 'Your statement is ready (mock)', from_address: 'bank@example.test', from_name: 'Mock Bank', received_at: iso(60 * 11), read: false, flagged: false, category: 'f-bills', snippet: 'View it online.', body: 'View it online.' },
  { id: 'mi9', account_id: 'ma1', message_id: '<9@example.test>', thread_id: 'th9', subject: 'Meeting moved to 3pm (mock)', from_address: 'lee2@example.test', from_name: 'Sora Kim', received_at: iso(60 * 14), read: false, flagged: false, snippet: 'See you then.', body: 'See you then.' },
  { id: 'mi10', account_id: 'ma1', message_id: '<10@example.test>', thread_id: 'th10', subject: 'Receipt from the bookshop (mock)', from_address: 'books@example.test', from_name: 'Bookshop', received_at: iso(60 * 16), read: false, flagged: false, snippet: 'Thank you.', body: 'Thank you.' },
  { id: 'mi2', account_id: 'ma1', message_id: '<2@example.test>', thread_id: 'th2', subject: 'Weekend plans (mock)', from_address: 'friend@example.test', from_name: 'A Friend', received_at: iso(60 * 20), read: true, flagged: true, snippet: 'Are we still on for Saturday?', body: 'Are we still on for Saturday?' },
  { id: 'mi3', account_id: 'ma1', message_id: '<3@example.test>', thread_id: 'th3', subject: '(광고) 20% off everything this weekend (mock)', from_address: 'sale@shop.example.test', from_name: 'Mock Shop', received_at: iso(30), read: false, flagged: false, category: 'others', snippet: 'Limited time offer, unsubscribe any time.', body: 'Limited time offer, unsubscribe any time.' },
  { id: 'mi4', account_id: 'ma1', message_id: '<4@example.test>', thread_id: 'th4', subject: 'Newsletter: this week in mock (mock)', from_address: 'news@letters.example.test', from_name: 'Mock Letters', received_at: iso(60 * 5), read: false, flagged: false, category: 'others', snippet: 'Five links worth your time.', body: 'Five links worth your time.' },
  { id: 'mi12', account_id: 'ma1', message_id: '<12@example.test>', thread_id: 'th12', subject: '[open-telemetry/opentelemetry.io] [ko] Translate collector page (PR #1) (mock)', from_address: 'notifications@github.com', from_name: 'Mock Contributor', received_at: iso(45), read: false, flagged: false, category: 'otel', list_id: 'open-telemetry/opentelemetry.io <opentelemetry.io.open-telemetry.github.com>', snippet: '@docs-ko-approvers review requested.', body: '@docs-ko-approvers review requested.' },
  { id: 'mi13', account_id: 'ma1', message_id: '<13@example.test>', thread_id: 'th13', subject: '[open-telemetry/opentelemetry.io] Fix broken links (PR #2) (mock)', from_address: 'notifications@github.com', from_name: 'Mock Maintainer', received_at: iso(60 * 3), read: true, flagged: false, category: 'otel', list_id: 'open-telemetry/opentelemetry.io <opentelemetry.io.open-telemetry.github.com>', snippet: 'Review requested.', body: 'Review requested.' },
]

// ── Private data behind the passkey step-up (Assets, Health, Trader) ──
// A smooth wobble, so the sparklines have a shape without random numbers.
const wave = (n: number, from: number, to: number, amp = 0.02) =>
  Array.from({ length: n }, (_, i) => Math.round((from + ((to - from) * i) / (n - 1)) * (1 + amp * Math.sin(i * 0.9))))

export const notes: Note[] = [
  { key: 'n-mock0001', title: 'Weekend plan (mock)', body: '# Weekend plan\n\n- [ ] Groceries\n- [x] Laundry\n- [ ] Call the plumber', hidden: false, created_at: iso(60 * 30), updated_at: iso(60 * 3) },
  { key: 'n-mock0002', title: 'Reading list (mock)', body: '# Reading list\n\nThings to read next.\n\n1. A book about trains\n2. A paper on queues', hidden: false, created_at: iso(60 * 90), updated_at: iso(60 * 40) },
  { key: 'n-mock0003', title: 'Private: accounts (mock)', body: '# Private\n\nThis note is hidden and only shows with the passkey.', hidden: true, created_at: iso(60 * 200), updated_at: iso(60 * 20) },
  { key: 'n-mock0004', title: 'Private: ideas (mock)', body: '# Ideas\n\nAnother hidden note.', hidden: true, created_at: iso(60 * 120), updated_at: iso(60 * 60) },
]

export const assetSummary: AssetSummary = {
  netWorth: 184_320_000, totalAssets: 212_000_000, totalDebt: 27_680_000, creditScore: 912,
  categoryBreakdown: [
    { category: 'Investments', amount: 78_000_000 }, { category: 'Savings', amount: 62_000_000 },
    { category: 'Deposit', amount: 50_000_000 }, { category: 'Cash', amount: 12_000_000 }, { category: 'Pension', amount: 7_000_000 }, { category: 'Other', amount: 3_000_000 },
  ],
  investment: { principal: 70_000_000, value: 78_000_000, pnl: 8_000_000 },
  thisMonth: { month: month(-1), income: 4_800_000, expense: 3_150_000, netSavings: 1_650_000 },
  netWorthHistory: [[month(-6), 171_400_000], [month(-5), 174_900_000], [month(-4), 173_800_000], [month(-3), 177_300_000], [month(-2), 181_800_000], [month(-1), 181_795_000], [month(0), 184_320_000]],
}

export const assetStatus: FinanceStatus = {
  lastIngest: { source_file: 'banksalad-export.zip', ingested_at: iso(60 * 6), rows_total: 2275, rows_new: 193, rows_updated: 4 },
  transactionCount: 2275, dateRange: [day(-365), day(-1)],
}

export const healthSummary: HealthSummary = {
  asOf: day(-1), exportedAt: iso(60 * 20), importedAt: iso(60 * 19),
  day: { steps: 8432, activeKcal: 410, activeGoal: 600, exerciseMin: 26, exerciseGoal: 30, standHours: 9, standGoal: 12 },
  week: { stepsAvg: 7960, sleepAvgH: 7.1, restingHr: 58, hrvMs: 46 },
  vo2max: { value: 44.2, at: day(-9) },
  lastNight: { night: day(-1), asleepH: 7.2, deepH: 1.1, coreH: 3.9, remH: 1.6, awakeH: 0.6, bedtime: '23:40', wakeTime: '07:05' },
  sleepNights: [7.4, 8.6, 7.1, 7.0, 6.9, 8.0, 8.7, 8.4, 4.3, 6.8, 7.6, 7.6, 7.2].map((h, i) => ({
    night: day(-13 + i), asleepH: h, deepH: +(h * 0.13).toFixed(2), coreH: +(h * 0.6).toFixed(2), remH: +(h * 0.22).toFixed(2), awakeH: +(h * 0.05).toFixed(2),
  })),
  runs: [
    { at: iso(60 * 30), km: 5.2, durationMin: 31, paceMinKm: 5.96, avgHr: 152 },
    { at: iso(60 * 100), km: 8.0, durationMin: 49, paceMinKm: 6.1, avgHr: 148 },
  ],
}

// Mock checkup: invented values, shaped like hk_task_reports.
const LABEL_KO: Record<string, string> = {
  height: '신장', weight: '체중', waist: '허리둘레', body_fat_pct: '체지방률', bmi: '체질량지수', sbp: '수축기 혈압', dbp: '이완기 혈압', heart_rate: '심박수',
  inbody_score: '인바디 점수', skeletal_muscle_mass: '골격근량', body_fat_mass: '체지방량', visceral_fat_area: '내장지방단면적', smi: 'SMI', bmr: '기초대사량', total_body_water: '체수분',
  wbc: '백혈구', neutrophil_seg: '호중구', lymphocyte: '림프구', ldl: 'LDL 콜레스테롤', fasting_glucose: '혈당(식전)', hba1c: '당화혈색소', ferritin: '페리틴', endoscopy: '위내시경', vitamin_d3: '비타민 D3',
}
const metric = (section: string, key: string, label: string, value: number | null, unit: string, refLow: number | null, refHigh: number | null, text: string | null = null, refText: string | null = null): HealthReport['metrics'][number] => ({
  section, key, label, labelKo: LABEL_KO[key] ?? null, value, text, unit: unit || null, refLow, refHigh, refText,
  flag: value != null && refHigh != null && value > refHigh ? 'H' : value != null && refLow != null && value < refLow ? 'L' : null,
})
export const healthReports: HealthReport[] = [{
  examDate: '2025-06-10', institution: 'Example Clinic', judgement: 'Normal B (borderline)',
  findings: [
    { level: 'follow_up', title: 'Mildly low iron stores', titleKo: '저장철 약간 부족', detail: 'Ferritin is below the reference range. Recheck in six months.' },
    { level: 'advice', title: 'Borderline LDL cholesterol', titleKo: '경계 수준의 LDL 콜레스테롤', detail: 'Diet and exercise; recheck at the next yearly checkup.' },
  ],
  metrics: [
    metric('body', 'height', 'Height', 172.0, 'cm', null, null),
    metric('body', 'weight', 'Weight', 64.2, 'kg', null, null),
    metric('body', 'waist', 'Waist', 74, 'cm', null, 90),
    metric('body', 'body_fat_pct', 'Body fat', 17.8, '%', 10, 25),
    metric('body', 'bmi', 'BMI', 21.7, 'kg/m²', 18.5, 24.9),
    metric('vitals', 'sbp', 'Systolic BP', 121, 'mmHg', 90, 119),
    metric('vitals', 'dbp', 'Diastolic BP', 74, 'mmHg', 60, 79),
    metric('vitals', 'heart_rate', 'Heart rate', 71, 'bpm', 60, 100),
    metric('inbody', 'inbody_score', 'InBody score', 76, '/100', null, null),
    metric('inbody', 'skeletal_muscle_mass', 'Skeletal muscle mass', 28.1, 'kg', 27, 33),
    metric('inbody', 'body_fat_mass', 'Body fat mass', 11.4, 'kg', 7.6, 15.2),
    metric('inbody', 'visceral_fat_area', 'Visceral fat area', 52.0, 'cm²', null, 100),
    metric('inbody', 'smi', 'Skeletal muscle index', 7.4, 'kg/m²', null, null),
    metric('inbody', 'bmr', 'Basal metabolic rate', 1452, 'kcal', 1380, 1600),
    metric('inbody', 'total_body_water', 'Total body water', 36.1, 'L', 37.0, 45.0),
    metric('cbc', 'wbc', 'WBC', 6.12, '10³/μL', 4, 10),
    metric('wbc_diff', 'neutrophil_seg', 'Neutrophils (seg)', 38.4, '%', 40, 70),
    metric('wbc_diff', 'lymphocyte', 'Lymphocytes', 51.7, '%', 20, 50),
    metric('lipid', 'ldl', 'LDL cholesterol', 108, 'mg/dL', null, 100, null, 'Optimal < 100'),
    metric('endocrine', 'fasting_glucose', 'Fasting glucose', 103, 'mg/dL', 70, 99),
    metric('endocrine', 'hba1c', 'HbA1c', 5.4, '%', null, 5.6),
    metric('iron', 'ferritin', 'Ferritin', 24, 'ng/mL', 30, 300),
    metric('exams', 'endoscopy', 'Gastroscopy', null, '', null, null, 'No significant findings'),
  ],
}, {
  examDate: '2024-06-12', institution: 'Example Clinic', judgement: 'Normal B (borderline)',
  findings: [
    { level: 'follow_up', title: 'Vitamin D insufficiency', titleKo: '비타민 D 불충분', detail: 'Recheck at the next checkup.' },
    { level: 'advice', title: 'Borderline LDL cholesterol', titleKo: '경계 수준의 LDL 콜레스테롤', detail: 'Diet and exercise.' },
  ],
  metrics: [
    metric('body', 'height', 'Height', 171.8, 'cm', null, null),
    metric('body', 'weight', 'Weight', 65.9, 'kg', null, null),
    metric('body', 'waist', 'Waist', 76, 'cm', null, 90),
    metric('body', 'body_fat_pct', 'Body fat', 19.4, '%', 10, 25),
    metric('body', 'bmi', 'BMI', 22.3, 'kg/m²', 18.5, 24.9),
    metric('vitals', 'sbp', 'Systolic BP', 116, 'mmHg', 90, 119),
    metric('vitals', 'dbp', 'Diastolic BP', 72, 'mmHg', 60, 79),
    metric('vitals', 'heart_rate', 'Heart rate', 104, 'bpm', 60, 100),
    metric('inbody', 'inbody_score', 'InBody score', 74, '/100', null, null),
    metric('inbody', 'skeletal_muscle_mass', 'Skeletal muscle mass', 27.4, 'kg', 27, 33),
    metric('inbody', 'body_fat_mass', 'Body fat mass', 12.8, 'kg', 7.6, 15.2),
    metric('inbody', 'visceral_fat_area', 'Visceral fat area', 58.5, 'cm²', null, 100),
    metric('inbody', 'bmr', 'Basal metabolic rate', 1431, 'kcal', 1380, 1600),
    metric('lipid', 'ldl', 'LDL cholesterol', 112, 'mg/dL', null, 100),
    metric('endocrine', 'fasting_glucose', 'Fasting glucose', 94, 'mg/dL', 70, 99),
    metric('endocrine', 'hba1c', 'HbA1c', 5.3, '%', null, 5.6),
    metric('vitamin', 'vitamin_d3', 'Vitamin D3', 22.1, 'ng/mL', 30, 100),
    metric('iron', 'ferritin', 'Ferritin', 41, 'ng/mL', 30, 300),
    metric('exams', 'endoscopy', 'Gastroscopy', null, '', null, null, 'Mild superficial inflammation'),
  ],
}, {
  examDate: '2023-07-03', institution: 'Sample Hospital Health Center', judgement: 'Normal A',
  findings: [],
  metrics: [
    metric('body', 'height', 'Height', 171.6, 'cm', null, null),
    metric('body', 'weight', 'Weight', 63.1, 'kg', null, null),
    metric('body', 'bmi', 'BMI', 21.4, 'kg/m²', 18.5, 22.9),
    metric('vitals', 'sbp', 'Systolic BP', 109, 'mmHg', 90, 119),
    metric('vitals', 'dbp', 'Diastolic BP', 66, 'mmHg', 60, 79),
    metric('vitals', 'heart_rate', 'Heart rate', 77, 'bpm', 60, 90),
    metric('inbody', 'skeletal_muscle_mass', 'Skeletal muscle mass', 27.0, 'kg', null, null),
    metric('lipid', 'ldl', 'LDL cholesterol', 104, 'mg/dL', null, 129),
    metric('endocrine', 'fasting_glucose', 'Fasting glucose', 89, 'mg/dL', 70, 99),
  ],
}]

const etf = (code: string, name: string, target: number, qty: number, avg: number, price: number, from: number, amp = 0.02): TraderSummary['etfs'][number] => {
  const value = qty * price
  return {
    code, name, target, qty, avg, price, value, gain: value - qty * avg, gain_pct: (price - avg) / avg, share: 0,
    series: wave(40, from, price, amp).map((v, i) => [day(-40 + i), v] as [string, number]),
  }
}
const etfs = [
  etf('379800', 'KODEX 미국S&P500', 0.65, 16, 23035, 23180, 21800),
  // 26250 -> 26095 is a -0.6% drift: the chart must show a small slope, not a crash (spanDomain, ±2% minimum)
  etf('379810', 'KODEX 미국나스닥100', 0.2, 7, 25880, 26095, 26250, 0.001),
  etf('390390', 'KODEX 미국반도체MV', 0.08, 12, 12100, 12350, 11300),
  etf('441640', 'KODEX 미국AI전력핵심인프라', 0.07, 9, 12040, 12130, 11500),
]
const etfTotal = etfs.reduce((t, e) => t + e.value, 0)
etfs.forEach((e) => { e.share = e.value / etfTotal })

export const traderSummary: TraderSummary = {
  env: 'paper', generated_at: iso(1),
  trader: { holdings_value: etfTotal, invested: etfs.reduce((t, e) => t + e.qty * e.avg, 0), gain: etfs.reduce((t, e) => t + e.gain, 0), gain_pct: 0.0101, daytrade_net: 15_718, cash: 9_450_280, total_value: 9_450_280 + etfTotal, as_of: iso(60 * 5), source: 'broker',
    history: wave(8, 9_990_000, 10_017_000, 0.0015).map((v, i) => [day(-7 + i), Math.round(v)] as [string, number]) },
  portfolio: {
    value: 78_000_000, cost: 70_000_000, gain: 8_000_000, gain_pct: 0.114, as_of: day(-1),
    history: wave(60, 60_000_000, 78_000_000, 0.015).map((v, i) => [day(-60 + i), v, Math.round(52_000_000 + (18_000_000 * i) / 59)] as [string, number, number]),
  },
  // 16 trading days, oldest first: mostly small, a few zero days, one bigger loss (synthetic)
  daytrade: { days: [2418, 0, -1904, 5576, 0, 1575, -1744, 0, 2557, 3100, -2200, 0, 880, 4210, -650, 1900].map((net, i, all) => ({ date: day(-(all.length - i) - Math.floor((all.length - i) / 5) * 2), entries: net === 0 ? 0 : 1 + (i % 2), net })) },
  etfs,
  buys: {
    n: 5, bought: 2_750_000, value_now: 2_811_000, ret: 0.022, enough: false, min_buys: 13,
    rows: [0, 1, 2, 3, 4].map((i) => ({
      period: `2026-W${String(43 - i).padStart(2, '0')}`, date: day(-5 - i * 7), state: i === 0 ? 'done' : 'done', tier: i === 2 ? 'front-load' : null,
      bought: 549_720, value_now: 549_720 * (1 + 0.004 * (5 - i)), ret: 0.004 * (5 - i), bench: 0.0035 * (5 - i),
    })),
  },
  checks: [{ id: 'weekly_buy', status: 'ok' }, { id: 'day_trader', status: 'ok' }, { id: 'orders', status: 'ok' }, { id: 'alarms', status: 'ok' }, { id: 'prices', status: 'ok' }, { id: 'snapshot', status: 'warn' }, { id: 'shadow', status: 'ok' }, { id: 'real_lock', status: 'ok' }],
  verdict: { level: 'attention', bad: 0, warn: 1 },
}
