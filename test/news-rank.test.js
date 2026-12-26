import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SHOW, TTL_MS, MAX_AGE_MS, RETRY_MS, askModel, buildPrompt, candidates, createNewsRank, newest, parseRanking, schemaFor } from '../server/news-rank.js'

const CATS = [{ id: 'korea', name: 'Korea' }, { id: 'tech', name: 'Tech' }]
const NOW = Date.parse('2026-12-26T12:00:00Z')
const story = (n, category, source = 'A', hoursAgo = n) => ({
  title: `${category} ${n}`, link: `https://x/${category}/${n}`, source, source_id: source, category,
  published: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
})

test('candidates keep the last day newest first, drop Show GN and cap each publisher', () => {
  const items = [
    story(1, 'tech'), story(2, 'tech'), story(30, 'tech'), // 30 h old: outside the day
    { ...story(3, 'tech'), title: 'Show GN: my tool' },
    story(4, 'tech', 'B'), story(5, 'tech', 'B'),
    story(1, 'korea'), story(40, 'korea'), // fewer than SHOW in the day: the newest regardless of age
  ]
  const c = candidates(items, NOW, CATS)
  assert.deepEqual(c.get('tech').map((i) => i.title), ['tech 1', 'tech 2', 'tech 4', 'tech 5'])
  assert.deepEqual(c.get('korea').map((i) => i.title), ['korea 1', 'korea 40'])
  assert.deepEqual(newest(c.get('tech')).map((i) => i.title), ['tech 1', 'tech 2', 'tech 4', 'tech 5'])
  assert.deepEqual(newest([story(1, 'tech'), story(2, 'tech'), story(3, 'tech'), story(4, 'tech', 'B')]).map((i) => i.title), ['tech 1', 'tech 2', 'tech 4'])
})

test('buildPrompt numbers across categories and parseRanking keeps only real picks of the right category', () => {
  const c = candidates([1, 2, 3, 4, 5].map((n) => story(n, 'tech', `S${n}`)).concat([1, 2].map((n) => story(n, 'korea', `S${n}`))), NOW, CATS)
  const { prompt, numbered } = buildPrompt(c, CATS)
  assert.match(prompt, /^## korea\n1\. S1: korea 1\n2\. S2: korea 2\n\n## tech\n3\. S1: tech 1/)
  assert.equal(numbered.length, 7)
  // 7 is tech 5, 99 is made up, 1 is a korea story under tech, 7 repeats.
  const r = parseRanking({ tech: [7, 99, 1, 7, 5], korea: [2] }, numbered, c, CATS)
  assert.deepEqual(r.get('tech').map((i) => i.title), ['tech 5', 'tech 3', 'tech 1', 'tech 2']) // short: filled with the newest
  assert.deepEqual(r.get('korea').map((i) => i.title), ['korea 2', 'korea 1'])
  assert.equal(r.get('tech').length, SHOW)
  assert.throws(() => parseRanking(null, numbered, c, CATS), /not an object/)
  assert.deepEqual(schemaFor(CATS).required, ['korea', 'tech'])
})

test('askModel sends a JSON-schema request and fails on anything but end_turn', async () => {
  let sent
  const reply = (body) => async (url, init) => { sent = JSON.parse(init.body); return { ok: true, json: async () => body } }
  const out = await askModel('p', { apiKey: 'k', categories: CATS, fetchImpl: reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"korea":[1],"tech":[]}' }] }) })
  assert.deepEqual(out, { korea: [1], tech: [] })
  assert.equal(sent.model, 'claude-sonnet-5-6')
  assert.equal(sent.output_config.effort, 'low')
  assert.equal(sent.fallbacks, 'default')
  assert.equal(sent.output_config.format.type, 'json_schema')
  await assert.rejects(askModel('p', { apiKey: 'k', fetchImpl: reply({ stop_reason: 'refusal', content: [] }) }), /refusal/)
  await assert.rejects(askModel('p', { apiKey: '' }), /not set/)
})

test('createNewsRank serves the newest until ranked, never waits for the model, and skips a call when nothing changed', async () => {
  let t = NOW
  let calls = 0
  let fail = false
  let items = [1, 2, 3, 4, 5].map((n) => story(n, 'tech', `S${n}`))
  const r = createNewsRank({
    now: () => t, categories: CATS, log: () => {},
    loadItems: async () => items,
    ask: async () => { calls++; if (fail) throw new Error('down'); return { korea: [], tech: [5, 4] } },
  })
  const first = await r.get() // starts the ranking, answers with the newest
  assert.equal(first.ranked, false)
  assert.deepEqual(first.sections.map((s) => s.category.id), ['tech']) // korea is empty: left out
  await r.refresh()
  const ranked = await r.get()
  assert.equal(ranked.ranked, true)
  assert.deepEqual(ranked.sections[0].items.map((i) => i.title), ['tech 5', 'tech 4', 'tech 1', 'tech 2'])
  assert.equal(calls, 1)

  t += TTL_MS // due again, same stories: no call, the ranking is renewed
  await r.get(); await r.refresh()
  assert.equal(calls, 1)

  items = [...items, story(0, 'tech', 'S9')]
  t += TTL_MS
  fail = true
  await r.get(); await r.refresh() // a failed call keeps the last ranking and pauses retries
  assert.equal(calls, 2)
  assert.equal((await r.get()).ranked, true)
  t += RETRY_MS - 1
  await r.get() // inside the retry pause: get() starts no call
  await new Promise((done) => setImmediate(done))
  assert.equal(calls, 2)

  t += MAX_AGE_MS // too old: back to the newest
  const old = await r.get()
  assert.equal(old.ranked, false)
  assert.equal(old.sections[0].items[0].title, 'tech 0')
})
