import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { api } from '../lib/api'
import { timeAgo } from '../lib/format'
import {
  eventDensity, relativeDay, todayCounts, todayItems, todayString, undatedTodos, upcomingEvents,
  type DayData, type TodayItem, type TodayKind,
} from '../lib/overview'
import { useRemote } from '../lib/useRemote'
import type { CalendarEvent, MailThread, NewsDigest, MailUnreadCounts, NewsCategory, NewsItem, Slot, Template, TodoItem } from '../types'
import { writeNewsFilter } from '../lib/newsFilter'
import { DigestBody } from './OverviewDigest'
import { Ring } from './Charts'
import { Panel } from './OverviewPanel'
import OverviewSecure, { type SecureView } from './OverviewSecure'
import { Splitter } from './Splitter'
import { Empty, Loading } from './Ui'

// Today on one desktop screen, in three bands. Day band: what is left today, the next calendar events and the
// inbox (signed in). News band (signed in): one section per category. Private band
// (owner only, behind the passkey step-up): health, assets and the trader (OverviewSecure), a single row while locked.
// Today and the events come from App's own state, so a tick here is the same write as a tick on the Tasks
// board; mail is the Overview's own request.

interface Props {
  isAuth: boolean
  isOwner: boolean
  // The floating chat button sits in the bottom-right corner; the last panel keeps clear of it.
  chatButton: boolean
  ready: boolean
  templates: Record<Slot, Template[]>
  dailyData: Record<string, DayData>
  events: CalendarEvent[]
  todos: TodoItem[]
  activeSlot: Slot
  activeSlotDate: string
  rotateHour: number
  rotateMinute: number
  onToggleRoutine: (id: string) => void
  onToggleBonus: (id: string) => void
  onToggleEvent: (id: string) => void
  onToggleTodo: (id: string) => void
  onOpenTasks: () => void
  onOpenCalendar: (date: string) => void
  onOpenMail: () => void
  onOpenNews: () => void
  onOpenLife: (view: SecureView) => void
  onMailUnread: (n: number) => void
}

function CheckIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
      <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" />
    </svg>
  )
}

const GROUPS: { kind: TodayKind; label: string }[] = [
  { kind: 'event', label: 'Schedule' },
  { kind: 'routine', label: 'Routines' },
  { kind: 'bonus', label: 'Bonus' },
  { kind: 'todo', label: 'Todos' },
]

// The owner can drag the lines between the bands under the day band (desktop only; a phone stacks the panels):
// News and Private each take the height they are dragged to, kept per browser. No value = the band's
// content height, as before. Dragging a line up grows the band below it; the room comes from the bands above it
// (nearest first, down to their floors) and then from the day band, which keeps a floor that shows Today's ring
// and a few rows. A band that is shorter than its content scrolls inside.
type BandKey = 'news' | 'sec'
const BANDS: { key: BandKey; storage: string; min: number; css: string; label: string }[] = [
  { key: 'news', storage: 'kp-ov-news-h', min: 80, css: '--ov-news-h', label: 'Resize the news band' },
  { key: 'sec', storage: 'kp-ov-secure-h', min: 150, css: '--ov-secure-h', label: 'Resize the private band' },
]
const DIGEST_MAX_AGE_MS = 12 * 3_600_000
const TOP_MIN = 320 // the day band's floor when no band was sized by hand
const TOP_FLOOR = 200 // ... and while one is
type Heights = Record<BandKey, number>
type Stored = Record<BandKey, number | null>
function readH(key: string): number | null {
  try {
    const v = Number(localStorage.getItem(key))
    if (Number.isFinite(v) && v > 0) return v
  } catch { /* nothing remembered */ }
  return null
}
function writeH(key: string, v: number | null) {
  try {
    if (v == null) localStorage.removeItem(key)
    else localStorage.setItem(key, String(v))
  } catch { /* the height is not remembered */ }
}

const WEEKDAY = (date: string) => {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short' })
}

export function OverviewView(p: Props) {
  // A minute tick keeps "today" right when the tab stays open across the day rotation.
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 60_000)
    return () => clearInterval(id)
  }, [])
  const today = todayString(p.rotateHour, p.rotateMinute)
  // Overdue todos ticked here stay listed (as done) until the Overview is left, so a mis-tap can be undone.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())

  const items = useMemo(
    () => todayItems(p.activeSlot, p.activeSlotDate, p.templates, p.dailyData[p.activeSlotDate], p.events, p.isAuth ? p.todos : [], today, ticked),
    [p.activeSlot, p.activeSlotDate, p.templates, p.dailyData, p.events, p.todos, p.isAuth, today, ticked],
  )
  const counts = useMemo(() => todayCounts(items), [items])
  const today_ = items.filter(i => !i.later)
  const left = today_.filter(i => !i.done).length
  const upcoming = useMemo(() => upcomingEvents(p.events, today), [p.events, today])
  const density = useMemo(() => eventDensity(p.events, today), [p.events, today])
  const densityMax = Math.max(...density.map(d => d.n), 1)
  const undated = p.isAuth ? undatedTodos(p.todos) : 0

  const mail = useRemote<{ counts: MailUnreadCounts; latest: MailThread[] }>(p.isAuth, async () => {
    const [c, latest] = await Promise.all([api.mail.unreadCounts(), api.mail.getThreads({ unread: true, category: 'general', limit: 10 })])
    return { counts: c, latest }
  })
  const generalUnread = mail.data?.counts.general
  useEffect(() => { if (generalUnread != null) p.onMailUnread(generalUnread) }, [generalUnread]) // eslint-disable-line react-hooks/exhaustive-deps

  // News is a band of its own under the day band. One section per category, in the server's order (Korea, Finance, Tech, World): the newest three, at most two per publisher.
  // A category that fails or is empty is left out, so one dead source never blanks the panel.
  const news = useRemote<{ category: NewsCategory; items: NewsItem[] }[]>(p.isAuth, async () => {
    const { categories } = await api.news.getSources()
    const sections = await Promise.all(categories.map(async category => ({
      category,
      // Ask for a few extra: "Show GN" posts are dropped here, and the section should still hold three.
      items: (await api.news.getItems({ category: category.id, perSource: 2, limit: 6 }).catch(() => [])).filter(n => !n.title.startsWith('Show GN')).slice(0, 3),
    })))
    return sections.filter(s => s.items.length > 0)
  })

  // A summary of the last day's news replaces the lists while it is fresh (under 12 hours old); without one the lists stay.
  const digest = useRemote<NewsDigest | null>(p.isAuth, () => api.news.getDigest())
  const digestFresh = digest.data && Date.now() - Date.parse(digest.data.generated_at) < DIGEST_MAX_AGE_MS ? digest.data : null

  const toggle = (i: TodayItem) => {
    if (i.kind === 'event') p.onToggleEvent(i.id)
    else if (i.kind === 'routine') p.onToggleRoutine(i.id)
    else if (i.kind === 'bonus') p.onToggleBonus(i.id)
    else { setTicked(prev => new Set(prev).add(i.id)); p.onToggleTodo(i.id) }
  }

  const row = (i: TodayItem) => (
    <li key={`${i.kind}:${i.id}`} className="ov-row">
      <button
        type="button"
        className={`task-checkbox${i.done ? ' checked' : ''}`}
        onClick={() => toggle(i)}
        aria-label={i.done ? 'Mark incomplete' : 'Mark complete'}
      ><CheckIcon /></button>
      <button type="button" className={`ov-row-text${i.done ? ' done' : ''}`} onClick={p.onOpenTasks}>{i.text}</button>
      {i.meta && <span className={`ov-meta${i.overdue ? ' ov-late' : ''}`}>{i.meta}</span>}
    </li>
  )

  const doneAll = today_.length > 0 && left === 0

  // Band heights: what the owner dragged them to (`stored`), and what each band measures now (`hs`).
  const ovRef = useRef<HTMLDivElement>(null)
  const [boxH, setBoxH] = useState(0)
  const [hs, setHs] = useState<Heights>({ news: 0, sec: 0 })
  const [stored, setStored] = useState<Stored>(() => ({ news: readH(BANDS[0].storage), sec: readH(BANDS[1].storage) }))
  useLayoutEffect(() => {
    const el = ovRef.current
    if (!el) return
    const band = (k: BandKey) => el.querySelector<HTMLElement>({ news: '.ov-newsband', sec: '.ov-secure' }[k])
    const measure = () => {
      setBoxH(el.clientHeight)
      const next = { news: band('news')?.offsetHeight ?? 0, sec: band('sec')?.offsetHeight ?? 0 }
      setHs(prev => (prev.news === next.news && prev.sec === next.sec ? prev : next))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    BANDS.forEach(b => { const n = band(b.key); if (n) ro.observe(n) })
    return () => ro.disconnect()
  }, [news.data, news.failed, p.isAuth, p.isOwner, digestFresh])

  const sized = (k: BandKey) => stored[k] != null && hs[k] > 0
  const anyFixed = BANDS.some(b => sized(b.key))
  const floor = anyFixed ? TOP_FLOOR : TOP_MIN
  // A stored height is kept inside what the window holds now: the day band's floor, and the other bands as they are.
  const applied = (k: BandKey): number | null => {
    const v = stored[k]
    if (v == null || boxH === 0) return null
    const me = BANDS.find(b => b.key === k)!
    const others = BANDS.filter(b => b.key !== k).reduce((n, b) => n + (hs[b.key] === 0 ? 0 : sized(b.key) ? b.min : hs[b.key]), 0)
    return Math.round(Math.max(me.min, Math.min(v, boxH - floor - others)))
  }
  const heights = { news: applied('news'), sec: applied('sec') }
  const rootStyle: Record<string, string> = {}
  BANDS.forEach(b => { const h = heights[b.key]; if (h != null) rootStyle[b.css] = `${h}px` })
  if (anyFixed) rootStyle['--ov-top-min'] = `${TOP_FLOOR}px`

  // One drag moves from a snapshot taken at its first step, so growing and shrinking again in one drag is exact.
  const drag = useRef<{ hs: Heights; stored: Stored } | null>(null)
  const setBand = (k: BandKey, px: number | null, final: boolean) => {
    if (px == null) {
      drag.current = null
      setStored(s => ({ ...s, [k]: null }))
      writeH(BANDS.find(b => b.key === k)!.storage, null)
      return
    }
    const snap = drag.current ?? { hs: { ...hs }, stored: { ...stored } }
    drag.current = final ? null : snap
    const i = BANDS.findIndex(b => b.key === k)
    const next: Stored = { ...snap.stored, [k]: px }
    // The line is the border between this band and the one above it: dragging it up takes the room from that band
    // first (down to its floor), then from the day band; dragging it down gives the room back to the band above
    // when the owner had sized it, else to the day band. The line above the first band borders the day band.
    const grow = px - snap.hs[k]
    const above = i > 0 && snap.hs[BANDS[i - 1].key] > 0 ? BANDS[i - 1] : null
    if (above && grow > 0) {
      const take = Math.min(grow, Math.max(0, snap.hs[above.key] - above.min))
      if (take > 0) next[above.key] = snap.hs[above.key] - take
    } else if (above && grow < 0 && snap.stored[above.key] != null) {
      next[above.key] = snap.hs[above.key] - grow
    }
    setStored(next)
    if (final) BANDS.forEach(b => { if (next[b.key] !== snap.stored[b.key]) writeH(b.storage, next[b.key]) })
  }
  const maxFor = (k: BandKey) => {
    const i = BANDS.findIndex(b => b.key === k)
    const below = BANDS.slice(i + 1).reduce((n, b) => n + hs[b.key], 0)
    const aboveMin = BANDS.slice(0, i).reduce((n, b) => n + (hs[b.key] > 0 ? Math.min(b.min, hs[b.key]) : 0), 0)
    return Math.max(BANDS[i].min, boxH - floor - below - aboveMin)
  }
  const splitter = (k: BandKey) => (
    <Splitter
      label={BANDS.find(b => b.key === k)!.label}
      current={() => ovRef.current?.querySelector<HTMLElement>({ news: '.ov-newsband', sec: '.ov-secure' }[k])?.offsetHeight ?? BANDS.find(b => b.key === k)!.min}
      min={BANDS.find(b => b.key === k)!.min}
      max={maxFor(k)}
      onChange={(px, final) => setBand(k, px, final)}
    />
  )

  return (
    <div
      ref={ovRef}
      className={`ov${p.chatButton ? ' ov-chat-clear' : ''}${p.isOwner ? ' ov-has-secure' : ''}`}
      style={Object.keys(rootStyle).length ? rootStyle as CSSProperties : undefined}
    >
      <div className={`ov-band ov-top${p.isAuth ? '' : ' ov-top-2'}`}>
        <Panel title="Today" count={p.ready ? (left ? `${left} left` : today_.length ? 'all done' : '') : ''} onOpen={p.onOpenTasks} className="ov-today">
          {!p.ready ? <Loading rows={6} /> : items.length === 0 ? (
            <Empty compact icon="routine" title="Nothing planned today" hint="Routines, bonus tasks, events and todos due today show up here." />
          ) : (
            <>
              {today_.length > 0 && <div className="ov-glance">
                <Ring value={today_.length - left} max={Math.max(today_.length, 1)} size={60} stroke={5} label="Done today">
                  <b className="ov-ring-n">{today_.length - left}<span>/{today_.length}</span></b>
                </Ring>
                <ul className="ov-legend">
                  {GROUPS.filter(g => counts[g.kind].total > 0).map(g => (
                    <li key={g.kind}><span>{g.label}</span><b>{counts[g.kind].done}/{counts[g.kind].total}</b></li>
                  ))}
                </ul>
              </div>}
              <div className="ov-scroll">
                {doneAll && <p className="ov-quiet">Everything for today is done.</p>}
                {GROUPS.map(g => {
                  const rows = items.filter(i => i.kind === g.kind)
                  return rows.length ? (
                    <div key={g.kind} className="ov-group">
                      <div className="ov-sub">{g.label}</div>
                      <ul className="ov-list">{rows.map(row)}</ul>
                    </div>
                  ) : null
                })}
              </div>
            </>
          )}
          {undated > 0 && (
            <button type="button" className="ov-foot" onClick={p.onOpenTasks}>
              {undated} todo{undated === 1 ? '' : 's'} without a date
            </button>
          )}
        </Panel>

        <Panel title="Upcoming events" onOpen={() => p.onOpenCalendar(today)} className="ov-events">
          {!p.ready ? <Loading rows={4} /> : (
            <>
              <div className="ov-density" aria-label="Events in the next 14 days">
                {density.map(d => (
                  <span key={d.date} className="ov-density-col" title={`${d.date}: ${d.n} event${d.n === 1 ? '' : 's'}`}>
                    <span className="ov-density-bar" style={{ height: `${d.n ? 20 + (d.n / densityMax) * 80 : 8}%`, opacity: d.n ? 1 : 0.35 }} />
                  </span>
                ))}
                <span className="ov-density-note">next 14 days</span>
              </div>
              {upcoming.length === 0 ? <p className="ov-quiet">No events in the next 60 days.</p> : (
                <ul className="ov-list ov-scroll">
                  {upcoming.map((e, i) => (
                    <li key={e.id}>
                      <button type="button" className="ov-event" onClick={() => p.onOpenCalendar(e.date)}>
                        <span className={`ov-tile${upcoming[i - 1]?.date === e.date ? ' ov-tile-same' : ''}`}>
                          <i>{WEEKDAY(e.date)}</i><b>{Number(e.date.slice(8))}</b>
                        </span>
                        <span className="ov-event-body">
                          <span className="ov-event-title">{e.title}</span>
                          <span className="ov-meta">{[e.meta, relativeDay(e.date, today)].filter(Boolean).join(' · ')}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Panel>

        {p.isAuth && (
          <Panel title="Inbox" onOpen={p.onOpenMail} className="ov-inbox">
            {mail.failed && !mail.data ? <p className="ov-quiet">Mail is unavailable right now.</p>
              : !mail.data ? <Loading rows={4} />
              : (
                <>
                  <div className="ov-unread">
                    <b>{mail.data.counts.general}</b>
                    <span>unread{mail.data.counts.others > 0 ? ` · ${mail.data.counts.others} in Others` : ''}</span>
                  </div>
                  {mail.data.latest.length === 0 ? <p className="ov-quiet">No unread mail.</p> : (
                    <ul className="ov-list ov-scroll">
                      {mail.data.latest.map(t => {
                        const from = t.from_name || t.from_address
                        return (
                          <li key={t.id}>
                            <button type="button" className="ov-mailrow" onClick={p.onOpenMail}>
                              <span className="ov-avatar" aria-hidden="true">{from.trim().charAt(0).toUpperCase() || '?'}</span>
                              <span className="ov-mailbody">
                                <span className="ov-mailtop"><b>{from}</b><span className="ov-meta">{timeAgo(t.received_at)}</span></span>
                                <span className="ov-mailsubject">{t.subject || '(no subject)'}</span>
                              </span>
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </>
              )}
          </Panel>
        )}
      </div>

      {p.isAuth && (digestFresh || !(news.data && news.data.length === 0)) && (
        <div className={`ov-band ov-newsband${heights.news != null ? ' ov-fixed' : ''}`}>
          <Panel title="News" count={digestFresh ? `AI summary · ${timeAgo(digestFresh.generated_at)}` : ''} onOpen={p.onOpenNews} className="ov-news">
            {digestFresh ? <DigestBody digest={digestFresh} />
              : news.failed && !news.data ? <p className="ov-quiet">News is unavailable right now.</p>
              : !news.data ? <Loading rows={3} />
              : (
                <div className="ov-newscols">
                  {news.data.map(({ category, items }) => (
                    <div key={category.id} className="ov-group">
                      <button
                        className="ov-sub ov-sub-link"
                        onClick={() => { writeNewsFilter({ kind: 'category', id: category.id }); p.onOpenNews() }}
                      >{category.name}</button>
                      <ul className="ov-list">
                        {items.map(n => (
                          <li key={n.link}>
                            <a className="ov-mailrow ov-newsrow" href={n.link} target="_blank" rel="noopener noreferrer">
                              <span className="ov-mailbody">
                                <span className="ov-newstitle">{n.title}</span>
                                <span className="ov-meta">{[n.source ?? n.author, n.published && timeAgo(n.published)].filter(Boolean).join(' · ')}</span>
                              </span>
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
          </Panel>
          {splitter('news')}
        </div>
      )}

      {p.isOwner && <OverviewSecure isAuth={p.isAuth} onOpen={p.onOpenLife} fixed={heights.sec != null} splitter={splitter('sec')} />}
    </div>
  )
}
