import type { Briefing, Quote, Weather } from '../types'
import { Icon } from './Icons'

// The Overview's info line above the day band: Seoul's weather now and today, then a few market numbers (last value
// and the change from the close before). Both come from GET /api/briefing; a part that is unavailable is left out,
// and with neither there is no line at all. On a phone the two parts wrap onto two lines.
export function OverviewBriefing({ data }: { data: Briefing | null }) {
  const w = data?.weather ?? null
  const quotes = data?.quotes ?? []
  if (!w && quotes.length === 0) return null
  return (
    <div className="ov-info">
      {w && <WeatherPart w={w} />}
      {quotes.length > 0 && (
        <ul className="ov-info-quotes" aria-label="Market">
          {quotes.map(q => <QuotePart key={q.id} q={q} />)}
        </ul>
      )}
    </div>
  )
}

const deg = (x: number) => `${x < 0 ? '−' : ''}${Math.abs(x)}°`

function WeatherPart({ w }: { w: Weather }) {
  const icon = w.kind === 'clear' ? (w.day ? 'sun' : 'moon') : 'cloud'
  const parts = [
    w.max != null && w.min != null ? `H ${deg(w.max)} L ${deg(w.min)}` : null,
    w.rain != null ? `Rain ${w.rain}%` : null,
  ].filter(Boolean)
  return (
    <div className="ov-info-weather" title={w.at ? `Open-Meteo · ${w.at.replace('T', ' ')}` : 'Open-Meteo'}>
      <Icon name={icon} size={16} />
      <span className="ov-info-place">{w.place}</span>
      <b className="ov-info-temp">{deg(w.temp)}</b>
      <span>{w.label}</span>
      {parts.map(p => <span key={p} className="ov-info-dim">{p}</span>)}
    </div>
  )
}

const num = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 2 })
const signed = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : '±'}${Math.abs(x).toFixed(2)}`

function QuotePart({ q }: { q: Quote }) {
  const d = q.last - q.prev
  const change = q.kind === 'pt' ? signed(d) : `${signed((d / q.prev) * 100)}%`
  return (
    <li className="ov-info-quote" title={`Close before: ${num(q.prev)} · ${q.date}`}>
      <span className="ov-info-dim">{q.name}</span>
      <span>{num(q.last)}{q.id === 'us10y' ? '%' : ''}</span>
      <span className="ov-info-dim">{change}</span>
    </li>
  )
}
