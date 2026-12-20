// Scheduled reservations (docs/apps/browser-agent.md, "Scheduled reservations"). The owner approves one job with the passkey:
// a shop, a day, an opening time, a party size and the slots in the order to try them (latest first), for a reservation that
// costs nothing (Catch Table), or one Naver booking up to an amount the card names. At the opening time the operator runs it. This file is the part that does not touch the network: what a job
// may be, when it is due, and how its state may change.

export const AUTO_HOSTS = ['catchtable.co.kr', 'catchtable.net'] // the only sites where a job may confirm by itself
export const ACTIVE = ['scheduled', 'preparing', 'running']
export const FINISHED = ['succeeded', 'failed', 'cancelled', 'expired', 'dry_run_done', 'needs_owner']
export const STATES = [...ACTIVE, ...FINISHED]
export const WINDOW_MIN = 20 // a job still waiting this long after its opening time is expired
// Naver booking (2026-12-08): the item pages whose job may press the final button, up to the amount on the owner's card.
export const NAVER_HOSTS = ['m.booking.naver.com', 'booking.naver.com']
export const NAVER_MAX_KRW = 1_000_000
const NAVER_DAYS_AHEAD = 14 // a shop announces its opening days ahead
const ITEM_RE = /^\/booking\/\d+\/bizes\/(\d+)\/items\/\d+$/

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const KST_MS = 9 * 3600_000

export const kstDate = (now = new Date()) => new Date(now.getTime() + KST_MS).toISOString().slice(0, 10)
const fireAt = (date, time) => new Date(`${date}T${time}:00+09:00`)

const hostOn = (host, domains) => domains.some((d) => host === d || host.endsWith(`.${d}`))
// Is this address (https) on one of the allowed domains? For a job made from a stored watch, whose site may have been switched off since.
export const urlOnDomains = (url, domains) => { try { const u = new URL(url); return u.protocol === 'https:' && hostOn(u.hostname.toLowerCase(), domains) } catch { return false } }

// A job from the card the owner approved. `domains` are the allowed domains of the enabled sites. Throws a message for the owner.
export function jobFromInput(body = {}, domains = [], now = new Date()) {
  const shop_name = String(body.shop_name ?? '').trim()
  if (!shop_name || shop_name.length > 80) throw new Error('shop_name: 1 to 80 characters')
  let url
  try { url = new URL(String(body.shop_url ?? '')) } catch { throw new Error('shop_url is not an address') }
  if (url.protocol !== 'https:') throw new Error('shop_url must be https')
  const host = url.hostname.toLowerCase()
  if (!hostOn(host, domains)) throw new Error('that site is not in the browser\'s site list')
  if (NAVER_HOSTS.includes(host)) return naverJob(body, shop_name, url, now)
  if (!hostOn(host, AUTO_HOSTS)) throw new Error('scheduled reservations work on Catch Table and Naver booking only')
  const party = Number(body.party)
  if (!Number.isInteger(party) || party < 1 || party > 6) throw new Error('party: 1 to 6')
  const slots = [...new Set(Array.isArray(body.slots) ? body.slots.map(String) : [])]
  if (!slots.length || slots.length > 8 || !slots.every((t) => TIME_RE.test(t))) throw new Error('slots: 1 to 8 times, HH:MM')
  slots.sort().reverse() // the latest first: the order they are tried
  const open_time = String(body.open_time ?? '')
  if (!TIME_RE.test(open_time)) throw new Error('open_time: HH:MM (KST)')
  const today = kstDate(now)
  let date = body.date == null || body.date === '' ? null : String(body.date)
  if (date == null) date = now.getTime() <= fireAt(today, open_time).getTime() + WINDOW_MIN * 60_000 ? today : kstDate(new Date(now.getTime() + 86_400_000))
  if (!DATE_RE.test(date)) throw new Error('date: YYYY-MM-DD')
  const at = fireAt(date, open_time)
  if (Number.isNaN(at.getTime())) throw new Error('date: not a calendar day')
  if (at.getTime() + WINDOW_MIN * 60_000 < now.getTime()) throw new Error('that opening time has already passed')
  if (at.getTime() - now.getTime() > 3 * 86_400_000) throw new Error('at most 3 days ahead')
  const mode = body.mode === 'dry_run' ? 'dry_run' : 'live'
  return { shop_name, shop_url: url.toString(), party, slots, open_time, date, mode, fire_at: at.toISOString() }
}

// The day on a Naver job is the day the booking OPENS; the day that gets booked is the earliest one offered from `from_date`.
function naverJob(body, shop_name, url, now) {
  const biz = ITEM_RE.exec(url.pathname)?.[1]
  if (!biz) throw new Error('shop_url must be a Naver booking item page (/booking/<n>/bizes/<id>/items/<id>)')
  const fallback_urls = (Array.isArray(body.fallback_urls) ? body.fallback_urls : []).map((raw) => {
    let u
    try { u = new URL(String(raw)) } catch { throw new Error('fallback_urls: not an address') }
    if (u.protocol !== 'https:' || !NAVER_HOSTS.includes(u.hostname.toLowerCase()) || ITEM_RE.exec(u.pathname)?.[1] !== biz) throw new Error('fallback_urls: item pages of the same shop only')
    return u.toString()
  })
  if (fallback_urls.length > 3) throw new Error('fallback_urls: at most 3')
  const max_amount_krw = body.max_amount_krw
  if (!Number.isInteger(max_amount_krw) || max_amount_krw < 0 || max_amount_krw > NAVER_MAX_KRW) throw new Error(`max_amount_krw: 0 to ${NAVER_MAX_KRW}`)
  const product = body.product == null || body.product === '' ? null : String(body.product).trim()
  if (product && product.length > 80) throw new Error('product: at most 80 characters')
  if (max_amount_krw > 0 && !product) throw new Error('product: a paid booking names what is bought')
  const party = body.party == null ? 1 : Number(body.party)
  if (party !== 1) throw new Error('party: Naver booking takes one person only for now (the run does not set a head count)')
  const slots = [...new Set(Array.isArray(body.slots) ? body.slots.map(String) : [])].sort()
  if (slots.length > 8 || !slots.every((t) => TIME_RE.test(t))) throw new Error('slots: at most 8 times, HH:MM')
  const open_time = String(body.open_time ?? '')
  if (!TIME_RE.test(open_time)) throw new Error('open_time: HH:MM (KST)')
  const today = kstDate(now)
  const date = body.date || (now.getTime() <= fireAt(today, open_time).getTime() + WINDOW_MIN * 60_000 ? today : kstDate(new Date(now.getTime() + 86_400_000)))
  const day = (v, name) => {
    if (v == null || v === '') return null
    if (!DATE_RE.test(String(v)) || Number.isNaN(Date.parse(String(v)))) throw new Error(`${name}: YYYY-MM-DD`)
    return String(v)
  }
  const at = fireAt(day(date, 'date'), open_time)
  if (at.getTime() + WINDOW_MIN * 60_000 < now.getTime()) throw new Error('that opening time has already passed')
  if (at.getTime() - now.getTime() > NAVER_DAYS_AHEAD * 86_400_000) throw new Error(`at most ${NAVER_DAYS_AHEAD} days ahead`)
  const from_date = day(body.from_date, 'from_date')
  const to_date = day(body.to_date, 'to_date')
  if (from_date && to_date && to_date < from_date) throw new Error('to_date is before from_date')
  const mode = body.mode === 'dry_run' ? 'dry_run' : 'live'
  const options = { max_amount_krw, ...(product ? { product } : {}), ...(fallback_urls.length ? { fallback_urls } : {}), ...(from_date ? { from_date } : {}), ...(to_date ? { to_date } : {}) }
  return { shop_name, shop_url: url.toString(), party, slots, open_time, date, mode, fire_at: at.toISOString(), options }
}

// Would these two jobs book the same thing? Catch Table: one shop and day. Naver: its addresses vary and a job pays, so one
// waiting job per shop whatever the opening day.
export function sameBooking(a, b) {
  const key = (url) => {
    try {
      const u = new URL(url)
      return NAVER_HOSTS.includes(u.hostname) ? `naver:${ITEM_RE.exec(u.pathname)?.[1]}` : url
    } catch { return url }
  }
  const shop = key(b.shop_url)
  return key(a.shop_url) === shop && (shop.startsWith('naver:') || a.date === b.date)
}

// What a cancel says when a Naver run had already recorded its booking click: it is not shown as cancelled.
export const PRESSED_ON_CANCEL = 'cancelled after the booking button may have been pressed: check Naver 예약 내역'

const NEXT = {
  scheduled: ['preparing', 'cancelled', 'expired', 'failed'],
  preparing: ['running', 'failed', 'cancelled'],
  running: ['succeeded', 'failed', 'cancelled', 'dry_run_done', 'needs_owner'],
}
export const canMove = (from, to) => (NEXT[from] ?? []).includes(to)

// What the owner is told when a job ends (task-api sends the push).
export function pushFor(job, to) {
  const shop = job.shop_name
  switch (to) {
    case 'needs_owner': return { title: `예약을 마무리해 주세요: ${shop}`, body: String(job.result?.detail ?? 'Open the Browser panel and finish the booking.').slice(0, 200) }
    case 'succeeded': return { title: `예약 완료: ${shop}`, body: `${job.result?.date ?? (job.options?.max_amount_krw === undefined ? job.date : '')} ${job.result?.time ?? ''} ${job.party}명${job.result?.booking_number ? ` · 예약번호 ${job.result.booking_number}` : ''}`.trim() }
    case 'failed': return { title: `예약 실패: ${shop}`, body: String(job.result?.detail ?? 'The reservation was not made.').slice(0, 200) }
    case 'expired': return { title: `예약 시도를 놓쳤습니다: ${shop}`, body: `${job.date} ${job.open_time} 오픈 시각이 지났습니다.` }
    case 'dry_run_done': return { title: `예약 드라이런 완료: ${shop}`, body: String(job.result?.detail ?? '').slice(0, 200) }
    default: return null
  }
}

// ── A daily series (2026-11-25) ──────────────────────────────────────────
// The owner approved ONE series with the passkey (a row in reservation_series: the shop, party, slots, opening time and the last day).
// From then on task-api makes each day's job itself, with the very same limits as a card job: mode live (never must-go), Catch Table
// only, a site on the browser's list, a reservation that costs nothing, one job per shop and day. It stops when a job of the series
// succeeded (the reservation is acquired), after its last day, or when the owner cancels it.
export const SERIES_STATES = ['active', 'paused', 'done', 'ended', 'cancelled']

// What the series should do now. `jobs` are its own jobs ({date, state}). Pure.
export function seriesPlan(series, jobs, now = new Date()) {
  if (jobs.some((j) => j.state === 'succeeded')) return { action: 'done' }
  const today = kstDate(now)
  if (today > series.ends_on) return { action: 'ended' }
  // today's job while its opening has not passed (plus the window), otherwise tomorrow's
  const date = now.getTime() <= fireAt(today, series.open_time).getTime() + WINDOW_MIN * 60_000 ? today : kstDate(new Date(now.getTime() + 86_400_000))
  if (date > series.ends_on) return { action: 'ended' }
  if (series.last_date && series.last_date >= date) return { action: 'wait' }
  return { action: 'create', date }
}

export const seriesPush = (series, to, why = '') => {
  const shop = series.shop_name
  if (to === 'done') return { title: `예약 시리즈 완료: ${shop}`, body: '예약을 잡았습니다. 시리즈를 멈췄습니다.' }
  if (to === 'ended') return { title: `예약 시리즈 종료: ${shop}`, body: `마지막 날(${series.ends_on})까지 예약을 잡지 못했습니다.` }
  if (to === 'paused') return { title: `예약 시리즈 중지: ${shop}`, body: String(why).slice(0, 200) }
  return null
}

// ── A reservation watch (2026-12-20) ─────────────────────────────────────
// The owner approved ONE watch with the passkey: a Catch Table shop, a party, up to 7 days and a time window. The operator looks at
// the shop's free slots about every 5 minutes (operator src/watches.js, worker /probe-slots). When a slot inside the window is free it
// asks task-api for a HOLD job: the same run as a reservation (fast path, the gate and its checks) but it stops at the booking form
// (the shop keeps the table for about 7 minutes) and waits for the owner's tap; only that tap opens the gate for the final click.
// A watch costs nothing and books nothing by itself; the hold job's limits are the job limits (a reservation that costs nothing).
export const WATCH_STATES = ['active', 'done', 'expired', 'cancelled', 'stopped']
export const WATCH_MAX_FAILURES = 2 // hold jobs that failed for a reason other than a lost race, in a row: the watch stops and tells the owner
// A hold job that lost the table to someone else (or to the shop's queue) failed for a reason that says nothing is wrong.
export const lostRaceDetail = (detail) => /taken|sold out|no approved slot button|no slot to book|queue/i.test(String(detail ?? ''))
export const WATCH_MAX_ACTIVE = 2
export const WATCH_MAX_DATES = 7
export const WATCH_MAX_AHEAD_DAYS = 45
export const WATCH_MAX_DAYS_ON = 14 // how long one watch may run
export const WATCH_COOLDOWN_MS = 60 * 60_000 // the same day and time is not offered again within this long
export const HOLD_MS = 6 * 60_000 // how long a held form waits for the owner (the shop holds it about 7 minutes)

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

// A watch from the card the owner approved. `domains` are the allowed domains of the enabled sites. Throws a message for the owner.
export function watchFromInput(body = {}, domains = [], now = new Date()) {
  const shop_name = String(body.shop_name ?? '').trim()
  if (!shop_name || shop_name.length > 80) throw new Error('shop_name: 1 to 80 characters')
  let url
  try { url = new URL(String(body.shop_url ?? '')) } catch { throw new Error('shop_url is not an address') }
  if (url.protocol !== 'https:') throw new Error('shop_url must be https')
  const host = url.hostname.toLowerCase()
  if (!hostOn(host, domains)) throw new Error('that site is not in the browser\'s site list')
  if (!hostOn(host, AUTO_HOSTS)) throw new Error('reservation watches work on Catch Table only for now')
  if (!/^\/ct\/shop\/[A-Za-z0-9_-]{1,80}\/?$/.test(url.pathname)) throw new Error('shop_url must be a Catch Table shop page (…/ct/shop/<name>)')
  url.search = ''
  url.hash = ''
  const party = Number(body.party)
  if (!Number.isInteger(party) || party < 1 || party > 6) throw new Error('party: 1 to 6')
  const today = kstDate(now)
  const dates = [...new Set(Array.isArray(body.dates) ? body.dates.map(String) : [])].sort()
  if (!dates.length || dates.length > WATCH_MAX_DATES) throw new Error(`dates: 1 to ${WATCH_MAX_DATES} days, YYYY-MM-DD`)
  const last = addDays(today, WATCH_MAX_AHEAD_DAYS)
  for (const d of dates) {
    if (!DATE_RE.test(d) || Number.isNaN(Date.parse(d)) || new Date(Date.parse(`${d}T00:00:00Z`)).toISOString().slice(0, 10) !== d) throw new Error(`dates: ${d} is not a calendar day (YYYY-MM-DD)`)
    if (d < today) throw new Error(`dates: ${d} is in the past`)
    if (d > last) throw new Error(`dates: at most ${WATCH_MAX_AHEAD_DAYS} days ahead`)
  }
  const from_time = String(body.from_time ?? '')
  const to_time = String(body.to_time ?? '')
  if (!TIME_RE.test(from_time) || !TIME_RE.test(to_time)) throw new Error('from_time and to_time: HH:MM')
  if (to_time < from_time) throw new Error('to_time is before from_time')
  const mode = body.mode === 'dry_run' ? 'dry_run' : 'live'
  const maxEnd = addDays(today, WATCH_MAX_DAYS_ON)
  // It stops when its last day has passed, and at most 14 days from now.
  const expires_on = dates[dates.length - 1] < maxEnd ? dates[dates.length - 1] : maxEnd
  return { shop_name, shop_url: url.toString(), party, dates, from_time, to_time, mode, expires_on }
}

// Which free slots count as a hit. `probe` is the worker's answer for one day ({ day_status, slots: [{label, enabled}] }), `labelTime`
// turns "오후 7:00" into "19:00". Pure; the operator uses its own copy of the label rule, this one is for the tests of the contract.
export const hitsIn = (watch, date, slots, labelTime) =>
  (slots ?? [])
    .filter((s) => s.enabled)
    .map((s) => labelTime(s.label))
    .filter((t) => t && t >= watch.from_time && t <= watch.to_time)

// May this day and time be offered now? `notified` is { "<date> <time>": "<ISO time>" } of what was offered before.
export function mayOffer(notified = {}, date, time, now = Date.now()) {
  const at = Date.parse(notified[`${date} ${time}`] ?? '')
  return !(at && now - at < WATCH_COOLDOWN_MS)
}

// The hold job a hit makes. It starts now: the opening window of the checks is "now" to 10 minutes later.
export function holdJobFrom(watch, date, time, now = new Date()) {
  const kst = new Date(now.getTime() + KST_MS).toISOString()
  return {
    shop_name: watch.shop_name,
    shop_url: watch.shop_url,
    party: watch.party,
    slots: [time],
    open_time: kst.slice(11, 16),
    date,
    mode: watch.mode === 'dry_run' ? 'dry_run' : 'live',
    fire_at: now.toISOString(),
    options: { hold: true, watch_id: watch.id },
  }
}

// What the owner is told when a held form waits for the tap.
export function holdPush(job, until) {
  const mins = Math.max(1, Math.round((until - Date.now()) / 60_000))
  const day = String(job.date).slice(5).replace('-', '/')
  return { title: `자리를 잡았어요: ${job.shop_name}`, body: `${day} ${job.slots?.[0] ?? ''} ${job.party}명 · ${mins}분 안에 확정하세요` }
}
