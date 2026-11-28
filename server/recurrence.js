// Whether an event happens on a date (YYYY-MM-DD), repeating ones included. The same rules as the assistant's
// tasks_overview (krapie/operator src/recurrence.js): keep the two alike. The calendar screen (src/lib/recurrence.ts)
// follows them too, except that it also draws a monthly or yearly event before its series starts and shows only the
// first day of a repeating event on the board. Here nothing happens before the start.

const DAY = 86_400_000
const parse = (s) => new Date(`${s}T00:00:00Z`)

export function occursOn(event, date) {
  const start = event.start_date
  const end = event.end_date || start
  if (!event.recurrence) return start <= date && end >= date
  if (date < start) return false
  const [, month, day] = start.split('-').map(Number)
  if (event.recurrence === 'weekly') return parse(date).getUTCDay() === parse(start).getUTCDay()
  // An occurrence of a yearly or monthly event lasts as long as the first one: look back that many days for its start.
  const length = Math.round((parse(end) - parse(start)) / DAY)
  for (let back = 0; back <= length; back++) {
    const d = new Date(parse(date).getTime() - back * DAY)
    if (d.toISOString().slice(0, 10) < start) break
    if (d.getUTCDate() !== day) continue
    if (event.recurrence === 'monthly' || (event.recurrence === 'yearly' && d.getUTCMonth() + 1 === month)) return true
  }
  return false
}
