import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DigestError, askModel, buildPrompt, inputHash, isDue, latestSlot, parseDigest, runDigest, selectItems, startDigestScheduler, MAX_INPUT, PER_CATEGORY } from '../server/news-digest.js'

const NOW = Date.parse('2026-12-24T03:30:00Z') // 12:30 KST
const iso = (minAgo) => new Date(NOW - minAgo * 60_000).toISOString()
let seq = 0
// Stories alternate over four publishers, as the real feeds do.
const story = (n, category, minAgo, extra = {}) => ({ title: `Story ${n}`, link: `https://e.test/${n}`, published: iso(minAgo), source: 'S', source_id: `s${seq++ % 4}`, category, preview: null, ...extra })

test('selectItems keeps the last day, drops Show GN posts, caps each category and the total', () => {
  const items = [
    story(1, 'korea', 10), story(2, 'korea', 25 * 60), story(3, 'tech', 30, { title: 'Show GN: my project' }),
    story(4, 'tech', 20), { ...story(5, 'tech', 5), published: new Date(NOW + 5 * 3_600_000).toISOString() },
  ]
  assert.deepEqual(selectItems(items, NOW).map((i) => i.link), ['https://e.test/1', 'https://e.test/4']) // newest first; old, Show GN and future dropped
  const many = Array.from({ length: 100 }, (_, i) => story(i, ['korea', 'finance', 'tech', 'world'][i % 4], i + 1))
  const picked = selectItems(many, NOW)
  assert.equal(picked.length, MAX_INPUT)
  for (const c of ['korea', 'finance', 'tech', 'world']) assert.ok(picked.filter((i) => i.category === c).length <= PER_CATEGORY)
  assert.ok(picked.every((x, i) => i === 0 || new Date(picked[i - 1].published) >= new Date(x.published)), 'newest first')
})

test('buildPrompt numbers from 1 and adds the start of the text', () => {
  const p = buildPrompt([story(1, 'finance', 5, { preview: '<p>코스피가 올랐다</p>' }), story(2, 'tech', 9)])
  const [a, b] = p.split('\n')
  assert.equal(a, '1. [finance] S: Story 1 — 코스피가 올랐다')
  assert.equal(b, '2. [tech] S: Story 2')
})

test('inputHash does not depend on order, and changes with the set', () => {
  const a = [story(1, 'korea', 1), story(2, 'korea', 2)]
  assert.equal(inputHash(a), inputHash([...a].reverse()))
  assert.notEqual(inputHash(a), inputHash([a[0]]))
})

test('parseDigest maps numbers to stories and refuses what is out of shape', () => {
  const items = [story(1, 'korea', 1), story(2, 'finance', 2), story(3, 'tech', 3)]
  const ok = parseDigest({
    brief: [{ category: 'korea', text: ' 여야가 합의했습니다. ' }, { category: 'finance', text: '증시가 올랐습니다.' }, { category: 'world', text: '유가가 내렸습니다.' }, { category: 'tech', text: '새 모델이 나왔습니다.' }],
    important: [{ id: 2, why: '증시' }, { id: 2, why: '또' }, { id: 9, why: '없는 번호' }, { id: 1, why: '예산' }, { id: 3, why: '기술' }, { id: 4, why: '넷째' }],
  }, items)
  assert.deepEqual(ok.brief.slice(0, 2), [{ category: 'Korea', text: '여야가 합의했습니다.' }, { category: 'Finance', text: '증시가 올랐습니다.' }])
  assert.equal(ok.brief.length, 4)
  assert.deepEqual(ok.important.map((x) => x.link), ['https://e.test/2', 'https://e.test/1', 'https://e.test/3'])
  assert.equal(ok.important[0].title, 'Story 2')
  const four = Array.from({ length: 4 }, () => ({ category: 'korea', text: 'x' }))
  assert.throws(() => parseDigest({ brief: [{ category: 'sports', text: 'x' }, ...four.slice(1)], important: [{ id: 1, why: 'y' }] }, items), DigestError)
  assert.throws(() => parseDigest({ brief: four.slice(0, 3), important: [{ id: 1, why: 'y' }] }, items), /3 lines, not 4/)
  assert.throws(() => parseDigest({ brief: four, important: [{ id: 7, why: 'y' }] }, items), /no valid story/)
  assert.throws(() => parseDigest({ brief: four, important: [{ id: 1, why: 'y' }] }, [{ ...items[0], link: 'javascript:alert(1)' }]), /no valid story/)
  assert.throws(() => parseDigest({ brief: 'x', important: [] }, items), DigestError)
  assert.throws(() => parseDigest(null, items), DigestError)
  const long = parseDigest({ brief: Array.from({ length: 6 }, () => ({ category: 'korea', text: 'x' })), important: [{ id: 1, why: 'y' }] }, items)
  assert.equal(long.brief.length, 4)
})

test('latestSlot is 07:00, 12:00 or 18:00 KST, whichever began last', () => {
  const at = (z) => new Date(latestSlot(Date.parse(z))).toISOString()
  assert.equal(at('2026-12-24T03:30:00Z'), '2026-12-24T03:00:00.000Z') // 12:30 KST -> 12:00
  assert.equal(at('2026-12-23T22:00:00Z'), '2026-12-23T22:00:00.000Z') // 07:00 KST sharp
  assert.equal(at('2026-12-23T21:59:00Z'), '2026-12-23T09:00:00.000Z') // 06:59 KST -> yesterday's 18:00
  assert.equal(at('2026-12-24T09:00:00Z'), '2026-12-24T09:00:00.000Z') // 18:00 KST
  assert.equal(at('2026-12-24T14:59:59Z'), '2026-12-24T09:00:00.000Z') // 23:59 KST
})

test('isDue: none yet, before the slot, since the slot', () => {
  assert.equal(isDue(null, NOW), true)
  assert.equal(isDue('2026-12-24T02:59:00Z', NOW), true)
  assert.equal(isDue('2026-12-24T03:01:00Z', NOW), false)
})

// A database that holds the digest rows in memory and answers the queries runDigest sends.
function fakeDb(initial = []) {
  const rows = [...initial]
  let lockHeld = false
  const q = async (sql, params = []) => {
    if (sql.includes('pg_try_advisory_lock')) { const ok = !lockHeld; lockHeld = true; return { rows: [{ ok }] } }
    if (sql.includes('pg_advisory_unlock')) { lockHeld = false; return { rows: [] } }
    if (sql.startsWith('SELECT id, generated_at')) return { rows: rows.length ? [rows[rows.length - 1]] : [] }
    if (sql.startsWith('UPDATE news_digest')) { rows.find((r) => r.id === params[0]).generated_at = params[1]; return { rows: [] } }
    if (sql.startsWith('INSERT INTO news_digest')) { rows.push({ id: rows.length + 1, generated_at: params[0], input_hash: params[2], digest: JSON.parse(params[4]) }); return { rows: [] } }
    if (sql.startsWith('DELETE FROM news_digest')) return { rows: [] }
    throw new Error(`unexpected query ${sql}`)
  }
  return { rows, hold: () => { lockHeld = true }, connect: async () => ({ query: q, release() {} }), query: q }
}
const answer = () => async () => ({ brief: Array.from({ length: 4 }, () => ({ category: 'korea', text: '요약' })), important: [{ id: 1, why: '이유' }] })
const feed = () => Array.from({ length: 8 }, (_, i) => story(i, 'korea', i + 1))

test('runDigest: generates, then is fresh in the same slot, generates for new stories, renews for the same ones', async () => {
  const db = fakeDb()
  let calls = 0
  const ask = async (p) => { calls++; return answer()(p) }
  assert.equal(await runDigest({ db, now: () => NOW, loadItems: async () => feed(), ask }), 'generated')
  assert.equal(db.rows.length, 1)
  assert.equal(db.rows[0].digest.important[0].link, 'https://e.test/0') // story number 1 is the newest
  assert.equal(await runDigest({ db, now: () => NOW + 60_000, loadItems: async () => feed(), ask }), 'fresh')
  const next = NOW + 6 * 3_600_000 // 18:30 KST, the next slot
  const fresh = (tag) => Array.from({ length: 8 }, (_, i) => ({ ...story(`${tag}${i}`, 'korea', 1), published: new Date(next - (i + 1) * 60_000).toISOString() }))
  assert.equal(await runDigest({ db, now: () => next, loadItems: async () => fresh('a'), ask }), 'generated') // other stories: a new call
  const after = next + 13 * 3_600_000 // 07:30 KST the day after
  const same = fresh('a').map((st, i) => ({ ...st, published: new Date(after - (i + 1) * 60_000).toISOString() }))
  assert.equal(await runDigest({ db, now: () => after, loadItems: async () => same, ask }), 'unchanged') // same stories: no call, time renewed
  assert.equal(calls, 2)
  assert.equal(db.rows.length, 2)
  assert.equal(new Date(db.rows[1].generated_at).getTime(), after)
})

test('runDigest: another pod holds the lock; too few stories and a bad answer throw and store nothing', async () => {
  const busy = fakeDb(); busy.hold()
  assert.equal(await runDigest({ db: busy, now: () => NOW, loadItems: async () => feed(), ask: answer() }), 'busy')
  const db = fakeDb()
  await assert.rejects(runDigest({ db, now: () => NOW, loadItems: async () => feed().slice(0, 3), ask: answer() }), /only 3 stories/)
  await assert.rejects(runDigest({ db, now: () => NOW, loadItems: async () => feed().map((x) => ({ ...x, source_id: 'only' })), ask: answer() }), /only 1 publisher/)
  await assert.rejects(runDigest({ db, now: () => NOW, loadItems: async () => feed(), ask: async () => ({ brief: [], important: [] }) }), DigestError)
  assert.equal(db.rows.length, 0)
  assert.equal(await runDigest({ db, now: () => NOW, loadItems: async () => feed(), ask: answer(), force: true }), 'generated')
})

test('askModel sends one forced tool call without temperature and returns the tool input', async () => {
  let sent
  const input = { brief: Array.from({ length: 4 }, () => ({ category: 'korea', text: 'x' })), important: [{ id: 1, why: 'y' }] }
  const ok = async (url, init) => { sent = { url, init, body: JSON.parse(init.body) }; return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', name: 'return_digest', input }] }) } }
  assert.deepEqual(await askModel('1. [korea] S: T', { fetchImpl: ok, apiKey: 'k' }), input)
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages')
  assert.equal(sent.init.headers['x-api-key'], 'k')
  assert.deepEqual(sent.body.tool_choice, { type: 'tool', name: 'return_digest' })
  assert.equal(sent.body.tools.length, 1)
  assert.equal('temperature' in sent.body, false)
  assert.equal(sent.body.messages[0].content, '1. [korea] S: T')
  await assert.rejects(askModel('x', { fetchImpl: async () => ({ ok: false, status: 400, text: async () => 'bad' }), apiKey: 'k' }), /answered 400/)
  await assert.rejects(askModel('x', { fetchImpl: async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'no tool' }] }) }), apiKey: 'k' }), /did not call/)
  await assert.rejects(askModel('x', { fetchImpl: async () => { throw new Error('not reached') }, apiKey: '' }), /ANTHROPIC_API_KEY/)
})

test('the scheduler can be started and does not keep the process alive', () => {
  startDigestScheduler({ connect: async () => { throw new Error('no db in this test') } })
})
