// The Assistant profile's Task writes (server/assistant-writes.js). The checks of the fields always run; the round trips
// (add, change, delete, undo) run against a real Postgres when TEST_DATABASE_URL is set, e.g. a throwaway container:
//   docker run -d --rm -p 55432:5432 -e POSTGRES_PASSWORD=t postgres:16
//   TEST_DATABASE_URL=postgres://postgres:t@localhost:55432/postgres node --test test/assistant-writes.test.js
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { KINDS, SCHEMA, WriteError, addItem, slotOf, deleteItem, diff, fieldsFor, listGoals, listRoutines, resultOf, routineDay, undoChange, updateItem } from '../server/assistant-writes.js'

test('fields: only the editable columns pass, trimmed and checked', () => {
  assert.deepEqual(fieldsFor('event', { title: ' Dentist ', start_date: '2026-12-26', end_date: '2026-12-26', time: '15:00', id: 'x', created_at: 1 }, { full: true }),
    { title: 'Dentist', start_date: '2026-12-26', end_date: '2026-12-26', time: '15:00' })
  assert.deepEqual(fieldsFor('todo', { due_date: null, completed: true }), { due_date: null, completed: true })
  assert.deepEqual(fieldsFor('event', { recurrence: null, time: '' }), { recurrence: null, time: null })
  assert.deepEqual(fieldsFor('goal_item', { note: '' }), { note: null })
  assert.throws(() => fieldsFor('event', { time: '25:00' }), /HH:MM/)
  assert.throws(() => fieldsFor('event', { recurrence: 'daily' }), /recurrence/)
  assert.throws(() => fieldsFor('todo', { text: '   ' }), /text is required/)
  assert.throws(() => fieldsFor('todo', { completed: 'yes' }), /true or false/)
  assert.throws(() => fieldsFor('event', { title: 'x' }, { full: true }), /start_date is required/)
  assert.throws(() => fieldsFor('routine', { slot: 'mon' }, { full: true }), /text is required/)
  assert.throws(() => fieldsFor('nope', {}), WriteError)
  assert.equal(fieldsFor('todo', { text: 'x'.repeat(400) }).text.length, 300)
})

test('result: what changed, with the earlier values, and never the event details', () => {
  const before = { id: 'e', title: 'A', start_date: '2026-12-26', end_date: '2026-12-26', time: null, recurrence: null, details: 'long' }
  const row = { ...before, time: '10:00' }
  assert.deepEqual(diff('event', before, row), ['time'])
  const r = resultOf('update', 'event', row, 'c1', before)
  assert.equal(r.updated, 'event')
  assert.equal(r.change_id, 'c1')
  assert.deepEqual(r.before, { time: null })
  assert.ok(!('details' in r))
  assert.equal(resultOf('delete', 'todo', { id: 't', text: 'x' }, 'c2').deleted, 'todo')
})

// ── Round trips on Postgres ────────────────────────────────────────────────

const url = process.env.TEST_DATABASE_URL
const db = url ? { skip: false } : { skip: 'TEST_DATABASE_URL not set' }
let pool

before(async () => {
  if (!url) return
  const pg = (await import('pg')).default
  pool = new pg.Pool({ connectionString: url })
  await pool.query(`
    DROP TABLE IF EXISTS settings, goal_items, goal_categories, goal_periods, templates, template_completions, template_skips, events, event_completions, todos, daily_additions, assistant_changes;
    CREATE TABLE templates (id TEXT PRIMARY KEY, slot TEXT NOT NULL, text TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, group_id UUID DEFAULT NULL, created_at BIGINT NOT NULL);
    CREATE TABLE daily_additions (id TEXT PRIMARY KEY, slot_date TEXT NOT NULL, text TEXT NOT NULL, completed BOOLEAN NOT NULL DEFAULT false, created_at BIGINT NOT NULL);
    CREATE TABLE template_completions (template_id TEXT NOT NULL, slot_date TEXT NOT NULL, PRIMARY KEY (template_id, slot_date));
    CREATE TABLE template_skips (template_id TEXT NOT NULL, slot_date TEXT NOT NULL, PRIMARY KEY (template_id, slot_date));
    CREATE TABLE events (id TEXT PRIMARY KEY, title TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL, time TEXT, recurrence TEXT, created_at BIGINT NOT NULL, details TEXT NOT NULL DEFAULT '');
    CREATE TABLE event_completions (event_id TEXT NOT NULL, slot_date TEXT NOT NULL, PRIMARY KEY (event_id, slot_date));
    CREATE TABLE todos (id TEXT PRIMARY KEY, text TEXT NOT NULL, completed BOOLEAN NOT NULL DEFAULT false, due_date TEXT, group_id UUID DEFAULT NULL, created_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE goal_periods (id TEXT PRIMARY KEY, year INTEGER, half INTEGER, kind TEXT NOT NULL DEFAULT 'half', created_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE goal_categories (id TEXT PRIMARY KEY, period_id TEXT NOT NULL REFERENCES goal_periods(id) ON DELETE CASCADE, name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE goal_items (id TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES goal_categories(id) ON DELETE CASCADE, text TEXT NOT NULL, completed BOOLEAN NOT NULL DEFAULT false, crossed_out BOOLEAN NOT NULL DEFAULT false, note TEXT, position INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW());
    INSERT INTO goal_periods (id, year, half) VALUES ('p1', 2026, 2);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO settings VALUES ('workWeek', 'mon-fri');
  `)
  await pool.query(SCHEMA)
})
after(async () => { await pool?.end() })

const status = async (p) => { try { await p; return 200 } catch (e) { return e.status ?? e.message } }

test('event: add, change, undo the change, delete with its completions, undo the delete', db, async () => {
  const a = await addItem(pool, 'event', { title: 'Dentist', start_date: '2026-12-26', end_date: '2026-12-26', time: '15:00', details: '## x' })
  assert.equal(a.created, 'event')
  const u = await updateItem(pool, 'event', a.id, { time: '16:00', recurrence: 'yearly' })
  assert.deepEqual(u.before, { time: '15:00', recurrence: null })
  assert.equal(await status(updateItem(pool, 'event', a.id, { end_date: '2026-12-01' })), 400) // before start
  await undoChange(pool, u.change_id)
  assert.equal(await status(undoChange(pool, u.change_id)), 409)
  let row = (await pool.query('SELECT * FROM events WHERE id = $1', [a.id])).rows[0]
  assert.equal(row.time, '15:00')
  assert.equal(row.recurrence, null)
  assert.equal(row.details, '## x')

  await pool.query("INSERT INTO event_completions VALUES ($1, '2026-12-26')", [a.id])
  const d = await deleteItem(pool, 'event', a.id)
  assert.equal(d.event_completions_removed, 1)
  assert.equal((await pool.query('SELECT 1 FROM event_completions WHERE event_id = $1', [a.id])).rowCount, 0)
  await undoChange(pool, d.change_id)
  row = (await pool.query('SELECT * FROM events WHERE id = $1', [a.id])).rows[0]
  assert.equal(row.title, 'Dentist')
  assert.equal(String(row.created_at), String((await pool.query('SELECT after FROM assistant_changes WHERE id = $1', [a.change_id])).rows[0].after.created_at))
  assert.equal((await pool.query('SELECT 1 FROM event_completions WHERE event_id = $1', [a.id])).rowCount, 1)

  // Undo of the addition is refused while it has done marks (they would go with it), then removes it
  assert.equal(await status(undoChange(pool, a.change_id)), 409)
  await pool.query('DELETE FROM event_completions WHERE event_id = $1', [a.id])
  await undoChange(pool, a.change_id)
  assert.equal((await pool.query('SELECT 1 FROM events WHERE id = $1', [a.id])).rowCount, 0)
})

test('a change edited again since is not undone', db, async () => {
  const t = await addItem(pool, 'todo', { text: 'Call bank', due_date: '2026-12-27' })
  const u = await updateItem(pool, 'todo', t.id, { text: 'Call the bank' })
  await pool.query("UPDATE todos SET text = 'owner wrote this' WHERE id = $1", [t.id])
  assert.equal(await status(undoChange(pool, u.change_id)), 409)
  const c = await updateItem(pool, 'todo', t.id, { completed: true, due_date: null })
  await undoChange(pool, c.change_id)
  const row = (await pool.query('SELECT * FROM todos WHERE id = $1', [t.id])).rows[0]
  assert.equal(row.completed, false)
  assert.equal(row.due_date, '2026-12-27')
  assert.equal(await status(updateItem(pool, 'todo', 'nope', { text: 'x' })), 404)
  assert.equal(await status(updateItem(pool, 'todo', t.id, {})), 400)
})

test('day task: the older operator body (slotDate) still adds one', db, async () => {
  const t = await addItem(pool, 'task', { slot_date: '2026-12-26', text: 'Laundry' })
  assert.equal(t.slot_date, '2026-12-26')
  const d = await deleteItem(pool, 'task', t.id)
  await undoChange(pool, d.change_id)
  assert.equal((await pool.query('SELECT completed FROM daily_additions WHERE id = $1', [t.id])).rows[0].completed, false)
  assert.equal(await status(addItem(pool, 'task', { text: 'x' })), 400)
})

test('routine: add per slot, list with ids, done and skipped for a day, OR group, delete keeps the history for undo', db, async () => {
  const r1 = await addItem(pool, 'routine', { slot: 'mon', text: 'Run' })
  const r2 = await addItem(pool, 'routine', { slot: 'mon', text: 'Swim' })
  assert.equal(await status(addItem(pool, 'routine', { slot: 'sun', text: 'x' })), 400)
  const g = '00000000-0000-0000-0000-000000000001'
  await pool.query('UPDATE templates SET group_id = $1 WHERE id = ANY($2)', [g, [r1.id, r2.id]])
  const list = await listRoutines(pool, '2026-12-28')
  assert.deepEqual(list.slots.mon.map((r) => r.text), ['Run', 'Swim'])
  assert.equal(list.slots.mon[0].or_group, g)

  const done = await routineDay(pool, r1.id, { date: '2026-12-28', done: true })
  assert.deepEqual(done.before, { done: false, skipped: false })
  assert.equal((await pool.query("SELECT 1 FROM template_completions WHERE slot_date = '2026-12-28'")).rowCount, 2) // the group too
  await undoChange(pool, done.change_id)
  assert.equal((await pool.query("SELECT 1 FROM template_completions WHERE slot_date = '2026-12-28'")).rowCount, 0)

  const skip = await routineDay(pool, r1.id, { date: '2026-12-28', skipped: true })
  assert.equal((await listRoutines(pool, '2026-12-28')).slots.mon[0].skipped, true)
  await undoChange(pool, skip.change_id)
  assert.equal((await listRoutines(pool, '2026-12-28')).slots.mon[0].skipped, false)

  await pool.query("INSERT INTO template_completions VALUES ($1, '2026-12-21'), ($1, '2026-12-14')", [r1.id])
  const ren = await updateItem(pool, 'routine', r1.id, { text: 'Run 5 km' })
  assert.deepEqual(ren.before, { text: 'Run' })
  const del = await deleteItem(pool, 'routine', r1.id)
  assert.equal(del.template_completions_removed, 2)
  await undoChange(pool, del.change_id)
  const back = (await pool.query('SELECT * FROM templates WHERE id = $1', [r1.id])).rows[0]
  assert.equal(back.text, 'Run 5 km')
  assert.equal(back.group_id, g)
  assert.equal((await pool.query('SELECT 1 FROM template_completions WHERE template_id = $1', [r1.id])).rowCount, 2)
})

test('goals: category and items, delete a category with its items and restore both', db, async () => {
  const c = await addItem(pool, 'goal_category', { period_id: 'p1', name: 'Health' })
  assert.equal(await status(addItem(pool, 'goal_category', { period_id: 'nope', name: 'x' })), 404)
  const i = await addItem(pool, 'goal_item', { category_id: c.id, text: 'Run a half marathon', note: 'spring' })
  const u = await updateItem(pool, 'goal_item', i.id, { completed: true })
  assert.deepEqual(u.before, { completed: false })
  const tree = await listGoals(pool)
  assert.equal(tree.periods[0].categories[0].items[0].note, 'spring')
  // undoing the category's addition is refused while it has goals
  assert.equal(await status(undoChange(pool, c.change_id)), 409)
  const d = await deleteItem(pool, 'goal_category', c.id)
  assert.equal(d.goal_items_removed, 1)
  assert.equal((await pool.query('SELECT 1 FROM goal_items WHERE id = $1', [i.id])).rowCount, 0)
  await undoChange(pool, d.change_id)
  const item = (await pool.query('SELECT * FROM goal_items WHERE id = $1', [i.id])).rows[0]
  assert.equal(item.completed, true)
  // a deleted item whose category is gone cannot come back
  const di = await deleteItem(pool, 'goal_item', i.id)
  await pool.query('DELETE FROM goal_categories WHERE id = $1', [c.id])
  assert.equal(await status(undoChange(pool, di.change_id)), 409)
})

test('slots: the weekday picks the slot, and the weekend keeps its data under its first day', () => {
  assert.deepEqual(slotOf('2026-12-28'), { slot: 'mon', slotDate: '2026-12-28' })
  assert.deepEqual(slotOf('2026-12-26'), { slot: 'weekend', slotDate: '2026-12-26' }) // Saturday
  assert.deepEqual(slotOf('2026-12-27'), { slot: 'weekend', slotDate: '2026-12-26' }) // Sunday
  assert.deepEqual(slotOf('2026-12-28', 'tue-sat'), { slot: 'weekend', slotDate: '2026-12-27' }) // Sun/Mon
  assert.deepEqual(slotOf('2026-12-26', 'tue-sat'), { slot: 'mon', slotDate: '2026-12-26' }) // Saturday is the "mon" slot
  assert.deepEqual(slotOf('2027-01-01', 'sun-thu'), { slot: 'weekend', slotDate: '2027-01-01' })
})

test('routine_day: a routine of another weekday is refused, Sunday writes under Saturday, a later edit blocks undo', db, async () => {
  const w = await addItem(pool, 'routine', { slot: 'weekend', text: 'Long run' })
  assert.equal(await status(routineDay(pool, w.id, { date: '2026-12-28', done: true })), 400) // Monday
  const sun = await routineDay(pool, w.id, { date: '2026-12-27', done: true })
  assert.equal(sun.date, '2026-12-26')
  assert.equal((await listRoutines(pool, '2026-12-27')).slots.weekend.find((r) => r.id === w.id).done, true)
  // the owner hides it afterwards: undoing the done mark is refused instead of dropping the hide
  await pool.query("INSERT INTO template_skips VALUES ($1, '2026-12-26')", [w.id])
  assert.equal(await status(undoChange(pool, sun.change_id)), 409)
  // a done-only change leaves the skip alone on undo
  await pool.query("DELETE FROM template_skips WHERE template_id = $1", [w.id])
  await pool.query("DELETE FROM template_completions WHERE template_id = $1", [w.id])
  await pool.query("INSERT INTO template_skips VALUES ($1, '2026-12-19')", [w.id])
  const sat = await routineDay(pool, w.id, { date: '2026-12-19', done: true })
  await undoChange(pool, sat.change_id)
  assert.equal((await pool.query("SELECT 1 FROM template_skips WHERE template_id = $1 AND slot_date = '2026-12-19'", [w.id])).rowCount, 1)
  // undoing the addition is refused now that it has a history
  assert.equal(await status(undoChange(pool, w.change_id)), 409)
})

test('every kind names a real table', () => {
  assert.deepEqual(Object.keys(KINDS).sort(), ['event', 'goal_category', 'goal_item', 'routine', 'task', 'todo'])
})
