import type { NewsDigest } from '../types'

// The Overview's News band when a summary exists: what happened in a few lines, and the stories worth opening.
// Both columns sit on the same three-column grid as the panels above (the brief spans two of them).
export function DigestBody({ digest }: { digest: NewsDigest }) {
  return (
    <div className="ov-digest">
      <div className="ov-digest-brief">
        <div className="ov-sub">Brief</div>
        <ul className="ov-list">
          {digest.brief.map((b, i) => (
            <li key={i} className="ov-brief-row">
              <span className="ov-brief-cat">{b.category}</span>
              <span className="ov-brief-text">{b.text}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="ov-digest-worth">
        <div className="ov-sub">Worth checking</div>
        <ul className="ov-list">
          {digest.important.map(n => (
            <li key={n.link}>
              <a className="ov-mailrow ov-newsrow" href={n.link} target="_blank" rel="noopener noreferrer">
                <span className="ov-mailbody">
                  <span className="ov-newstitle">{n.title}</span>
                  <span className="ov-why">{[n.source, n.why].filter(Boolean).join(' · ')}</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
