import type { Addition, CalendarEvent, GoalPeriod, RoutineDay, Slot, Template, TodoItem } from '../types'
import { addDays, diffDays, expandForDate, expandForView } from './recurrence'
import { formatDate } from './slots'

// What the Overview shows, derived from the state App already holds (no requests of its own).

export interface DayData {
  completions: string[]
  additions: Addition[]
  eventCompletions: string[]
  skips?: string[]
  dayOff?: { reason: string } | null
}

export type TodayKind = 'event' | 'routine' | 'bonus' | 'todo'

export interface TodayItem {
  kind: TodayKind
  id: string
  text: string
  done: boolean
  // Mono text on the right: an event's time, or how late a todo is.
  meta?: string
  overdue?: boolean
  // A suggestion below today's todos (due later or undated): listed, but not part of today's ring and counts.
  later?: boolean
}

// "Today" follows the day rotation like the board does: before the rotate hour it is still yesterday.
export function todayString(rotateHour = 0, rotateMinute = 0, now = new Date()): string {
  const beforeRotate = now.getHours() * 60 + now.getMinutes() < rotateHour * 60 + rotateMinute
  return formatDate(beforeRotate ? new Date(now.getTime() - 24 * 60 * 60 * 1000) : now)
}

function dueMeta(due: string, today: string): { meta: string; overdue: boolean } {
  const late = diffDays(due, today)
  return late > 0 ? { meta: `${late}d late`, overdue: true } : { meta: 'due today', overdue: false }
}

// Routines, bonus items and single-day events of one slot day, counted like the Tasks header counts them.
export function slotDay(
  slot: Slot,
  slotDate: string,
  templates: Record<Slot, Template[]>,
  day: DayData | undefined,
  events: CalendarEvent[],
) {
  const d = day ?? { completions: [], additions: [], eventCompletions: [] }
  // A day off hides every routine; bonus items and events stay.
  const routines = d.dayOff ? [] : (templates[slot] ?? []).filter(t => !d.skips?.includes(t.id))
  const dayEvents = expandForDate(events, slotDate)
    .sort((a, b) => (a.time ?? '99:99').localeCompare(b.time ?? '99:99'))
  const done = routines.filter(t => d.completions.includes(t.id)).length
    + d.additions.filter(a => a.completed).length
    + dayEvents.filter(e => d.eventCompletions.includes(e.id)).length
  const total = routines.length + d.additions.length + dayEvents.length
  return { routines, additions: d.additions, events: dayEvents, completions: d.completions, eventCompletions: d.eventCompletions, done, total }
}

// The Today list: open items first (timed events, routines, bonus, todos due), finished ones after, then a few
// later or undated todos as suggestions.
export function todayItems(
  slot: Slot,
  slotDate: string,
  templates: Record<Slot, Template[]>,
  day: DayData | undefined,
  events: CalendarEvent[],
  todos: TodoItem[],
  today: string,
  // Overdue todos ticked on the Overview stay listed (as done) until it is left, so a mis-tap can be undone.
  keep: ReadonlySet<string> = new Set(),
  laterLimit = 5,
): TodayItem[] {
  const s = slotDay(slot, slotDate, templates, day, events)
  const items: TodayItem[] = [
    ...s.events.map<TodayItem>(e => ({ kind: 'event', id: e.id, text: e.title, done: s.eventCompletions.includes(e.id), meta: e.time ?? 'all day' })),
    ...s.routines.map<TodayItem>(t => ({ kind: 'routine', id: t.id, text: t.text, done: s.completions.includes(t.id) })),
    ...s.additions.map<TodayItem>(a => ({ kind: 'bonus', id: a.id, text: a.text, done: a.completed, meta: 'bonus' })),
    ...todos
      .filter(t => t.due_date && t.due_date <= today && !(t.completed && t.due_date < today && !keep.has(t.id)))
      .sort((a, b) => (a.due_date ?? '').localeCompare(b.due_date ?? ''))
      .map<TodayItem>(t => ({ kind: 'todo', id: t.id, text: t.text, done: t.completed, ...dueMeta(t.due_date as string, today) })),
  ]
  const later = todos
    .filter(t => (!t.completed || keep.has(t.id)) && !(t.due_date && t.due_date <= today))
    .sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'))
    .slice(0, laterLimit)
    .map<TodayItem>(t => ({ kind: 'todo', id: t.id, text: t.text, done: t.completed, meta: t.due_date ? t.due_date.slice(5) : 'no date', later: true }))
  return [...items.filter(i => !i.done), ...items.filter(i => i.done), ...later]
}

export interface UpcomingEvent {
  id: string
  date: string
  title: string
  // Mono text on the right: the time, and "until MM-DD" for a multi-day event.
  meta?: string
}

const dateLabel = (date: string) => {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

// The next events from tomorrow on (today's are in the Today list), nearest first. A multi-day event
// that already started shows on tomorrow, the first day it is still running.
export function upcomingEvents(events: CalendarEvent[], today: string, limit = 10, horizonDays = 60): (UpcomingEvent & { label: string })[] {
  const start = addDays(today, 1)
  return expandForView(events, start, addDays(today, horizonDays))
    .map<UpcomingEvent>(e => {
      const date = e.start_date > start ? e.start_date : start
      return {
        id: `${e.id}:${date}`, date, title: e.title,
        meta: [e.time, e.end_date > e.start_date ? `until ${e.end_date.slice(5)}` : null].filter(Boolean).join(' · ') || undefined,
      }
    })
    .sort((a, b) => a.date.localeCompare(b.date) || (a.meta ?? '').localeCompare(b.meta ?? ''))
    .slice(0, limit)
    .map(e => ({ ...e, label: dateLabel(e.date) }))
}

export const undatedTodos = (todos: TodoItem[]) => todos.filter(t => !t.completed && !t.due_date).length

// Open and finished items per kind, for the Today ring and its legend.
export function todayCounts(items: TodayItem[]): Record<TodayKind, { done: number; total: number }> {
  const out: Record<TodayKind, { done: number; total: number }> = {
    event: { done: 0, total: 0 }, routine: { done: 0, total: 0 }, bonus: { done: 0, total: 0 }, todo: { done: 0, total: 0 },
  }
  for (const i of items) {
    if (i.later) continue
    out[i.kind].total++
    if (i.done) out[i.kind].done++
  }
  return out
}

// Events per day over the next `days` days from tomorrow (a multi-day event counts on every day it runs).
export function eventDensity(events: CalendarEvent[], today: string, days = 14): { date: string; n: number }[] {
  const start = addDays(today, 1)
  const expanded = expandForView(events, start, addDays(today, days))
  return Array.from({ length: days }, (_, i) => {
    const date = addDays(start, i)
    return { date, n: expanded.filter(e => e.start_date <= date && e.end_date >= date).length }
  })
}

// "Tomorrow", "in 3 days"
export function relativeDay(date: string, today: string): string {
  const d = diffDays(today, date)
  return d === 1 ? 'Tomorrow' : `in ${d} days`
}

// Open todos whose due date has passed, the longest overdue first.
export function overdueTodos(todos: TodoItem[], today: string): { id: string; text: string; late: number }[] {
  return todos
    .filter(t => !t.completed && t.due_date && t.due_date < today)
    .sort((a, b) => (a.due_date as string).localeCompare(b.due_date as string))
    .map(t => ({ id: t.id, text: t.text, late: diffDays(t.due_date as string, today) }))
}

// ── Routine heatmap ────────────────────────────────────────────────────────

const mondayOf = (date: string): string => {
  const [y, m, d] = date.split('-').map(Number)
  return addDays(date, -((new Date(y, m - 1, d).getDay() + 6) % 7))
}

// The first date the heatmap needs: the Monday of the week `weeks - 1` weeks back.
export const heatStart = (today: string, weeks = 4): string => addDays(mondayOf(today), -7 * (weeks - 1))

export interface HeatCell { date: string; level: 0 | 1 | 2 | 3 | 4 | 'future'; done: number; total: number; today: boolean }

// Rows are weeks (Monday first), seven cells each. Level: 0 = nothing planned or a day off, 1 = planned and none
// done, 2 = under half, 3 = at least half, 4 = all done. Today's cell uses `live` (the ticks made on this screen)
// when given, because the fetched history lags behind them.
export function heatWeeks(days: RoutineDay[], today: string, weeks = 4, live?: { done: number; total: number }): HeatCell[][] {
  const byDate = new Map(days.map(d => [d.date, d]))
  const start = heatStart(today, weeks)
  return Array.from({ length: weeks }, (_, w) => Array.from({ length: 7 }, (_, i) => {
    const date = addDays(start, w * 7 + i)
    if (date > today) return { date, level: 'future' as const, done: 0, total: 0, today: false }
    const d = byDate.get(date)
    const done = date === today && live ? live.done : (d?.done ?? 0)
    const total = date === today && live ? live.total : (d?.off ? 0 : (d?.total ?? 0))
    const level = total === 0 ? 0 : done === 0 ? 1 : done >= total ? 4 : done / total >= 0.5 ? 3 : 2
    return { date, level: level as HeatCell['level'], done, total, today: date === today }
  }))
}

// Share of routines done over the cells that had routines, as a whole percent (null without any).
export function heatPercent(cells: HeatCell[]): number | null {
  const planned = cells.filter(c => c.level !== 'future' && c.total > 0)
  const total = planned.reduce((n, c) => n + c.total, 0)
  return total ? Math.round((planned.reduce((n, c) => n + c.done, 0) / total) * 100) : null
}

// ── Goals ──────────────────────────────────────────────────────────────────

export interface GoalBar { id: string; label: string; done: number; total: number; elapsed: number; categories: { id: string; name: string; done: number; total: number }[] }

// How much of the year (or half) has passed on `today`, as a whole percent.
function periodElapsed(kind: 'year' | 'half', year: number, half: number | null | undefined, today: string): number {
  const first = kind === 'year' ? `${year}-01-01` : half === 2 ? `${year}-07-01` : `${year}-01-01`
  const next = kind === 'year' ? `${year + 1}-01-01` : half === 2 ? `${year + 1}-01-01` : `${year}-07-01`
  const span = diffDays(first, next)
  return Math.max(0, Math.min(100, Math.round((diffDays(first, today) / span) * 100)))
}

// The year's and the current half's goals, with progress per category. Crossed-out items are dropped; a period
// without any item is left out (an empty bar says nothing).
export function goalProgress(periods: GoalPeriod[], today: string): GoalBar[] {
  const year = Number(today.slice(0, 4))
  const half = Number(today.slice(5, 7)) <= 6 ? 1 : 2
  const current = periods.filter(p => (p.kind === 'year' && p.year === year) || (p.kind === 'half' && p.year === year && p.half === half))
  return current
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'year' ? -1 : 1))
    .map(p => {
      const categories = [...p.categories].sort((a, b) => a.position - b.position).map(c => {
        const items = c.items.filter(i => !i.crossed_out)
        return { id: c.id, name: c.name, done: items.filter(i => i.completed).length, total: items.length }
      }).filter(c => c.total > 0)
      return {
        id: p.id,
        label: p.kind === 'year' ? `${p.year}` : `${p.year} · H${p.half}`,
        done: categories.reduce((n, c) => n + c.done, 0),
        total: categories.reduce((n, c) => n + c.total, 0),
        elapsed: periodElapsed(p.kind === 'year' ? 'year' : 'half', year, p.half, today),
        categories,
      }
    })
    .filter(b => b.total > 0)
}

// ── Analysis (shown in place of Needs you when nothing needs the owner) ─────

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export interface RoutineAnalysis {
  weak: { day: string; percent: number } | null // the weekday done least often (needs two planned days of it)
  thisWeek: number | null
  lastWeek: number | null
  fullDays: number // days with every routine done
  plannedDays: number
}

// What the heatmap's weeks say: the weakest weekday, this week against the one before, and the days done in full.
export function routineAnalysis(allWeeks: HeatCell[][]): RoutineAnalysis {
  // Today is still going: its cell would count a half-done day against the owner, so it is left out until tomorrow.
  const weeks = allWeeks.map(w => w.map(c => (c.today ? { ...c, level: 'future' as const, done: 0, total: 0 } : c)))
  const planned = weeks.flat().filter(c => c.level !== 'future' && c.total > 0)
  const byDay = DAY_NAMES.map((day, i) => {
    const cells = planned.filter(c => weeks.some(w => w[i] === c))
    const total = cells.reduce((n, c) => n + c.total, 0)
    return { day, count: cells.length, percent: total ? Math.round((cells.reduce((n, c) => n + c.done, 0) / total) * 100) : 0 }
  }).filter(d => d.count >= 2)
  const weak = byDay.length ? byDay.reduce((a, b) => (b.percent < a.percent ? b : a)) : null
  return {
    weak: weak ? { day: weak.day, percent: weak.percent } : null,
    thisWeek: weeks.length ? heatPercent(weeks[weeks.length - 1]) : null,
    lastWeek: weeks.length > 1 ? heatPercent(weeks[weeks.length - 2]) : null,
    fullDays: planned.filter(c => c.done >= c.total).length,
    plannedDays: planned.length,
  }
}

// Progress against time: positive = ahead of the calendar, negative = behind.
export const goalPace = (b: GoalBar): number => Math.round((b.done / b.total) * 100) - b.elapsed
