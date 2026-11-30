// A chart inside an assistant answer, drawn from the show_chart tool input. One ink throughout (the design system has
// no accent colour): series differ by shade and by dash or outline, with a legend, and every chart has its data table.
// Line and column are SVG in real pixels; bar and share are labelled rows, which stay readable on a phone.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { axisLabels, formatNumber, formatTick, formatValue, niceTicks, type ChartSpec } from '../lib/chartSpec'

const HEIGHT = 188
const TOP = 8
const BOTTOM = 22
const RIGHT = 6
// The width of a 12px mono character; Hangul and CJK take more.
const textWidth = (s: string) => [...s].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e80 ? 13 : 7.3), 0)

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}

// The mark of a series, as it is drawn: a line (solid or dashed) or a bar (filled or outlined).
function Key({ k, line }: { k: number; line: boolean }) {
  return (
    <svg className={`ac-key ac-s${k}`} width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
      {line ? <line className="ac-line" x1="0" x2="16" y1="5" y2="5" /> : <rect className="ac-bar" x="3.5" y="0.5" width="9" height="9" rx="2" />}
    </svg>
  )
}

// A column from the baseline to `end`, with its far corners rounded.
function columnPath(x: number, w: number, base: number, end: number): string {
  const r = Math.min(4, w / 2, Math.abs(end - base))
  const d = end <= base ? r : -r
  return `M${x},${base}V${end + d}Q${x},${end} ${x + r},${end}H${x + w - r}Q${x + w},${end} ${x + w},${end + d}V${base}Z`
}

function Plot({ spec }: { spec: ChartSpec }) {
  const [ref, width] = useWidth()
  const [active, setActive] = useState<number | null>(null)
  const { x, series, unit } = spec
  const column = spec.type === 'column'
  const n = x.length
  const all = series.flatMap(s => s.values.filter((v): v is number => v !== null))
  let lo = Math.min(...all)
  let hi = Math.max(...all)
  // Columns always start at zero; a line does when zero is close to its range anyway.
  if (column || (lo >= 0 && lo < hi * 0.25)) lo = Math.min(lo, 0)
  if (column) hi = Math.max(hi, 0)
  const ticks = niceTicks(lo, hi)
  const y0 = ticks[0]
  const y1 = ticks[ticks.length - 1]
  const left = Math.ceil(Math.max(...ticks.map(t => textWidth(formatTick(t))))) + 8
  const inner = Math.max(width - left - RIGHT, 1)
  const base = HEIGHT - BOTTOM
  const yOf = (v: number) => base - ((v - y0) / (y1 - y0)) * (base - TOP)
  const slot = inner / n
  const step = column ? slot : (inner - 8) / Math.max(n - 1, 1)
  const xOf = (i: number) => (column ? left + (i + 0.5) * slot : left + 4 + i * step)
  const zero = yOf(Math.min(Math.max(0, y0), y1))

  // As many x labels as fit, counted back from the newest. A line's end labels are anchored inward, so they need more room.
  const labels = axisLabels(x)
  const every = Math.max(1, Math.ceil(((Math.max(...labels.map(textWidth)) + 8) * (column ? 1 : 1.5)) / Math.max(step, 1)))

  const gap = 2
  const barW = Math.max(1, Math.min(24, (slot * 0.72 - gap * (series.length - 1)) / series.length))
  const group = barW * series.length + gap * (series.length - 1)

  const clamp = (i: number) => Math.min(n - 1, Math.max(0, i))
  const pick = (e: ReactPointerEvent) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left
    setActive(clamp(column ? Math.floor((px - left) / slot) : Math.round((px - left - 4) / step)))
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    setActive(active === null ? n - 1 : clamp(active + (e.key === 'ArrowLeft' ? -1 : 1)))
  }
  const tipX = active === null ? 0 : xOf(active)
  // The reading opens beside the cursor toward the wider side. Where that side is too narrow (a phone) it may cover
  // the cursor, but it keeps a readable width and stays inside the plot; long series names wrap.
  const tipLeft = tipX > width / 2
  const tipMax = Math.min(width, Math.max((tipLeft ? tipX : width - tipX) - 10, 220))
  const tipOffset = Math.min((tipLeft ? width - tipX : tipX) + 10, width - tipMax)

  return (
    <div
      ref={ref} className="ac-plot" tabIndex={0} role="group" aria-label={`${spec.title}: ${n} points. Left and right arrows read them.`}
      onPointerMove={pick} onPointerDown={pick} onPointerLeave={e => e.pointerType === 'mouse' && setActive(null)}
      onPointerCancel={() => setActive(null)} onKeyDown={onKeyDown} onBlur={() => setActive(null)}
    >
      {width > 0 && (
        <svg width={width} height={HEIGHT} aria-hidden="true">
          {ticks.map(t => (
            <g key={t}>
              <line className={t === 0 ? 'ac-axis' : 'ac-grid'} x1={left} x2={width - RIGHT} y1={yOf(t)} y2={yOf(t)} />
              <text className="ac-tick" x={left - 8} y={yOf(t)} dy="0.32em" textAnchor="end">{formatTick(t)}</text>
            </g>
          ))}
          {labels.map((l, i) => (n - 1 - i) % every === 0 && (
            <text key={i} className={i === active ? 'ac-tick ac-tick-on' : 'ac-tick'} x={xOf(i)} y={HEIGHT - 6}
              textAnchor={column ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>{l}</text>
          ))}
          {column ? series.map((s, k) => s.values.map((v, i) => {
            if (v === null) return null
            const bx = xOf(i) - group / 2 + k * (barW + gap)
            // A zero is a hairline on the baseline, so it does not read as a missing value.
            const end = v === 0 ? zero - 1 : yOf(v)
            return <path key={`${k}-${i}`} className={`ac-bar ac-s${k}${series.length === 1 && v < 0 ? ' ac-neg' : ''}${active !== null && active !== i ? ' ac-dim' : ''}`} d={columnPath(bx, barW, zero, end)} />
          })) : (
            <>
              {active !== null && <line className="ac-cursor" x1={xOf(active)} x2={xOf(active)} y1={TOP} y2={base} />}
              {/* the first series is drawn last, on top */}
              {series.map((_, i) => series.length - 1 - i).map(k => {
                const v = series[k].values
                // A null breaks the line.
                const d = v.map((p, i) => (p === null ? '' : `${i > 0 && v[i - 1] !== null ? 'L' : 'M'}${xOf(i).toFixed(1)},${yOf(p).toFixed(1)}`)).join('')
                return (
                  <g key={k} className={`ac-s${k}`}>
                    <path className="ac-line" d={d} />
                    {v.map((p, i) => {
                      const alone = (i === 0 || v[i - 1] === null) && (i === n - 1 || v[i + 1] === null)
                      if (p === null || !(n <= 31 || alone || i === active)) return null
                      return <circle key={i} className="ac-dot" cx={xOf(i)} cy={yOf(p)} r={i === active ? 4.5 : 3.5} />
                    })}
                  </g>
                )
              })}
            </>
          )}
        </svg>
      )}
      {active !== null && (
        <div className="ac-tip" style={{ [tipLeft ? 'right' : 'left']: tipOffset, maxWidth: tipMax }} aria-live="polite">
          <span className="ac-tip-label">{x[active]}</span>
          {series.map((s, k) => (
            <span key={s.name} className="ac-tip-row">
              <Key k={k} line={!column} />
              <b>{formatValue(s.values[active], unit)}</b>
              {series.length > 1 && <span className="ac-tip-name">{s.name}</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

const shares = (values: (number | null)[]) => {
  const total = values.reduce<number>((t, v) => t + (v ?? 0), 0)
  return values.map(v => {
    const p = ((v ?? 0) / total) * 100
    return p > 0 && p < 0.5 ? '<1%' : `${Math.round(p)}%`
  })
}

function Rows({ spec }: { spec: ChartSpec }) {
  const { x, series, unit } = spec
  const share = spec.type === 'share'
  const single = series.length === 1
  const values = series.flatMap(s => s.values.map(v => Math.abs(v ?? 0)))
  // A share bar is the part of the whole; a comparison bar is relative to the largest value.
  const full = (share ? values.reduce((t, v) => t + v, 0) : Math.max(...values)) || 1
  const pct = share ? shares(series[0].values) : null
  // Values beside the bars take one width, so every track, and with it the scale, is the same length.
  const valueWidth = `${Math.max(...series.flatMap(s => s.values.map(v => formatValue(v, unit).length)))}ch`
  return (
    <ul className="ac-rows">
      {x.map((label, i) => (
        <li key={i}>
          <div className="ac-row-head">
            <span className="ac-row-label">{label}</span>
            {single && <span className="ac-row-value">{formatValue(series[0].values[i], unit)}{pct && <b>{pct[i]}</b>}</span>}
          </div>
          {series.map((s, k) => {
            const v = s.values[i]
            return (
              <div key={s.name} className="ac-row-bar" title={single ? undefined : s.name}>
                <span className="ac-track">
                  {v !== null && v !== 0 && <i className={`ac-fill ac-s${k}${single && v < 0 ? ' ac-neg' : ''}`} style={{ width: `${(Math.abs(v) / full) * 100}%` }} />}
                </span>
                {!single && <span className="ac-row-value" style={{ width: valueWidth }}>{formatValue(v, unit)}</span>}
              </div>
            )
          })}
        </li>
      ))}
    </ul>
  )
}

export default function ChatChart({ spec }: { spec: ChartSpec }) {
  const { type, title, unit, x, series, note } = spec
  const plot = type === 'line' || type === 'column'
  const pct = type === 'share' ? shares(series[0].values) : null
  return (
    <figure className="ac">
      <figcaption className="ac-head">
        <span className="ac-title">{title}</span>
        {unit && <span className="ac-unit">{unit}</span>}
      </figcaption>
      {series.length > 1 && (
        <ul className="ac-legend">
          {series.map((s, k) => <li key={s.name}><Key k={k} line={type === 'line'} />{s.name}</li>)}
        </ul>
      )}
      {plot ? <Plot spec={spec} /> : <Rows spec={spec} />}
      {note && <p className="ac-note">{note}</p>}
      <details className="ac-data">
        <summary>Data</summary>
        <div className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                <td />
                {series.map(s => <th key={s.name} scope="col">{s.name}</th>)}
                {pct && <th scope="col">Share</th>}
              </tr>
            </thead>
            <tbody>
              {x.map((label, i) => (
                <tr key={i}>
                  <th scope="row">{label}</th>
                  {series.map(s => <td key={s.name}>{formatNumber(s.values[i])}</td>)}
                  {pct && <td>{pct[i]}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  )
}
