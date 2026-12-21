import { useMemo } from 'react'
import { timeAgo } from '../lib/format'
import { goalProgress, heatPercent, heatWeeks, overdueTodos } from '../lib/overview'
import type { GoalPeriod, MailThread, MailUnreadCounts, RoutineHistory, TodoItem } from '../types'
import { Panel } from './OverviewPanel'
import { Loading } from './Ui'

// The Overview's panels about the owner's own data: what needs them, how the routines went, how the goals stand.

const OVERDUE_LIMIT = 5
const MAIL_LIMIT = 3
const HEAT_WEEKS = 4
const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']

// A request the Overview owns (see useRemote): the panels below share one copy of the routine history and the goals.
export interface Remote<T> { data: T | null; failed: boolean }

interface NeedsProps {
  todos: TodoItem[]
  today: string
  routines: Remote<RoutineHistory>
  goals: Remote<GoalPeriod[]>
  live: { done: number; total: number }
  // The app's own state (todos) has loaded.
  ready: boolean
  // Computed once by the Overview (`needsClear`), which also decides whether the insights band is drawn.
  clear: boolean
  mail: { data: { counts: MailUnreadCounts; latest: MailThread[] } | null; failed: boolean }
  onOpenTasks: () => void
  onOpenMail: () => void
  onOpenGoals: () => void
}

type MailState = { data: { counts: MailUnreadCounts; latest: MailThread[] } | null; failed: boolean }

// Nothing overdue, no unread mail (and mail answered): the Needs you slot shows Routines and Goals instead, and the
// insights band under the day band is not drawn.
export function needsClear(todos: TodoItem[], today: string, mail: MailState, ready: boolean): boolean {
  const waiting = (!mail.data && !mail.failed) || !ready
  const mailDown = mail.failed && !mail.data
  return !waiting && !mailDown && overdueTodos(todos, today).length === 0 && (mail.data?.counts.general ?? 0) === 0
}

// Only what has something to do: todos past their date and unread mail. When there is nothing, the panel turns
// into a short analysis of the routines and the goals instead of an empty "All clear".
export function NeedsPanel({ todos, today, routines, goals, live, ready, clear, mail, onOpenTasks, onOpenMail, onOpenGoals }: NeedsProps) {
  const overdue = useMemo(() => overdueTodos(todos, today), [todos, today])
  const unread = mail.data?.counts.general ?? 0
  const others = mail.data?.counts.others ?? 0
  const waiting = (!mail.data && !mail.failed) || !ready
  const mailDown = mail.failed && !mail.data
  if (clear) return <AnalysisPanel today={today} routines={routines} goals={goals} live={live} others={others} onOpenTasks={onOpenTasks} onOpenGoals={onOpenGoals} />
  return (
    <Panel title="Needs you" className="ov-needs">
      {waiting && overdue.length === 0 ? <Loading rows={3} /> : overdue.length === 0 && mailDown ? (
        <p className="ov-quiet">Mail is unavailable right now, and nothing is overdue.</p>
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

// Where Needs you would be when it is clear: the routine heatmap and the goal bars, the same bodies as the
// Routines and Goals panels (which are not drawn then).
function AnalysisPanel({ today, routines, goals, live, others, onOpenTasks, onOpenGoals }: { today: string; routines: Remote<RoutineHistory>; goals: Remote<GoalPeriod[]>; live: { done: number; total: number }; others: number; onOpenTasks: () => void; onOpenGoals: () => void }) {
  const streak = routines.data?.streak
  return (
    <Panel title="Analysis" count={`all clear${others > 0 ? ` · ${others} in Others` : ''}`} className="ov-analysis">
      <div className="ov-scroll">
        <div className="ov-group">
          <button type="button" className="ov-sub ov-sub-link" onClick={onOpenTasks}>Routines{streak != null ? ` · ${streak}-day streak` : ''}</button>
          <RoutinesBody routines={routines} today={today} live={live} />
        </div>
        <div className="ov-group">
          <button type="button" className="ov-sub ov-sub-link" onClick={onOpenGoals}>Goals</button>
          <GoalsBody goals={goals} today={today} />
        </div>
      </div>
    </Panel>
  )
}

interface RoutinesProps { routines: Remote<RoutineHistory>; today: string; live: { done: number; total: number } }

// Four weeks of routine days, a cell each: how many routines were done of those planned (Monday first).
function RoutinesBody({ routines: hist, today, live }: RoutinesProps) {
  const weeks = useMemo(() => heatWeeks(hist.data?.days ?? [], today, HEAT_WEEKS, live), [hist.data, today, live])
  const all = weeks.flat()
  const week = weeks[weeks.length - 1]
  const streak = hist.data?.streak
  if (hist.failed && !hist.data) return <p className="ov-quiet">Routine history is unavailable right now.</p>
  if (!hist.data) return <Loading rows={3} />
  return (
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
  )
}

export function RoutinesPanel({ routines, today, live, onOpen }: RoutinesProps & { onOpen: () => void }) {
  const streak = routines.data?.streak
  return (
    <Panel title="Routines" count={streak != null ? `${streak}-day streak` : ''} onOpen={onOpen} className="ov-routines">
      <RoutinesBody routines={routines} today={today} live={live} />
    </Panel>
  )
}

const pct = (done: number, total: number) => (total ? Math.round((done / total) * 100) : 0)

function Bar({ done, total, thin }: { done: number; total: number; thin?: boolean }) {
  return <span className={`ov-bar${thin ? ' ov-bar-thin' : ''}`} aria-hidden="true"><span style={{ width: `${pct(done, total)}%` }} /></span>
}

// The year's and this half's goals: one bar per period, then its categories. Periods without items are left out.
function GoalsBody({ goals, today }: { goals: Remote<GoalPeriod[]>; today: string }) {
  const bars = useMemo(() => (goals.data ? goalProgress(goals.data, today) : []), [goals.data, today])
  if (goals.failed && !goals.data) return <p className="ov-quiet">Goals are unavailable right now.</p>
  if (!goals.data) return <Loading rows={3} />
  if (bars.length === 0) return <p className="ov-quiet">No goals with items for this year or half yet.</p>
  return (
    <div>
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
  )
}

export function GoalsPanel({ goals, today, onOpen }: { goals: Remote<GoalPeriod[]>; today: string; onOpen: () => void }) {
  return (
    <Panel title="Goals" onOpen={onOpen} className="ov-goals">
      <div className="ov-scroll"><GoalsBody goals={goals} today={today} /></div>
    </Panel>
  )
}
