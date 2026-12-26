import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WEATHER_URL, createBriefing, describeWeather, fetchWeather, parseWeather } from '../server/briefing.js'

const meteo = (over = {}) => ({
  current: { time: '2026-12-26T12:30', temperature_2m: -3.4, weather_code: 3, is_day: 1, ...over },
  daily: { temperature_2m_max: [1.2], temperature_2m_min: [-9.6], precipitation_probability_max: [10] },
})

test('parseWeather rounds the temperatures and names the sky', () => {
  assert.deepEqual(parseWeather(meteo()), { place: 'Seoul', temp: -3, label: 'Cloudy', kind: 'cloud', day: true, max: 1, min: -10, rain: 10, at: '2026-12-26T12:30' })
  assert.equal(parseWeather(meteo({ weather_code: 0, is_day: 0 })).day, false)
  assert.deepEqual(parseWeather({ current: { temperature_2m: 5, weather_code: 71 } }).max, null) // no daily block
  assert.throws(() => parseWeather({ current: { weather_code: 0 } }), /no current weather/)
  assert.deepEqual(describeWeather(0), { label: 'Clear', kind: 'clear' })
  assert.deepEqual(describeWeather(81), { label: 'Rain', kind: 'cloud' })
  assert.deepEqual(describeWeather(1234), { label: 'Unknown', kind: 'cloud' })
})

test('fetchWeather asks Open-Meteo for Seoul and fails on an HTTP error', async () => {
  let asked
  const w = await fetchWeather({ fetchImpl: async (url) => { asked = url; return { ok: true, json: async () => meteo() } } })
  assert.equal(asked, WEATHER_URL)
  assert.match(asked, /latitude=37\.5665/)
  assert.match(asked, /timezone=Asia%2FSeoul/)
  assert.equal(w.temp, -3)
  await assert.rejects(fetchWeather({ fetchImpl: async () => ({ ok: false, status: 503 }) }), /HTTP 503/)
})

test('createBriefing caches for 10 minutes, keeps a part that fails at its last value, and drops it after 6 hours', async () => {
  let t = 0
  let calls = 0
  let weatherFails = false
  const q = [{ id: 'kospi', name: 'KOSPI', kind: 'pct', last: 2, prev: 1, date: '2026-12-26' }]
  const b = createBriefing({
    now: () => t,
    loadWeather: async () => { calls++; if (weatherFails) throw new Error('down'); return { temp: calls } },
    loadQuotes: async () => q,
  })
  const [a1, a2] = await Promise.all([b.get(), b.get()]) // concurrent callers share one refresh
  assert.equal(calls, 1)
  assert.deepEqual(a1, { weather: { temp: 1 }, quotes: q })
  assert.equal(a1, a2)
  t = 9 * 60_000
  await b.get()
  assert.equal(calls, 1) // still cached
  t = 11 * 60_000
  weatherFails = true
  assert.deepEqual((await b.get()).weather, { temp: 1 }) // last good value
  t = 7 * 3_600_000
  assert.equal((await b.get()).weather, null) // too old to show
  assert.deepEqual((await b.get()).quotes, q)
})
