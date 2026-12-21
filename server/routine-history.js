// How the routines went, day by day, for the Overview heatmap and the streak.
//
// A routine template belongs to a weekday slot (mon..fri, weekend = Sat and Sun). For one date the routines that
// count are those of that date's slot, created on or before that date (KST), not skipped for that date; a day off
// counts none. Bonus items, events and todos are not routines and are left out, like the Tasks header's routine count.

const SLOT_OF_DOW = ['weekend', 'mon', 'tue', 'wed', 'thu', 'fri', 'weekend']
const KST_MS = 9 * 60 * 60 * 1000

export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

const dowOf = (date) => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay() }
const kstDay = (ms) => new Date(Number(ms) + KST_MS).toISOString().slice(0, 10)

// templates: [{ id, slot, created_at (ms) }]; completions and skips: Set of `${templateId}|${date}`; dayOffs: Set of dates.
export function routineHistory({ from, to, templates, completions, skips, dayOffs }) {
  const days = []
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (dayOffs.has(d)) { days.push({ date: d, done: 0, total: 0, off: true }); continue }
    const slot = SLOT_OF_DOW[dowOf(d)]
    const routines = templates.filter((t) => t.slot === slot && kstDay(t.created_at) <= d && !skips.has(`${t.id}|${d}`))
    days.push({ date: d, done: routines.filter((t) => completions.has(`${t.id}|${d}`)).length, total: routines.length, off: false })
  }
  return days
}

// Consecutive finished days ending today. A day without routines (a day off, an empty slot) neither counts nor
// breaks the run, and today does not break it while it is still open.
export function routineStreak(days, today) {
  let streak = 0
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i]
    if (d.date > today) continue
    if (d.total === 0) continue
    if (d.done >= d.total) { streak++; continue }
    if (d.date === today) continue
    break
  }
  return streak
}
