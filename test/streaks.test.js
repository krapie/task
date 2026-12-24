import { test } from 'node:test'
import assert from 'node:assert/strict'
import { routineHistory, parseDate } from '../server/streaks.js'

const old = parseDate('2026-01-01') // templates made long before the range
const tpl = (id, slot, created_at = old) => ({ id, slot, created_at })
const base = {
  templates: [tpl('m1', 'mon'), tpl('m2', 'mon'), tpl('t1', 'tue'), tpl('w1', 'wed'), tpl('th1', 'thu'), tpl('f1', 'fri'), tpl('we1', 'weekend')],
  completions: new Set(),
  skips: new Set(),
  daysOff: new Set(),
  workWeek: 'mon-fri',
  weeks: 2,
}
const day = (h, date) => h.days.find(d => d.date === date)

test('grid runs Monday to Sunday and ends with the week of today', () => {
  const h = routineHistory({ ...base, today: '2026-12-24' }) // a Thursday
  assert.equal(h.days.length, 14)
  assert.equal(h.days[0].date, '2026-12-14')
  assert.equal(h.days.at(-1).date, '2026-12-27')
  assert.equal(day(h, '2026-12-25').future, true)
  assert.equal(day(h, '2026-12-24').future, false)
})

test('counts done over scheduled per slot day; the weekend shares Saturday', () => {
  const completions = new Set(['m1|2026-12-14', 'we1|2026-12-19'])
  const h = routineHistory({ ...base, completions, today: '2026-12-24' })
  assert.deepEqual([day(h, '2026-12-14').done, day(h, '2026-12-14').total], [1, 2])
  assert.equal(day(h, '2026-12-20').slotDate, '2026-12-19')
  assert.equal(day(h, '2026-12-20').done, 1)
  assert.equal(h.done, 2) // the weekend is counted once
})

test('hidden routines, days off and routines made later are not scheduled', () => {
  const templates = [...base.templates, tpl('t2', 'tue', parseDate('2026-12-20'))]
  const h = routineHistory({
    ...base, templates, today: '2026-12-24',
    skips: new Set(['m2|2026-12-21']), daysOff: new Set(['2026-12-17']),
  })
  assert.equal(day(h, '2026-12-21').total, 1)
  assert.equal(day(h, '2026-12-15').total, 1) // t2 did not exist yet
  assert.equal(day(h, '2026-12-22').total, 2)
  assert.equal(day(h, '2026-12-17').off, true)
  assert.equal(day(h, '2026-12-17').total, 0)
})

test('streak: fully done days in a row, days off pass over, an open today keeps it', () => {
  const completions = new Set([
    'm1|2026-12-14', 'm2|2026-12-14', 't1|2026-12-15', // done, done
    // 12-16 missed
    'f1|2026-12-18', 'we1|2026-12-19', 'm1|2026-12-21', 'm2|2026-12-21', 't1|2026-12-22', // 17 off
    'w1|2026-12-23', // today 12-24 still open
  ])
  const h = routineHistory({ ...base, completions, daysOff: new Set(['2026-12-17']), today: '2026-12-24' })
  assert.equal(h.currentStreak, 5) // 18, 19, 21, 22, 23
  assert.equal(h.bestStreak, 5)

  const missedYesterday = new Set([...completions].filter(c => c !== 'w1|2026-12-23'))
  const h2 = routineHistory({ ...base, completions: missedYesterday, daysOff: new Set(['2026-12-17']), today: '2026-12-24' })
  assert.equal(h2.currentStreak, 0)
  assert.equal(h2.bestStreak, 4)
})

test('work week setting moves the weekend', () => {
  const h = routineHistory({ ...base, workWeek: 'sun-thu', today: '2026-12-24' })
  assert.equal(day(h, '2026-12-20').slotDate, '2026-12-20') // Sunday is the first work day
  assert.equal(day(h, '2026-12-19').slotDate, '2026-12-18') // Saturday belongs to the Fri/Sat slot
})

test('the second day of the weekend slot is drawn as today, not as future', () => {
  // Sunday 2026-12-27: the active slot date is Saturday 12-26.
  const h = routineHistory({ ...base, today: '2026-12-26', date: '2026-12-27' })
  assert.equal(day(h, '2026-12-27').future, false)
  assert.equal(day(h, '2026-12-27').slotDate, '2026-12-26')
  assert.equal(h.days.at(-1).date, '2026-12-27')
  // tue-sat: the weekend slot is Sun + Mon, so Monday's grid still ends with the week of Monday.
  const t = routineHistory({ ...base, workWeek: 'tue-sat', today: '2026-12-27', date: '2026-12-28' })
  assert.equal(day(t, '2026-12-28').future, false)
  assert.equal(t.days.at(-1).date, '2027-01-03')
  // A date outside the slot is not followed.
  const far = routineHistory({ ...base, today: '2026-12-24', date: '2026-12-30' })
  assert.equal(day(far, '2026-12-25').future, true)
})

test('bestBeforeToday leaves out today, so an untick can lower the best', () => {
  const completions = new Set(['w1|2026-12-23', 'th1|2026-12-24'])
  const h = routineHistory({ ...base, completions, today: '2026-12-24' })
  assert.equal(h.currentStreak, 2)
  assert.equal(h.bestStreak, 2)
  assert.equal(h.bestBeforeToday, 1)
})
