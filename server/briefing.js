// The Overview's info line: Seoul's weather now and today, and a few market numbers. Weather comes from Open-Meteo
// (no key), the numbers from the Yahoo Finance chart API (market-quotes.js). One answer is kept for 10 minutes, so
// opening the page never waits on either service more than once in that time. A part that fails keeps its last good
// value (up to 6 hours old) or is left out; the line never fails as a whole.

import { fetchQuotes } from './market-quotes.js'

const SEOUL = { latitude: 37.5665, longitude: 126.978 }
const TTL_MS = 10 * 60_000
const STALE_MS = 6 * 3_600_000
const TIMEOUT_MS = 8000

export const WEATHER_URL = 'https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
  latitude: String(SEOUL.latitude),
  longitude: String(SEOUL.longitude),
  current: 'temperature_2m,weather_code,is_day',
  daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
  timezone: 'Asia/Seoul',
  forecast_days: '1',
})

// WMO weather codes (Open-Meteo) to a short label and the icon kind the line draws: clear (sun or moon) or cloud.
const WMO = [
  [[0], 'Clear', 'clear'],
  [[1], 'Mostly clear', 'clear'],
  [[2], 'Partly cloudy', 'cloud'],
  [[3], 'Cloudy', 'cloud'],
  [[45, 48], 'Fog', 'cloud'],
  [[51, 53, 55, 56, 57], 'Drizzle', 'cloud'],
  [[61, 63, 65, 66, 67, 80, 81, 82], 'Rain', 'cloud'],
  [[71, 73, 75, 77, 85, 86], 'Snow', 'cloud'],
  [[95, 96, 99], 'Thunderstorm', 'cloud'],
]
export function describeWeather(code) {
  const hit = WMO.find(([codes]) => codes.includes(code))
  return hit ? { label: hit[1], kind: hit[2] } : { label: 'Unknown', kind: 'cloud' }
}

const num = (x) => (Number.isFinite(x) ? Math.round(x) : null)

// One Open-Meteo answer to what the line shows. Throws when the current temperature is missing.
export function parseWeather(body) {
  const c = body?.current
  const d = body?.daily
  if (!c || !Number.isFinite(c.temperature_2m)) throw new Error('no current weather')
  const { label, kind } = describeWeather(c.weather_code)
  return {
    place: 'Seoul',
    temp: num(c.temperature_2m),
    label,
    kind,
    day: c.is_day !== 0,
    max: num(d?.temperature_2m_max?.[0]),
    min: num(d?.temperature_2m_min?.[0]),
    rain: num(d?.precipitation_probability_max?.[0]),
    at: c.time ?? null,
  }
}

export async function fetchWeather({ fetchImpl = fetch } = {}) {
  const res = await fetchImpl(WEATHER_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return parseWeather(await res.json())
}

// A cached getter: `get()` answers { weather, quotes } and calls the services at most once per TTL_MS (concurrent
// callers share one refresh).
export function createBriefing({ loadWeather = fetchWeather, loadQuotes = fetchQuotes, now = () => Date.now() } = {}) {
  let cached = null
  let at = 0
  let inflight = null
  const last = { weather: null, weatherAt: 0, quotes: [], quotesAt: 0 }

  const refresh = async () => {
    const [w, q] = await Promise.all([
      loadWeather().catch((e) => { console.error(`briefing weather: ${e.message}`); return null }),
      loadQuotes().catch(() => []),
    ])
    const t = now()
    if (w) Object.assign(last, { weather: w, weatherAt: t })
    if (q.length) Object.assign(last, { quotes: q, quotesAt: t })
    cached = {
      weather: last.weather && t - last.weatherAt < STALE_MS ? last.weather : null,
      quotes: last.quotes.length && t - last.quotesAt < STALE_MS ? last.quotes : [],
    }
    at = t
    return cached
  }

  return {
    async get() {
      if (cached && now() - at < TTL_MS) return cached
      inflight ??= refresh().finally(() => { inflight = null })
      return inflight
    },
  }
}
