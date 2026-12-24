import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import type { RoutineHistory, RoutineHistoryDay } from '../types'

// The active day as the board shows it right now, so a tick shows at once
// without a refetch. The server's numbers for that slot date are replaced.
export interface RoutineToday {
  slotDate: string
  done: number
  total: number
  off: boolean
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

function level(d: RoutineHistoryDay): string {
  if (d.future) return 'future'
  if (d.off) return 'off'
  if (d.total === 0) return 'none'
  if (d.done === 0) return '0'
  if (d.done === d.total) return '3'
  return d.done / d.total < 0.5 ? '1' : '2'
}

function cellTitle(d: RoutineHistoryDay): string {
  const wd = WEEKDAYS[(new Date(`${d.date}T00:00:00Z`).getUTCDay() + 6) % 7]
  if (d.off) return `${wd} ${d.date} · Day off`
  if (d.total === 0) return `${wd} ${d.date} · No routines`
  return `${wd} ${d.date} · ${d.done}/${d.total} done`
}

const full = (d: { done: number; total: number; off: boolean }) => !d.off && d.total > 0 && d.done === d.total

export function applyToday(h: RoutineHistory, today: RoutineToday | null): RoutineHistory {
  if (!today || today.slotDate !== h.today) return h
  const server = h.days.find(d => d.slotDate === today.slotDate)
  if (!server) return h
  // The server counts today in the streak only while it is fully done; swap its view for ours.
  const current = h.currentStreak - (full(server) ? 1 : 0) + (full(today) ? 1 : 0)
  return {
    ...h,
    days: h.days.map(d => d.slotDate === today.slotDate ? { ...d, done: today.done, total: today.total, off: today.off } : d),
    done: h.done - server.done + today.done,
    currentStreak: current,
    bestStreak: Math.max(h.bestBeforeToday, current),
  }
}

export function RoutineHeatmap({ today }: { today: RoutineToday }) {
  const [history, setHistory] = useState<RoutineHistory | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const now = new Date()
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    // A failed load leaves the board as it was; the heatmap is not worth a toast.
    api.routines.history(today.slotDate, date, tz).then(h => { if (alive) setHistory(h) }).catch(() => {})
    return () => { alive = false }
  }, [today.slotDate])

  const shown = useMemo(() => history && applyToday(history, today), [history, today])

  // Narrow screens scroll the grid; start at the latest weeks.
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollLeft = el.scrollWidth
  }, [shown?.weeks])

  if (!shown) return null

  const todayDate = [...shown.days].reverse().find(d => !d.future)?.date
  const weeks: RoutineHistoryDay[][] = []
  for (let i = 0; i < shown.days.length; i += 7) weeks.push(shown.days.slice(i, i + 7))
  // A month label sits on the first column whose Monday falls in that month.
  // Labels closer than three columns to the next one are dropped (the partial first month).
  const starts = weeks.map((w, i) => {
    const m = Number(w[0].date.slice(5, 7)) - 1
    return i === 0 || m !== Number(weeks[i - 1][0].date.slice(5, 7)) - 1 ? m : -1
  })
  const monthLabels = starts.map((m, i) => {
    if (m < 0) return ''
    const next = starts.findIndex((n, j) => j > i && n >= 0)
    return (next === -1 ? weeks.length : next) - i >= 3 ? MONTHS[m] : ''
  })

  return (
    <section className="rh" aria-label="Routine history">
      <div className="rh-head">
        <span className="rh-title">
          <span className="rh-num">{shown.done}</span> routines done in the last year
        </span>
        <span className="rh-streak">
          Streak <span className="rh-num">{shown.currentStreak}</span> {shown.currentStreak === 1 ? 'day' : 'days'}
          <span className="rh-sep">·</span>
          Best <span className="rh-num">{shown.bestStreak}</span>
        </span>
      </div>
      <div className="rh-scroll" ref={scrollRef}>
        <div className="rh-grid" style={{ gridTemplateColumns: `auto repeat(${weeks.length}, var(--rh-cell))` }}>
          <span className="rh-wd" />
          {monthLabels.map((m, i) => <span key={`m${i}`} className="rh-month">{m}</span>)}
          {WEEKDAYS.map((wd, r) => (
            <div key={wd} className="rh-row" style={{ display: 'contents' }}>
              <span className="rh-wd">{r % 2 === 0 ? wd : ''}</span>
              {weeks.map(w => {
                const d = w[r]
                return <span key={d.date} className="rh-cell" data-level={level(d)} data-today={d.date === todayDate ? '' : undefined} title={d.future ? undefined : cellTitle(d)} />
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="rh-legend" aria-hidden="true">
        <span>Less</span>
        {['0', '1', '2', '3'].map(l => <span key={l} className="rh-cell" data-level={l} />)}
        <span>More</span>
      </div>
    </section>
  )
}
