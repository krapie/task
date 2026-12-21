import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addDays, routineHistory, routineStreak } from '../server/routine-history.js'

const ms = (date) => Date.parse(`${date}T00:00:00+09:00`)
// 2026-12-21 is a Monday.
const templates = [
  { id: 'm1', slot: 'mon', created_at: ms('2026-01-01') },
  { id: 'm2', slot: 'mon', created_at: ms('2026-01-01') },
  { id: 't1', slot: 'tue', created_at: ms('2026-01-01') },
  { id: 'w1', slot: 'weekend', created_at: ms('2026-12-20') },
]
const none = new Set()

test('addDays crosses month and year ends', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
  assert.equal(addDays('2026-03-01', -1), '2026-02-28')
})

test('a day counts the routines of its own slot, with completions', () => {
  const h = routineHistory({ from: '2026-12-21', to: '2026-12-22', templates, completions: new Set(['m1|2026-12-21']), skips: none, dayOffs: none })
  assert.deepEqual(h, [{ date: '2026-12-21', done: 1, total: 2, off: false }, { date: '2026-12-22', done: 0, total: 1, off: false }])
})

test('Saturday and Sunday use the weekend slot', () => {
  const h = routineHistory({ from: '2026-12-26', to: '2026-12-27', templates, completions: none, skips: none, dayOffs: none })
  assert.deepEqual(h.map((d) => d.total), [1, 1])
})

test('a template does not count for days before it was created (KST)', () => {
  const h = routineHistory({ from: '2026-12-19', to: '2026-12-20', templates, completions: none, skips: none, dayOffs: none })
  assert.deepEqual(h.map((d) => d.total), [0, 1])
})

test('skips remove one routine for one date; a day off removes them all', () => {
  const h = routineHistory({ from: '2026-12-21', to: '2026-12-22', templates, completions: none, skips: new Set(['m2|2026-12-21']), dayOffs: new Set(['2026-12-22']) })
  assert.deepEqual(h, [{ date: '2026-12-21', done: 0, total: 1, off: false }, { date: '2026-12-22', done: 0, total: 0, off: true }])
})

test('streak: counts finished days, skips empty days, an open today does not break it', () => {
  const day = (date, done, total, off = false) => ({ date, done, total, off })
  const days = [day('2026-12-17', 1, 1), day('2026-12-18', 1, 1), day('2026-12-19', 0, 0, true), day('2026-12-20', 1, 1), day('2026-12-21', 0, 2)]
  assert.equal(routineStreak(days, '2026-12-21'), 3)
  assert.equal(routineStreak([...days.slice(0, 4), day('2026-12-21', 2, 2)], '2026-12-21'), 4)
  assert.equal(routineStreak([day('2026-12-19', 0, 1), day('2026-12-20', 1, 1)], '2026-12-20'), 1)
  assert.equal(routineStreak([day('2026-12-19', 1, 1), day('2026-12-20', 0, 1), day('2026-12-21', 1, 1)], '2026-12-21'), 1)
  assert.equal(routineStreak([], '2026-12-21'), 0)
})
