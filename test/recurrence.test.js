import { test } from 'node:test'
import assert from 'node:assert/strict'
import { occursOn } from '../server/recurrence.js'

const ev = (start_date, recurrence, end_date = start_date) => ({ start_date, end_date, recurrence })

test('a one-off event covers its days only', () => {
  assert.ok(occursOn(ev('2026-12-01', null, '2026-12-03'), '2026-12-02'))
  assert.ok(!occursOn(ev('2026-12-01', null), '2027-12-01'))
})

test('yearly events come back in later years', () => {
  assert.ok(occursOn(ev('2026-03-10', 'yearly'), '2027-03-10'))
  assert.ok(!occursOn(ev('2026-03-10', 'yearly'), '2027-03-11'))
  assert.ok(!occursOn(ev('2026-03-10', 'yearly'), '2025-03-10'))
  assert.ok(occursOn(ev('2026-12-30', 'yearly', '2027-01-02'), '2028-01-01'))
})

test('monthly and weekly events', () => {
  assert.ok(occursOn(ev('2026-11-05', 'monthly'), '2027-02-05'))
  assert.ok(!occursOn(ev('2026-01-31', 'monthly'), '2026-02-28'))
  assert.ok(occursOn(ev('2026-11-23', 'weekly'), '2026-12-07'))
  assert.ok(!occursOn(ev('2026-12-07', 'weekly'), '2026-11-30'))
})
