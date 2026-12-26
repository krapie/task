import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DigestError, SCHEMA, askModel, buildPrompt, inputHash, isDue, latestDigest, latestSlot, parseDigest, runDigest, selectItems, startDigestScheduler, MAX_INPUT, PER_CATEGORY } from '../server/news-digest.js'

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

test('buildPrompt puts the market numbers first and numbers the headlines from 1', () => {
  const quotes = [{ id: 'sp500', name: 'S&P 500', kind: 'pct', last: 101, prev: 100, date: '2026-12-23' }, { id: 'us10y', name: 'US 10Y', kind: 'pt', last: 4.5, prev: 4.55, date: '2026-12-23' }]
  const p = buildPrompt([story(1, 'finance', 5, { preview: '<p>코스피가 올랐다</p>' }), story(2, 'tech', 9)], quotes)
  assert.equal(p, 'Market data (last close or live price, change from the close before):\nS&P 500 101 (+1%, 2026-12-23)\nUS 10Y 4.5 (-0.05pt, 2026-12-23)\n\nHeadlines:\n1. [finance] S: Story 1 — 코스피가 올랐다\n2. [tech] S: Story 2')
  assert.equal(buildPrompt([story(3, 'korea', 1)]), 'Headlines:\n1. [korea] S: Story 3')
})

test('inputHash does not depend on order, and changes with the set', () => {
  const a = [story(1, 'korea', 1), story(2, 'korea', 2)]
  assert.equal(inputHash(a), inputHash([...a].reverse()))
  assert.notEqual(inputHash(a), inputHash([a[0]]))
})

const item = (ids, extra = {}) => ({ ids, text: ' 일이 있었다. ', impact: 'high', assets: [], ...extra })

test('parseDigest keeps high and medium items tied to real stories, in the area order, and stores a quiet day', () => {
  const items = [story(1, 'tech', 1), story(2, 'finance', 2), story(3, 'korea', 3), story(4, 'finance', 4), story(5, 'tech', 5), story(6, 'korea', 6), story(7, 'korea', 7)]
  const quotes = [{ id: 'sp500', name: 'S&P 500', kind: 'pct', last: 1, prev: 1, date: '2026-12-23' }]
  const ok = parseDigest({
    tech: [item([1, 4]), item([9]), item([5], { impact: 'low' })],
    market: [
      item([2], { assets: [{ asset: 'semis', direction: 'down' }, { asset: 'semis', direction: 'up' }, { asset: 'gold', direction: 'up' }, { asset: 'usdkrw', direction: 'sideways' }, { asset: 'us10y', direction: 'up' }] }),
      item([1]), // already used by tech
      item([4], { text: 'x'.repeat(201) }),
    ],
    korea: [item([3]), item([4], { impact: 'medium' }), item([5]), item([2, 3]), item([6]), item([7])],
  }, items, quotes)
  assert.equal(ok.v, 2)
  assert.equal('tone' in ok, false)
  assert.deepEqual(ok.quotes, quotes)
  assert.deepEqual(ok.sections.map((s) => s.id), ['tech', 'market', 'korea'])
  assert.deepEqual(ok.sections[0].items, [{ text: '일이 있었다.', impact: 'high', assets: [], link: 'https://e.test/1', title: 'Story 1', source: 'S', publishers: 2 }])
  assert.deepEqual(ok.sections[1].items.map((x) => x.link), ['https://e.test/2']) // story 1 is taken, the long text dropped
  assert.deepEqual(ok.sections[1].items[0].assets, [{ asset: 'semis', name: 'Semis', direction: 'down' }]) // one asset at most
  assert.deepEqual(ok.sections[2].items.map((x) => x.link), ['https://e.test/3', 'https://e.test/4', 'https://e.test/5', 'https://e.test/6']) // story 2 is taken; at most four
  assert.deepEqual(ok.important, []) // an older bundle maps over important

  const empty = { tech: [], market: [], korea: [] }
  const quiet = parseDigest({ ...empty, tech: [item([1], { impact: 'low' }), item([2], { impact: 'urgent' })] }, items)
  assert.deepEqual(quiet.sections.map((s) => s.items.length), [0, 0, 0]) // low and unknown ratings are not shown
  assert.deepEqual(quiet.brief, []) // an older bundle maps over brief
  assert.deepEqual(parseDigest({ ...empty, korea: [item([1])] }, [{ ...items[0], link: 'javascript:alert(1)' }]).sections[2].items, [])
  assert.equal(ok.sections[2].items[1].impact, 'medium')
  assert.throws(() => parseDigest({ ...empty, tech: 'x' }, items), /not a list/)
  assert.throws(() => parseDigest(null, items), DigestError)
})

test('latestSlot is 07:30, 15:40 or 22:00 KST, whichever began last', () => {
  const at = (z) => new Date(latestSlot(Date.parse(z))).toISOString()
  assert.equal(at('2026-12-24T03:30:00Z'), '2026-12-23T22:30:00.000Z') // 12:30 KST -> 07:30
  assert.equal(at('2026-12-23T22:30:00Z'), '2026-12-23T22:30:00.000Z') // 07:30 KST sharp
  assert.equal(at('2026-12-23T22:29:00Z'), '2026-12-23T13:00:00.000Z') // 07:29 KST -> yesterday's 22:00
  assert.equal(at('2026-12-24T06:40:00Z'), '2026-12-24T06:40:00.000Z') // 15:40 KST
  assert.equal(at('2026-12-24T12:59:59Z'), '2026-12-24T06:40:00.000Z') // 21:59 KST
  assert.equal(at('2026-12-24T14:59:59Z'), '2026-12-24T13:00:00.000Z') // 23:59 KST -> 22:00
})

test('isDue: none yet, before the slot, since the slot', () => {
  assert.equal(isDue(null, NOW), true)
  assert.equal(isDue('2026-12-23T22:29:00Z', NOW), true)
  assert.equal(isDue('2026-12-23T22:31:00Z', NOW), false)
})

// A database that holds the digest rows in memory and answers the queries runDigest sends.
function fakeDb(initial = []) {
  const rows = [...initial]
  let lockHeld = false
  const q = async (sql, params = []) => {
    if (sql.includes('pg_try_advisory_lock')) { const ok = !lockHeld; lockHeld = true; return { rows: [{ ok }] } }
    if (sql.includes('pg_advisory_unlock')) { lockHeld = false; return { rows: [] } }
    if (sql.startsWith('SELECT id, generated_at')) return { rows: rows.length ? [rows[rows.length - 1]] : [] }
    if (sql.startsWith('UPDATE news_digest')) { rows.find((x) => x.id === params[0]).generated_at = params[1]; return { rows: [] } }
    if (sql.startsWith('INSERT INTO news_digest')) { const digest = JSON.parse(params[4]); rows.push({ id: rows.length + 1, generated_at: params[0], input_hash: params[2], v: digest.v, digest }); return { rows: [] } }
    if (sql.startsWith('DELETE FROM news_digest')) return { rows: [] }
    throw new Error(`unexpected query ${sql}`)
  }
  return { rows, hold: () => { lockHeld = true }, connect: async () => ({ query: q, release() {} }), query: q }
}
const answer = () => async () => ({ tech: [], market: [], korea: [item([1])] })
const noQuotes = async () => []
const feed = () => Array.from({ length: 8 }, (_, i) => story(i, 'korea', i + 1))

test('runDigest: generates, then is fresh in the same slot, generates for new stories, renews for the same ones', async () => {
  const db = fakeDb()
  let calls = 0
  const ask = async (p) => { calls++; return answer()(p) }
  assert.equal(await runDigest({ db, now: () => NOW, loadItems: async () => feed(), loadQuotes: noQuotes, ask }), 'generated')
  assert.equal(db.rows.length, 1)
  assert.equal(db.rows[0].digest.sections[2].items[0].link, 'https://e.test/0') // story number 1 is the newest
  assert.equal(await runDigest({ loadQuotes: noQuotes, db, now: () => NOW + 60_000, loadItems: async () => feed(), ask }), 'fresh')
  const next = NOW + 6 * 3_600_000 // 18:30 KST, the next slot
  const fresh = (tag) => Array.from({ length: 8 }, (_, i) => ({ ...story(`${tag}${i}`, 'korea', 1), published: new Date(next - (i + 1) * 60_000).toISOString() }))
  assert.equal(await runDigest({ loadQuotes: noQuotes, db, now: () => next, loadItems: async () => fresh('a'), ask }), 'generated') // other stories: a new call
  const after = next + 13 * 3_600_000 // 07:30 KST the day after
  const same = fresh('a').map((st, i) => ({ ...st, published: new Date(after - (i + 1) * 60_000).toISOString() }))
  assert.equal(await runDigest({ loadQuotes: noQuotes, db, now: () => after, loadItems: async () => same, ask }), 'unchanged') // same stories: no call, time renewed
  assert.equal(calls, 2)
  assert.equal(db.rows.length, 2)
  assert.equal(new Date(db.rows[1].generated_at).getTime(), after)
})

test('runDigest: another pod holds the lock; too few stories and a bad answer throw and store nothing', async () => {
  const busy = fakeDb(); busy.hold()
  assert.equal(await runDigest({ loadQuotes: noQuotes, db: busy, now: () => NOW, loadItems: async () => feed(), ask: answer() }), 'busy')
  const db = fakeDb()
  await assert.rejects(runDigest({ loadQuotes: noQuotes, db, now: () => NOW, loadItems: async () => feed().slice(0, 3), ask: answer() }), /only 3 stories/)
  await assert.rejects(runDigest({ loadQuotes: noQuotes, db, now: () => NOW, loadItems: async () => feed().map((x) => ({ ...x, source_id: 'only' })), ask: answer() }), /only 1 publisher/)
  await assert.rejects(runDigest({ loadQuotes: noQuotes, db, now: () => NOW, loadItems: async () => feed(), ask: async () => ({ tech: 'x', market: [], korea: [] }) }), DigestError)
  assert.equal(db.rows.length, 0)
  assert.equal(await runDigest({ loadQuotes: noQuotes, db, now: () => NOW, loadItems: async () => feed(), ask: answer(), force: true }), 'generated')
})

test('runDigest: a stored older-version digest is due at once and is replaced even for the same stories', async () => {
  const db = fakeDb([{ id: 1, generated_at: new Date(NOW).toISOString(), input_hash: inputHash(selectItems(feed(), NOW)), v: null, digest: { brief: [] } }])
  assert.equal(await runDigest({ db, now: () => NOW, loadItems: async () => feed(), loadQuotes: noQuotes, ask: answer() }), 'generated')
  assert.equal(db.rows.length, 2)
  assert.equal(db.rows[1].digest.v, 2)
})

test('runDigest: changed market numbers are a new call (the digest stores them); a failing quote fetch still makes a digest', async () => {
  const db = fakeDb()
  const q1 = [{ id: 'vix', name: 'VIX', kind: 'pct', last: 15, prev: 16, date: '2026-12-23' }]
  const q2 = [{ ...q1[0], last: 14 }]
  let sent = ''
  let calls = 0
  const ask = async (p) => { sent = p; calls++; return answer()(p) }
  assert.equal(await runDigest({ db, now: () => NOW, loadItems: async () => feed(), loadQuotes: async () => q1, ask }), 'generated')
  assert.match(sent, /^Market data .*\nVIX 15 \(-6\.25%, 2026-12-23\)\n\nHeadlines:/)
  assert.deepEqual(db.rows[0].digest.quotes, q1)
  const at = (t) => feed().map((st, i) => ({ ...st, published: new Date(t - (i + 1) * 60_000).toISOString() }))
  const later = NOW + 6 * 3_600_000
  assert.equal(await runDigest({ db, now: () => later, loadItems: async () => at(later), loadQuotes: async () => q2, ask }), 'generated')
  assert.deepEqual(db.rows[1].digest.quotes, q2)
  const later2 = later + 9 * 3_600_000 // same stories, same numbers: no call
  assert.equal(await runDigest({ db, now: () => later2, loadItems: async () => at(later2), loadQuotes: async () => q2, ask }), 'unchanged')
  assert.equal(calls, 2)
  const db2 = fakeDb()
  assert.equal(await runDigest({ db: db2, now: () => NOW, loadItems: async () => feed(), loadQuotes: async () => { throw new Error('down') }, ask: answer() }), 'generated')
  assert.deepEqual(db2.rows[0].digest.quotes, [])
})

test('latestDigest hides a row of an older version', async () => {
  const at = '2026-12-24T00:00:00.000Z'
  const db = (digest) => ({ query: async () => ({ rows: [{ generated_at: at, digest }] }) })
  assert.equal(await latestDigest(db({ brief: [], important: [] })), null)
  assert.deepEqual(await latestDigest(db({ v: 2, sections: [] })), { generated_at: at, v: 2, sections: [] })
  assert.equal(await latestDigest({ query: async () => ({ rows: [] }) }), null)
})

test('askModel asks for the JSON schema with an explicit effort and the default fallback, and reads the last text block', async () => {
  let sent
  const input = { tech: [], market: [], korea: [] }
  const reply = (body) => async (url, init) => { sent = { url, init, body: JSON.parse(init.body) }; return { ok: true, json: async () => body } }
  const ok = reply({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'draft' }, { type: 'text', text: JSON.stringify(input) }] })
  assert.deepEqual(await askModel('Headlines:\n1. [korea] S: T', { fetchImpl: ok, apiKey: 'k' }), input)
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages')
  assert.equal(sent.init.headers['x-api-key'], 'k')
  assert.equal(sent.init.headers['anthropic-beta'], 'server-side-fallback-2026-07-01')
  assert.equal(sent.body.model, 'claude-sonnet-5-6')
  assert.equal(sent.body.fallbacks, 'default')
  assert.equal(sent.body.output_config.effort, 'medium')
  assert.equal(sent.body.output_config.format.type, 'json_schema')
  assert.deepEqual(sent.body.output_config.format.schema, SCHEMA)
  for (const k of ['tools', 'tool_choice', 'temperature', 'thinking']) assert.equal(k in sent.body, false, k)
  assert.equal(sent.body.messages[0].content, 'Headlines:\n1. [korea] S: T')
  await assert.rejects(askModel('x', { fetchImpl: async () => ({ ok: false, status: 400, text: async () => 'bad' }), apiKey: 'k' }), /answered 400/)
  for (const stop of ['refusal', 'max_tokens', 'schema_enforcement_failed']) {
    await assert.rejects(askModel('x', { fetchImpl: reply({ stop_reason: stop, content: [{ type: 'text', text: '{}' }] }), apiKey: 'k' }), new RegExp(stop))
  }
  await assert.rejects(askModel('x', { fetchImpl: reply({ stop_reason: 'end_turn', content: [] }), apiKey: 'k' }), /no text/)
  await assert.rejects(askModel('x', { fetchImpl: reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"tech": ' }] }), apiKey: 'k' }), /no valid JSON/)
  await assert.rejects(askModel('x', { fetchImpl: async () => { throw new Error('not reached') }, apiKey: '' }), /ANTHROPIC_API_KEY/)
})

test('the schema has every object closed and every property required (structured-output rules)', () => {
  const walk = (node) => {
    if (node?.type === 'object') {
      assert.equal(node.additionalProperties, false)
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort())
      Object.values(node.properties).forEach(walk)
    }
    if (node?.items) walk(node.items)
  }
  walk(SCHEMA)
})

test('the scheduler can be started and does not keep the process alive', () => {
  startDigestScheduler({ connect: async () => { throw new Error('no db in this test') } })
})
