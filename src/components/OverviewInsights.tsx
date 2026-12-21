import { useMemo } from 'react'
import { api } from '../lib/api'
import { timeAgo } from '../lib/format'
import { goalProgress, heatPercent, heatStart, heatWeeks, overdueTodos } from '../lib/overview'
import { useRemote } from '../lib/useRemote'
import type { MailThread, MailUnreadCounts, TodoItem } from '../types'
import { Panel } from './OverviewPanel'
import { Loading } from './Ui'

// The Overview's panels about the owner's own data: what needs them, how the routines went, how the goals stand.

const OVERDUE_LIMIT = 5
const MAIL_LIMIT = 3
const HEAT_WEEKS = 4
const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']

interface NeedsProps {
  todos: TodoItem[]
  today: string
  mail: { data: { counts: MailUnreadCounts; latest: MailThread[] } | null; failed: boolean }
  onOpenTasks: () => void
  onOpenMail: () => void
}

// Only what has something to do: todos past their date and unread mail. An empty panel says so in one line.
export function NeedsPanel({ todos, today, mail, onOpenTasks, onOpenMail }: NeedsProps) {
  const overdue = useMemo(() => overdueTodos(todos, today), [todos, today])
  const unread = mail.data?.counts.general ?? 0
  const others = mail.data?.counts.others ?? 0
  const waiting = !mail.data && !mail.failed
  const mailDown = mail.failed && !mail.data
  const clear = overdue.length === 0 && unread === 0 && !mailDown
  return (
    <Panel title="Needs you" className="ov-needs">
      {waiting && overdue.length === 0 ? <Loading rows={3} /> : overdue.length === 0 && mailDown ? (
        <p className="ov-quiet">Mail is unavailable right now, and nothing is overdue.</p>
      ) : clear ? (
        <p className="ov-quiet">All clear: nothing overdue and no unread mail{others > 0 ? ` (${others} in Others)` : ''}.</p>
      ) : (
        <div className="ov-scroll">
          {overdue.length > 0 && (
            <div className="ov-group">
              <button type="button" className="ov-sub ov-sub-link" onClick={onOpenTasks}>Overdue</button>
              <ul className="ov-list">
                {overdue.slice(0, OVERDUE_LIMIT).map(t => (
                  <li key={t.id}>
                    <button type="button" className="ov-row ov-need-row" onClick={onOpenTasks}>
                      <span className="ov-row-text">{t.text}</span>
                      <span className="ov-meta ov-late">{t.late}d late</span>
                    </button>
                  </li>
                ))}
                {overdue.length > OVERDUE_LIMIT && <li><button type="button" className="ov-more" onClick={onOpenTasks}>+{overdue.length - OVERDUE_LIMIT} more</button></li>}
              </ul>
            </div>
          )}
          {mailDown && <p className="ov-quiet">Mail is unavailable right now.</p>}
          {unread > 0 && mail.data && (
            <div className="ov-group">
              <button type="button" className="ov-sub ov-sub-link" onClick={onOpenMail}>
                Unread mail · {unread}{others > 0 ? ` (+${others} in Others)` : ''}
              </button>
              <ul className="ov-list">
                {mail.data.latest.length === 0 && <li><p className="ov-quiet">The newest unread mail is in the Inbox.</p></li>}
                {mail.data.latest.slice(0, MAIL_LIMIT).map(t => {
                  const from = t.from_name || t.from_address
                  return (
                    <li key={t.id}>
                      <button type="button" className="ov-mailrow" onClick={onOpenMail}>
                        <span className="ov-mailbody">
                          <span className="ov-mailtop"><b>{from}</b><span className="ov-meta">{timeAgo(t.received_at)}</span></span>
                          <span className="ov-mailsubject">{t.subject || '(no subject)'}</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </Panel>
  )
}

interface RoutinesProps { enabled: boolean; today: string; live: { done: number; total: number }; onOpen: () => void }

// Four weeks of routine days, a cell each: how many routines were done of those planned (Monday first).
export function RoutinesPanel({ enabled, today, live, onOpen }: RoutinesProps) {
  const start = heatStart(today, HEAT_WEEKS)
  const hist = useRemote(enabled, () => api.overview.routines(start, today), `${start}|${today}`)
  const weeks = useMemo(() => heatWeeks(hist.data?.days ?? [], today, HEAT_WEEKS, live), [hist.data, today, live])
  const all = weeks.flat()
  const week = weeks[weeks.length - 1]
  const streak = hist.data?.streak
  return (
    <Panel title="Routines" count={streak != null ? `${streak}-day streak` : ''} onOpen={onOpen} className="ov-routines">
      {hist.failed && !hist.data ? <p className="ov-quiet">Routine history is unavailable right now.</p>
        : !hist.data ? <Loading rows={3} />
        : (
          <>
            <div className="ov-heatbox">
              <div className="ov-heat" role="img" aria-label={`Routines over the last ${HEAT_WEEKS} weeks: ${heatPercent(week) ?? 'no'}% this week, ${heatPercent(all) ?? 'no'}% in all, streak ${streak ?? 0} days`}>
                <div className="ov-heat-row ov-heat-head" aria-hidden="true">{DAY_LETTERS.map((l, i) => <span key={i}>{l}</span>)}</div>
                {weeks.map((row, w) => (
                  <div key={w} className="ov-heat-row">
                    {row.map(c => (
                      <span
                        key={c.date}
                        className={`ov-heat-cell ov-heat-l${c.level}${c.today ? ' ov-heat-today' : ''}`}
                        title={c.level === 'future' ? c.date : c.total ? `${c.date}: ${c.done}/${c.total} routines` : `${c.date}: no routines`}
                      />
                    ))}
                  </div>
                ))}
              </div>
              <ul className="ov-heat-stats">
                <li><b>{heatPercent(week) != null ? `${heatPercent(week)}%` : '–'}</b>this week</li>
                <li><b>{heatPercent(all) != null ? `${heatPercent(all)}%` : '–'}</b>{HEAT_WEEKS} weeks</li>
              </ul>
            </div>
          </>
        )}
    </Panel>
  )
}

const pct = (done: number, total: number) => (total ? Math.round((done / total) * 100) : 0)

function Bar({ done, total, thin }: { done: number; total: number; thin?: boolean }) {
  return <span className={`ov-bar${thin ? ' ov-bar-thin' : ''}`} aria-hidden="true"><span style={{ width: `${pct(done, total)}%` }} /></span>
}

// The year's and this half's goals: one bar per period, then its categories. Periods without items are left out.
export function GoalsPanel({ enabled, today, onOpen }: { enabled: boolean; today: string; onOpen: () => void }) {
  const goals = useRemote(enabled, () => api.goals.getAll(), today)
  const bars = useMemo(() => (goals.data ? goalProgress(goals.data, today) : []), [goals.data, today])
  return (
    <Panel title="Goals" onOpen={onOpen} className="ov-goals">
      {goals.failed && !goals.data ? <p className="ov-quiet">Goals are unavailable right now.</p>
        : !goals.data ? <Loading rows={3} />
        : bars.length === 0 ? <p className="ov-quiet">No goals with items for this year or half yet.</p>
        : (
          <div className="ov-scroll">
            {bars.map(b => (
              <div key={b.id} className="ov-goalperiod">
                <div className="ov-goalhead">
                  <span className="ov-goallabel">{b.label}</span>
                  <Bar done={b.done} total={b.total} />
                  <span className="ov-meta">{b.done}/{b.total} · {pct(b.done, b.total)}%</span>
                </div>
                <ul className="ov-goalcats">
                  {b.categories.slice(0, 6).map(c => (
                    <li key={c.id}>
                      <span className="ov-goalname">{c.name}</span>
                      <span className="ov-meta">{c.done}/{c.total}</span>
                      <Bar done={c.done} total={c.total} thin />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
    </Panel>
  )
}
