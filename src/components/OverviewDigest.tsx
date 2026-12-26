import type { DigestItem, DigestQuote, NewsDigest } from '../types'
import { Icon } from './Icons'

// The Overview's News band when a summary exists. Version 2: a strip of market numbers (fetched by the server, never
// written by the model), then one column per area in priority order (Tech, Market, Korea). Each item is the summary
// sentence alone (no headline, no source), a link to its lead story, with a chip for what it may move most and which way.
// The server returns null for a summary of an older version, so the Overview shows the lists instead.
export function DigestBody({ digest }: { digest: NewsDigest }) {
  const quotes = digest.quotes ?? []
  return (
    <div className="ov-dg">
      {quotes.length > 0 && (
        <ul className="ov-dg-quotes" aria-label="Market">
          {quotes.map(q => <Quote key={q.id} q={q} />)}
        </ul>
      )}
      <div className="ov-dg-grid">
        {digest.sections.map(s => (
          <section key={s.id} className="ov-dg-col">
            <div className="ov-sub">{s.name}</div>
            {s.items.length > 0
              ? <ul className="ov-list">{s.items.map(it => <li key={it.link}><Item it={it} /></li>)}</ul>
              : <p className="ov-quiet">Nothing big today.</p>}
          </section>
        ))}
      </div>
    </div>
  )
}

const num = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 2 })
const signed = (x: number, digits = 2) => `${x > 0 ? '+' : x < 0 ? '−' : '±'}${Math.abs(x).toFixed(digits)}`

function Quote({ q }: { q: DigestQuote }) {
  const d = q.last - q.prev
  const change = q.kind === 'pt' ? signed(d) : `${signed((d / q.prev) * 100)}%`
  return (
    <li className="ov-dg-quote" title={`Close before: ${num(q.prev)} · ${q.date}`}>
      <span className="ov-dg-qname">{q.name}</span>
      <span className="ov-dg-qlast">{q.kind === 'pt' ? `${num(q.last)}%` : num(q.last)}</span>
      <span className="ov-dg-qchg">{change}</span>
    </li>
  )
}

const DIR_ICON = { up: 'trendUp', down: 'trendDown', mixed: 'upDown' } as const

function Item({ it }: { it: DigestItem }) {
  return (
    <a className="ov-dg-item" href={it.link} target="_blank" rel="noopener noreferrer" title={[it.source, it.title].filter(Boolean).join(' · ')}>
      <span className={`ov-dg-text${it.impact === 'high' ? ' ov-dg-high' : ''}`}>{it.text}</span>
      {it.assets.map(a => (
        <span key={a.asset} className="ov-dg-asset" aria-label={`${a.name} ${a.direction}`}>
          <Icon name={DIR_ICON[a.direction]} size={12} />{a.name}
        </span>
      ))}
    </a>
  )
}
