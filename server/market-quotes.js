// Market numbers for the news summary: the last close (or the live price while a market is open) and the one
// before it, for a few indexes, from the Yahoo Finance chart API (no key, the same source the Personal assistant's
// market_quotes tool uses). The summary shows them as they are and the model reads them as context; it never
// writes a number of its own. One failing symbol is left out; all failing gives an empty list, never an error.

const UA = 'Mozilla/5.0 (compatible; task-app/1.0)'
const TIMEOUT_MS = 8000

// `kind` says how a change reads: 'pct' as a percentage of the price, 'pt' in points (a yield already in percent).
export const QUOTES = [
  { id: 'sp500', name: 'S&P 500', symbol: '^GSPC', kind: 'pct' },
  { id: 'nasdaq', name: 'Nasdaq 100', symbol: '^NDX', kind: 'pct' },
  { id: 'sox', name: 'SOX', symbol: '^SOX', kind: 'pct' },
  { id: 'kospi', name: 'KOSPI', symbol: '^KS11', kind: 'pct' },
  { id: 'usdkrw', name: 'USD/KRW', symbol: 'KRW=X', kind: 'pct' },
  { id: 'us10y', name: 'US 10Y', symbol: '^TNX', kind: 'pt' },
  { id: 'vix', name: 'VIX', symbol: '^VIX', kind: 'pct' },
]

const round = (x) => Math.round(x * 100) / 100

// One chart answer to { last, prev, date }: the newest close and the one before it. Throws when there are not two.
export function parseChart(body) {
  const r = body?.chart?.result?.[0]
  const closes = r?.indicators?.quote?.[0]?.close
  const stamps = r?.timestamp
  if (!Array.isArray(closes) || !Array.isArray(stamps)) throw new Error('no data')
  // Yahoo sometimes repeats the running session as an extra bar on the same day: keep the last bar of each day, or
  // the change would read as zero.
  const byDay = new Map()
  for (let i = 0; i < stamps.length; i++) {
    if (Number.isFinite(closes[i])) byDay.set(new Date(stamps[i] * 1000).toISOString().slice(0, 10), closes[i])
  }
  const days = [...byDay.entries()]
  if (days.length < 2) throw new Error('fewer than two closes')
  const [date, last] = days.at(-1)
  return { last: round(last), prev: round(days.at(-2)[1]), date }
}

export async function fetchQuotes({ fetchImpl = fetch } = {}) {
  const out = await Promise.all(QUOTES.map(async (q) => {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(q.symbol)}?range=5d&interval=1d`
      const res = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return { id: q.id, name: q.name, kind: q.kind, ...parseChart(await res.json()) }
    } catch (e) {
      console.error(`market quote ${q.symbol}: ${e.message}`)
      return null
    }
  }))
  return out.filter(Boolean)
}

// "S&P 500 7430.93 (+0.71%, 2026-12-24)" lines for the model.
export function quotesPrompt(quotes) {
  return quotes.map((q) => {
    const d = q.last - q.prev
    const change = q.kind === 'pt' ? `${d >= 0 ? '+' : ''}${round(d)}pt` : `${d >= 0 ? '+' : ''}${round((d / q.prev) * 100)}%`
    return `${q.name} ${q.last} (${change}, ${q.date})`
  }).join('\n')
}
