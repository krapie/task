// Routine history for the Tasks tab heatmap: one cell per calendar day with the
// share of routines done on that day's slot, plus the run of fully done days.
//
// A day's slot follows the work week setting (the same table as src/lib/slots.ts);
// a slot that spans several days (the weekend) is stored under its first day, so
// those calendar days share one value.

const DAY_TO_SLOT = {
  'mon-fri': ['weekend', 'mon', 'tue', 'wed', 'thu', 'fri', 'weekend'],
  'tue-sat': ['weekend', 'weekend', 'tue', 'wed', 'thu', 'fri', 'mon'],
  'sun-thu': ['mon', 'tue', 'wed', 'thu', 'fri', 'weekend', 'weekend'],
}

const DAY_MS = 86_400_000

// Dates are handled as UTC midnights so the server's time zone never shifts a day.
export function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

export function fmtDate(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}

// The local date (YYYY-MM-DD) of an epoch-ms timestamp in the given time zone.
export function localDate(ms, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms)
}

function slotOf(ms, workWeek) {
  return (DAY_TO_SLOT[workWeek] ?? DAY_TO_SLOT['mon-fri'])[new Date(ms).getUTCDay()]
}

// First calendar day of the slot that `ms` belongs to (the key its data is stored under).
function anchorOf(ms, workWeek) {
  const slot = slotOf(ms, workWeek)
  let anchor = ms
  for (let i = 1; i <= 6; i++) {
    const prev = ms - i * DAY_MS
    if (slotOf(prev, workWeek) !== slot) break
    anchor = prev
  }
  return anchor
}

/**
 * @param {object} input
 * @param {{id: string, slot: string, created_at: number}[]} input.templates
 * @param {Set<string>} input.completions  `${templateId}|${slotDate}`
 * @param {Set<string>} input.skips        `${templateId}|${slotDate}` (hidden for that day)
 * @param {Set<string>} input.daysOff      slot dates taken off
 * @param {string} input.workWeek
 * @param {string} input.today             the active slot date (the client knows the reset hour)
 * @param {string} [input.date]            the calendar day now; kept inside today's slot (the
 *                                         weekend's second day is a later day of the same slot)
 * @param {number} [input.weeks]           columns of the heatmap, ending with today's week
 * @param {string} [input.timeZone]        for template creation dates
 */
export function routineHistory({ templates, completions, skips, daysOff, workWeek, today, date, weeks = 53, timeZone = 'Asia/Seoul' }) {
  const slotMs = parseDate(today)
  let todayMs = slotMs
  if (date) {
    // Walk from the slot's first day while the days still belong to it, up to `date`.
    const want = parseDate(date)
    while (todayMs < want && anchorOf(todayMs + DAY_MS, workWeek) === slotMs) todayMs += DAY_MS
  }
  // Columns run Monday to Sunday; the last column holds today.
  const mondayOffset = (new Date(todayMs).getUTCDay() + 6) % 7
  const start = todayMs - mondayOffset * DAY_MS - (weeks - 1) * 7 * DAY_MS

  const created = new Map(templates.map(t => [t.id, localDate(Number(t.created_at), timeZone)]))
  const bySlot = new Map()
  for (const t of templates) {
    if (!bySlot.has(t.slot)) bySlot.set(t.slot, [])
    bySlot.get(t.slot).push(t)
  }

  // One result per slot date; calendar days of the same slot reuse it.
  const slotDays = new Map()
  function slotDay(anchorMs) {
    const key = fmtDate(anchorMs)
    if (slotDays.has(key)) return slotDays.get(key)
    let done = 0
    let total = 0
    const off = daysOff.has(key)
    if (!off) {
      for (const t of bySlot.get(slotOf(anchorMs, workWeek)) ?? []) {
        const isDone = completions.has(`${t.id}|${key}`)
        // A routine counts from the day it was made; one done earlier (an import) counts anyway.
        if (!isDone && (created.get(t.id) > key || skips.has(`${t.id}|${key}`))) continue
        total++
        if (isDone) done++
      }
    }
    const day = { slotDate: key, done, total, off }
    slotDays.set(key, day)
    return day
  }

  const days = []
  for (let ms = start; ms <= todayMs + (6 - mondayOffset) * DAY_MS; ms += DAY_MS) {
    const date = fmtDate(ms)
    if (ms > todayMs) {
      days.push({ date, slotDate: null, done: 0, total: 0, off: false, future: true })
      continue
    }
    const sd = slotDay(anchorOf(ms, workWeek))
    days.push({ date, ...sd, future: false })
  }

  // Streak of fully done slot days. Days off and days with nothing scheduled are
  // passed over; today does not break the run while it is still open.
  const ordered = [...slotDays.values()].sort((a, b) => a.slotDate.localeCompare(b.slotDate))
  // bestBeforeToday leaves today's own +1 out, so the client can redo today after a tick.
  let run = 0
  let best = 0
  let bestBeforeToday = 0
  for (const d of ordered) {
    if (d.off || d.total === 0) continue
    if (d.done === d.total) {
      run++
      best = Math.max(best, run)
      if (d.slotDate !== today) bestBeforeToday = Math.max(bestBeforeToday, run)
    } else if (d.slotDate !== today) {
      run = 0
    }
  }

  const doneInRange = ordered.reduce((n, d) => n + d.done, 0)
  return { today, start: fmtDate(start), weeks, days, done: doneInRange, currentStreak: run, bestStreak: best, bestBeforeToday }
}
