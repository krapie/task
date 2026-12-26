import { test } from 'node:test'
import assert from 'node:assert/strict'
import { QUOTES, fetchQuotes, parseChart, quotesPrompt } from '../server/market-quotes.js'

const chart = (closes, start = 1766534400) => ({ chart: { result: [{ timestamp: closes.map((_, i) => start + i * 86400), indicators: { quote: [{ close: closes }] } }] } })

test('parseChart takes the last two closes and skips empty bars', () => {
  assert.deepEqual(parseChart(chart([100, 101.234, null])), { last: 101.23, prev: 100, date: '2025-12-25' })
  assert.throws(() => parseChart(chart([100, null])), /fewer than two/)
  const repeated = { chart: { result: [{ timestamp: [1766534400, 1766620800, 1766653200], indicators: { quote: [{ close: [100, 98, 97] }] } }] } }
  assert.deepEqual(parseChart(repeated), { last: 97, prev: 100, date: '2025-12-25' }) // two bars on 12-25: the later one, against 12-24
  assert.throws(() => parseChart({ chart: { result: [] } }), /no data/)
})

test('fetchQuotes asks Yahoo for every symbol and leaves out the ones that fail', async () => {
  const asked = []
  const fetchImpl = async (url) => {
    asked.push(decodeURIComponent(new URL(url).pathname.split('/').pop()))
    if (url.includes('%5EVIX')) return { ok: false, status: 500 }
    if (url.includes('%5ESOX')) throw new Error('timeout')
    return { ok: true, json: async () => chart([10, 11]) }
  }
  const out = await fetchQuotes({ fetchImpl })
  assert.deepEqual(asked.sort(), QUOTES.map((q) => q.symbol).sort())
  assert.deepEqual(out.map((q) => q.id), QUOTES.map((q) => q.id).filter((id) => id !== 'vix' && id !== 'sox'))
  assert.deepEqual(out[0], { id: 'sp500', name: 'S&P 500', kind: 'pct', last: 11, prev: 10, date: '2025-12-25' })
})

test('quotesPrompt writes a percent change, or points for a yield', () => {
  assert.equal(quotesPrompt([
    { name: 'KOSPI', kind: 'pct', last: 99, prev: 100, date: '2026-12-24' },
    { name: 'US 10Y', kind: 'pt', last: 5.03, prev: 5, date: '2026-12-24' },
  ]), 'KOSPI 99 (-1%, 2026-12-24)\nUS 10Y 5.03 (+0.03pt, 2026-12-24)')
})
