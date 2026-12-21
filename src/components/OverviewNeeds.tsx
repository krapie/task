import { useMemo } from 'react'
import { timeAgo } from '../lib/format'
import { overdueTodos } from '../lib/overview'
import type { MailThread, MailUnreadCounts, TodoItem } from '../types'
import { Panel } from './OverviewPanel'
import { Loading } from './Ui'

// The Overview's panel about what needs the owner.

const OVERDUE_LIMIT = 5
const MAIL_LIMIT = 3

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
