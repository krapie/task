// What the Assistant profile may change in the Task app (docs/assistant.md, "Tools of the Assistant profile").
// Add, change and delete events, todos, day tasks, routines and goals. Every change keeps a row in assistant_changes
// with the state before it, so the card in the chat can undo it (an addition is removed, a change is put back,
// a deletion is restored with the same id and the rows that belonged to it: completions, skips, goal items).
// The operator calls the /internal routes (bearer PERSONAL_TOKEN); the owner's Undo uses the step-up route.

import { randomUUID } from 'crypto'

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
export const SLOTS = ['mon', 'tue', 'wed', 'thu', 'fri', 'weekend']
export const RECURRENCES = ['weekly', 'monthly', 'yearly']
export const DETAILS_MAX = 10_000
export const KEEP_DAYS = 30

// Per kind: the table, the columns the assistant may change, the label column, and the rows that belong to one entity
// (deleted with it and restored with it).
export const KINDS = {
  event: { table: 'events', edit: ['title', 'start_date', 'end_date', 'time', 'recurrence', 'details'], label: 'title', children: [['event_completions', 'event_id']] },
  todo: { table: 'todos', edit: ['text', 'completed', 'due_date'], label: 'text', children: [] },
  task: { table: 'daily_additions', edit: ['text', 'completed'], label: 'text', children: [] },
  routine: { table: 'templates', edit: ['text'], label: 'text', children: [['template_completions', 'template_id'], ['template_skips', 'template_id']] },
  goal_category: { table: 'goal_categories', edit: ['name'], label: 'name', children: [['goal_items', 'category_id']] },
  goal_item: { table: 'goal_items', edit: ['text', 'completed', 'crossed_out', 'note'], label: 'text', children: [] },
}

// Which routine slot a calendar date belongs to, and the date its data is kept under: a slot that spans two days (the
// weekend) keeps its completions, skips and day tasks under its first day, as the daily board does (src/lib/slots.ts).
const DAY_TO_SLOT = {
  'mon-fri': ['weekend', 'mon', 'tue', 'wed', 'thu', 'fri', 'weekend'],
  'tue-sat': ['weekend', 'weekend', 'tue', 'wed', 'thu', 'fri', 'mon'],
  'sun-thu': ['mon', 'tue', 'wed', 'thu', 'fri', 'weekend', 'weekend'],
}
export function slotOf(date, workWeek = 'mon-fri') {
  const map = DAY_TO_SLOT[workWeek] ?? DAY_TO_SLOT['mon-fri']
  const [y, m, d] = date.split('-').map(Number)
  const at = (back) => new Date(Date.UTC(y, m - 1, d - back))
  const slot = map[at(0).getUTCDay()]
  let back = 0
  while (back < 6 && map[at(back + 1).getUTCDay()] === slot) back++
  return { slot, slotDate: at(back).toISOString().slice(0, 10) }
}
async function workWeekOf(c) {
  return (await c.query("SELECT value FROM settings WHERE key = 'workWeek'")).rows[0]?.value ?? 'mon-fri'
}

export class WriteError extends Error {
  constructor(status, message) { super(message); this.status = status }
}
const bad = (m) => new WriteError(400, m)

const str = (v, name, max, { empty = false } = {}) => {
  if (typeof v !== 'string') throw bad(`${name} must be a string`)
  const t = v.trim()
  if (!t && !empty) throw bad(`${name} is required`)
  return t.slice(0, max)
}
const bool = (v, name) => {
  if (typeof v !== 'boolean') throw bad(`${name} must be true or false`)
  return v
}
const day = (v, name) => {
  if (typeof v !== 'string' || !DATE_RE.test(v)) throw bad(`${name} must be YYYY-MM-DD`)
  return v
}

// The fields of a change, checked and trimmed. Only the columns of `edit` pass; null clears an optional one.
// `full` (an addition) requires the fields a new row needs.
export function fieldsFor(kind, body, { full = false } = {}) {
  const k = KINDS[kind]
  if (!k) throw bad(`unknown kind ${kind}`)
  const b = body ?? {}
  const out = {}
  const has = (f) => Object.prototype.hasOwnProperty.call(b, f) && b[f] !== undefined
  for (const f of k.edit) {
    if (!has(f)) continue
    const v = b[f]
    if (f === 'title') out.title = str(v, 'title', 200)
    else if (f === 'text') out.text = str(v, 'text', 300)
    else if (f === 'name') out.name = str(v, 'name', 120)
    else if (f === 'start_date' || f === 'end_date') out[f] = day(v, f)
    else if (f === 'due_date') out.due_date = v === null || v === '' ? null : day(v, 'due_date')
    else if (f === 'time') {
      if (v !== null && v !== '' && (typeof v !== 'string' || !TIME_RE.test(v))) throw bad('time must be HH:MM')
      out.time = v || null
    } else if (f === 'recurrence') {
      if (v !== null && v !== '' && !RECURRENCES.includes(v)) throw bad(`recurrence must be one of ${RECURRENCES.join(', ')} or null`)
      out.recurrence = v || null
    } else if (f === 'details') {
      if (typeof v !== 'string') throw bad('details must be a string')
      if (v.length > DETAILS_MAX) throw bad(`details is longer than ${DETAILS_MAX} characters`)
      out.details = v
    } else if (f === 'note') out.note = v === null ? null : str(v, 'note', 2000, { empty: true }) || null
    else out[f] = bool(v, f)
  }
  if (full) {
    const need = { event: ['title', 'start_date', 'end_date'], todo: ['text'], task: ['text'], routine: ['text'], goal_category: ['name'], goal_item: ['text'] }[kind]
    for (const f of need) if (out[f] === undefined) throw bad(`${f} is required`)
  }
  return out
}

// A whole row after a change must still hold together.
export function checkRow(kind, row) {
  if (kind === 'event' && row.end_date < row.start_date) throw bad('end_date before start_date')
}

// The fields of `edit` that differ between two rows (used to show what changed and to refuse an undo after a later edit).
export function diff(kind, a, b) {
  return KINDS[kind].edit.filter((f) => (a?.[f] ?? null) !== (b?.[f] ?? null))
}

// What a tool call returns: the row's own fields, what it was before (a change), and the id the card undoes with.
export function resultOf(op, kind, row, changeId, before) {
  const key = op === 'add' ? 'created' : op === 'delete' ? 'deleted' : 'updated'
  const out = { [key]: kind, change_id: changeId, ...pick(kind, row) }
  if (before) out.before = Object.fromEntries(diff(kind, before, row).map((f) => [f, before[f] ?? null]))
  return out
}
function pick(kind, row) {
  const keep = ['id', ...KINDS[kind].edit, 'slot', 'slot_date', 'category_id', 'period_id']
  return Object.fromEntries(keep.filter((f) => row && f in row && f !== 'details').map((f) => [f, row[f]]))
}

// ── Database side ──────────────────────────────────────────────────────────

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS assistant_changes (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    op TEXT NOT NULL,
    target_id TEXT NOT NULL,
    before JSONB,
    after JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    undone_at TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS assistant_changes_created ON assistant_changes (created_at);
`

async function tx(pool, fn) {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const out = await fn(c)
    await c.query('COMMIT')
    return out
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    c.release()
  }
}

async function rowOf(c, kind, id, lock = false) {
  const { rows } = await c.query(`SELECT * FROM ${KINDS[kind].table} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])
  return rows[0] ?? null
}

// The row and everything that belongs to it, as stored (for a deletion and its undo).
async function snapshot(c, kind, id) {
  const row = await rowOf(c, kind, id, true)
  if (!row) return null
  const children = {}
  for (const [table, col] of KINDS[kind].children) children[table] = (await c.query(`SELECT * FROM ${table} WHERE ${col} = $1`, [id])).rows
  return { row, children }
}

async function record(c, kind, op, targetId, before, after) {
  const id = randomUUID()
  await c.query('INSERT INTO assistant_changes (id, kind, op, target_id, before, after) VALUES ($1,$2,$3,$4,$5,$6)', [id, kind, op, targetId, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null])
  return id
}

const insertJson = (c, table, row) => c.query(`INSERT INTO ${table} SELECT * FROM jsonb_populate_record(NULL::${table}, $1) ON CONFLICT DO NOTHING`, [JSON.stringify(row)])

async function removeWithChildren(c, kind, id) {
  for (const [table, col] of KINDS[kind].children) await c.query(`DELETE FROM ${table} WHERE ${col} = $1`, [id])
  await c.query(`DELETE FROM ${KINDS[kind].table} WHERE id = $1`, [id])
}

// A new row: the columns a fresh row needs that the assistant does not choose (position, created_at).
async function insertNew(c, kind, f, body) {
  const id = randomUUID()
  const now = Date.now()
  if (kind === 'event') {
    checkRow('event', f)
    await c.query('INSERT INTO events (id, title, start_date, end_date, time, recurrence, details, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, f.title, f.start_date, f.end_date, f.time ?? null, f.recurrence ?? null, f.details ?? '', now])
  } else if (kind === 'todo') {
    await c.query('INSERT INTO todos (id, text, due_date, completed) VALUES ($1,$2,$3,$4)', [id, f.text, f.due_date ?? null, f.completed ?? false])
  } else if (kind === 'task') {
    const slotDate = slotOf(day(body?.slot_date, 'slot_date'), await workWeekOf(c)).slotDate
    await c.query('INSERT INTO daily_additions (id, slot_date, text, completed, created_at) VALUES ($1,$2,$3,$4,$5)', [id, slotDate, f.text, f.completed ?? false, now])
  } else if (kind === 'routine') {
    const slot = body?.slot
    if (!SLOTS.includes(slot)) throw bad(`slot must be one of ${SLOTS.join(', ')}`)
    const { rows: [{ m }] } = await c.query('SELECT MAX(position) AS m FROM templates WHERE slot = $1', [slot])
    await c.query('INSERT INTO templates (id, slot, text, position, created_at) VALUES ($1,$2,$3,$4,$5)', [id, slot, f.text, (m ?? -1) + 1, now])
  } else if (kind === 'goal_category') {
    const periodId = str(body?.period_id ?? '', 'period_id', 64)
    if (!(await c.query('SELECT 1 FROM goal_periods WHERE id = $1', [periodId])).rowCount) throw new WriteError(404, 'goal period not found')
    const { rows: [{ p }] } = await c.query('SELECT COALESCE(MAX(position),0)+1 AS p FROM goal_categories WHERE period_id = $1', [periodId])
    await c.query('INSERT INTO goal_categories (id, period_id, name, position) VALUES ($1,$2,$3,$4)', [id, periodId, f.name, p])
  } else if (kind === 'goal_item') {
    const categoryId = str(body?.category_id ?? '', 'category_id', 64)
    if (!(await c.query('SELECT 1 FROM goal_categories WHERE id = $1', [categoryId])).rowCount) throw new WriteError(404, 'goal category not found')
    const { rows: [{ p }] } = await c.query('SELECT COALESCE(MAX(position),0)+1 AS p FROM goal_items WHERE category_id = $1', [categoryId])
    await c.query('INSERT INTO goal_items (id, category_id, text, note, completed, crossed_out, position) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, categoryId, f.text, f.note ?? null, f.completed ?? false, f.crossed_out ?? false, p])
  }
  return id
}

export async function addItem(pool, kind, body) {
  const f = fieldsFor(kind, body, { full: true })
  return tx(pool, async (c) => {
    const id = await insertNew(c, kind, f, body)
    const row = await rowOf(c, kind, id)
    const changeId = await record(c, kind, 'add', id, null, row)
    return resultOf('add', kind, row, changeId)
  })
}

export async function updateItem(pool, kind, id, body) {
  const f = fieldsFor(kind, body)
  if (!Object.keys(f).length) throw bad(`nothing to change: give one of ${KINDS[kind].edit.join(', ')}`)
  return tx(pool, async (c) => {
    const before = await rowOf(c, kind, id, true)
    if (!before) throw new WriteError(404, `${kind.replace('_', ' ')} not found`)
    const merged = { ...before, ...f }
    checkRow(kind, merged)
    const cols = Object.keys(f)
    await c.query(`UPDATE ${KINDS[kind].table} SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...cols.map((k) => f[k])])
    const row = await rowOf(c, kind, id)
    const changeId = await record(c, kind, 'update', id, before, row)
    return resultOf('update', kind, row, changeId, before)
  })
}

export async function deleteItem(pool, kind, id) {
  if (!KINDS[kind]) throw bad(`unknown kind ${kind}`)
  return tx(pool, async (c) => {
    const snap = await snapshot(c, kind, id)
    if (!snap) throw new WriteError(404, `${kind.replace('_', ' ')} not found`)
    await removeWithChildren(c, kind, id)
    const changeId = await record(c, kind, 'delete', id, snap, null)
    const res = resultOf('delete', kind, snap.row, changeId)
    for (const [table] of KINDS[kind].children) if (snap.children[table].length) res[`${table}_removed`] = snap.children[table].length
    return res
  })
}

// One routine on one day: done or not, hidden for that day or not. Done is passed on to the other routines of its OR group,
// as the daily board does; undo takes back only the completions this call added.
export async function routineDay(pool, id, body) {
  const asked = day(body?.date, 'date')
  const done = body?.done === undefined ? undefined : bool(body.done, 'done')
  const skipped = body?.skipped === undefined ? undefined : bool(body.skipped, 'skipped')
  if (done === undefined && skipped === undefined) throw bad('give done or skipped')
  return tx(pool, async (c) => {
    const t = await rowOf(c, 'routine', id, true)
    if (!t) throw new WriteError(404, 'routine not found')
    const { slot, slotDate: date } = slotOf(asked, await workWeekOf(c))
    if (slot !== t.slot) throw bad(`"${t.text}" is a ${t.slot} routine, and ${asked} is a ${slot} day: pick the routine of that day from routines_list`)
    const members = t.group_id ? (await c.query('SELECT id FROM templates WHERE group_id = $1', [t.group_id])).rows.map((r) => r.id) : [id]
    const doneNow = new Set((await c.query('SELECT template_id FROM template_completions WHERE slot_date = $1 AND template_id = ANY($2)', [date, members])).rows.map((r) => r.template_id))
    const wasSkipped = (await c.query('SELECT 1 FROM template_skips WHERE template_id = $1 AND slot_date = $2', [id, date])).rowCount > 0
    const before = { date, done: doneNow.has(id), skipped: wasSkipped }
    const added = []
    const removed = []
    if (done === true) {
      for (const m of members) if (!doneNow.has(m)) { await c.query('INSERT INTO template_completions VALUES ($1, $2) ON CONFLICT DO NOTHING', [m, date]); added.push(m) }
    } else if (done === false && doneNow.has(id)) {
      await c.query('DELETE FROM template_completions WHERE template_id = $1 AND slot_date = $2', [id, date])
      removed.push(id)
    }
    if (skipped === true) await c.query('INSERT INTO template_skips VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, date])
    else if (skipped === false) await c.query('DELETE FROM template_skips WHERE template_id = $1 AND slot_date = $2', [id, date])
    const after = { date, done: done ?? before.done, skipped: skipped ?? before.skipped, added, removed, skip_changed: skipped !== undefined && skipped !== before.skipped }
    const changeId = await record(c, 'routine_day', 'update', id, before, after)
    return { updated: 'routine_day', change_id: changeId, id, text: t.text, slot: t.slot, date, done: after.done, skipped: after.skipped, before: { done: before.done, skipped: before.skipped } }
  })
}

// Put a change back. Refused (409) when it was undone already, when the row was changed again since, or when a deleted
// row's id is taken again or its parent is gone.
export async function undoChange(pool, changeId) {
  return tx(pool, async (c) => {
    const ch = (await c.query('SELECT * FROM assistant_changes WHERE id = $1 FOR UPDATE', [changeId])).rows[0]
    if (!ch) throw new WriteError(404, 'change not found')
    if (ch.undone_at) throw new WriteError(409, 'already undone')
    const { kind, op, target_id: id, before, after } = ch
    if (kind === 'routine_day') {
      if (!(await rowOf(c, 'routine', id))) throw new WriteError(409, 'the routine is gone')
      const doneNow = (await c.query('SELECT 1 FROM template_completions WHERE template_id = $1 AND slot_date = $2', [id, after.date])).rowCount > 0
      const skippedNow = (await c.query('SELECT 1 FROM template_skips WHERE template_id = $1 AND slot_date = $2', [id, after.date])).rowCount > 0
      if (doneNow !== after.done || skippedNow !== after.skipped) throw new WriteError(409, 'it was changed again since: undo by hand')
      for (const m of after.added ?? []) await c.query('DELETE FROM template_completions WHERE template_id = $1 AND slot_date = $2', [m, after.date])
      for (const m of after.removed ?? []) await c.query('INSERT INTO template_completions VALUES ($1, $2) ON CONFLICT DO NOTHING', [m, after.date])
      // Older rows have no skip_changed: compare the two states.
      if (after.skip_changed ?? before.skipped !== after.skipped) {
        if (before.skipped) await c.query('INSERT INTO template_skips VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, before.date])
        else await c.query('DELETE FROM template_skips WHERE template_id = $1 AND slot_date = $2', [id, before.date])
      }
    } else if (op === 'add') {
      if (!(await rowOf(c, kind, id, true))) throw new WriteError(409, 'it was deleted already')
      // Undoing an addition must not take what was recorded on it since (done days, done marks, goals).
      for (const [table, col] of KINDS[kind].children) {
        if ((await c.query(`SELECT 1 FROM ${table} WHERE ${col} = $1 LIMIT 1`, [id])).rowCount) throw new WriteError(409, kind === 'goal_category' ? 'the category has goals now: delete them first' : 'it has a history now (done days or marks): delete it instead')
      }
      await removeWithChildren(c, kind, id)
    } else if (op === 'update') {
      const cur = await rowOf(c, kind, id, true)
      if (!cur) throw new WriteError(409, 'it was deleted since')
      if (diff(kind, cur, after).length) throw new WriteError(409, 'it was changed again since: undo by hand')
      const cols = KINDS[kind].edit
      await c.query(`UPDATE ${KINDS[kind].table} t SET ${cols.map((k) => `${k} = r.${k}`).join(', ')} FROM jsonb_populate_record(NULL::${KINDS[kind].table}, $2) r WHERE t.id = $1`, [id, JSON.stringify(before)])
    } else if (op === 'delete') {
      if (await rowOf(c, kind, id)) throw new WriteError(409, 'an item with this id exists again')
      try {
        await insertJson(c, KINDS[kind].table, before.row)
      } catch (err) {
        if (err.code === '23503') throw new WriteError(409, kind === 'goal_item' ? 'its goal category is gone' : 'its parent is gone')
        throw err
      }
      for (const [table] of KINDS[kind].children) for (const r of before.children?.[table] ?? []) await insertJson(c, table, r)
    }
    await c.query('UPDATE assistant_changes SET undone_at = NOW() WHERE id = $1', [changeId])
    return { undone: true, kind, op, id }
  })
}
export async function pruneChanges(pool) {
  await pool.query(`DELETE FROM assistant_changes WHERE created_at < NOW() - INTERVAL '${KEEP_DAYS} days'`)
}

// ── Reads with ids ─────────────────────────────────────────────────────────

export async function listRoutines(pool, date) {
  const { rows } = await pool.query('SELECT id, slot, text, position, group_id FROM templates ORDER BY slot, position')
  const out = { slots: Object.fromEntries(SLOTS.map((s) => [s, []])) }
  let done = new Set()
  let skipped = new Set()
  if (date) {
    const asked = day(date, 'date')
    date = slotOf(asked, await workWeekOf(pool)).slotDate
    out.today_slot = slotOf(asked, await workWeekOf(pool)).slot
    done = new Set((await pool.query('SELECT template_id FROM template_completions WHERE slot_date = $1', [date])).rows.map((r) => r.template_id))
    skipped = new Set((await pool.query('SELECT template_id FROM template_skips WHERE slot_date = $1', [date])).rows.map((r) => r.template_id))
    out.date = date
  }
  for (const r of rows) {
    if (!out.slots[r.slot]) continue
    const item = { id: r.id, text: r.text, ...(r.group_id ? { or_group: r.group_id } : {}) }
    if (date) Object.assign(item, { done: done.has(r.id), skipped: skipped.has(r.id) })
    out.slots[r.slot].push(item)
  }
  return out
}

export async function listGoals(pool) {
  const periods = (await pool.query('SELECT id, kind, year, half FROM goal_periods ORDER BY kind, year DESC NULLS LAST, half DESC NULLS LAST')).rows
  const cats = (await pool.query('SELECT id, period_id, name FROM goal_categories ORDER BY position, created_at')).rows
  const items = (await pool.query('SELECT id, category_id, text, completed, crossed_out, note FROM goal_items ORDER BY position, created_at')).rows
  return {
    periods: periods.map((p) => ({
      ...p,
      categories: cats.filter((c) => c.period_id === p.id).map((c) => ({
        id: c.id,
        name: c.name,
        items: items.filter((i) => i.category_id === c.id).map(({ category_id: _c, note, ...i }) => (note ? { ...i, note } : i)),
      })),
    })),
  }
}

// ── Routes ─────────────────────────────────────────────────────────────────

const PATH_KIND = { events: 'event', todos: 'todo', additions: 'task', routines: 'routine', 'goal-categories': 'goal_category', 'goal-items': 'goal_item' }

export function registerAssistantWrites(app, { pool, audit, operatorAuth, undoAuth }) {
  const run = (fn) => async (req, res) => {
    try {
      res.json(await fn(req))
    } catch (err) {
      if (err instanceof WriteError) return res.status(err.status).json({ error: err.message })
      console.error('assistant write failed:', err)
      res.status(500).json({ error: 'Internal error' })
    }
  }
  const kindOf = (req) => PATH_KIND[req.params.what]
  // Only these path names: the other /internal/assistant routes (browser sites, reservations) stay theirs.
  const what = `:what(${Object.keys(PATH_KIND).join('|')})`

  app.get('/internal/assistant/routines', operatorAuth, run((req) => listRoutines(pool, req.query.date || undefined)))
  app.get('/internal/assistant/goals', operatorAuth, run(() => listGoals(pool)))

  // The older operator sent `slotDate` for a day task.
  app.post(`/internal/assistant/${what}`, operatorAuth, run(async (req) => {
    const kind = kindOf(req)
    const body = kind === 'task' ? { ...req.body, slot_date: req.body?.slot_date ?? req.body?.slotDate } : req.body
    const out = await addItem(pool, kind, body)
    await audit(`assistant_${kind}_add:${out.id}`, req)
    return out
  }))
  // PUT kept for the older operator's event_update; both take only the fields to change.
  const update = run(async (req) => {
    const kind = kindOf(req)
    const out = await updateItem(pool, kind, req.params.id, req.body)
    await audit(`assistant_${kind}_update:${req.params.id}`, req)
    return out
  })
  app.patch(`/internal/assistant/${what}/:id`, operatorAuth, update)
  app.put(`/internal/assistant/${what}/:id`, operatorAuth, update)
  app.delete(`/internal/assistant/${what}/:id`, operatorAuth, run(async (req) => {
    const kind = kindOf(req)
    const out = await deleteItem(pool, kind, req.params.id)
    await audit(`assistant_${kind}_delete:${req.params.id}`, req)
    return out
  }))
  app.post('/internal/assistant/routines/:id/day', operatorAuth, run(async (req) => {
    const out = await routineDay(pool, req.params.id, req.body)
    await audit(`assistant_routine_day:${req.params.id}`, req)
    return out
  }))

  // Undo of an Assistant change: the owner's session is enough, like the Task app's own routes (the change is in it).
  app.post('/api/assistant/changes/:id/undo', undoAuth, run(async (req) => {
    const out = await undoChange(pool, req.params.id)
    await audit(`assistant_undo_${out.kind}_${out.op}:${out.id}`, req)
    return out
  }))
}
