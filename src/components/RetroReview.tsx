import { useState } from 'react'
import { api } from '../lib/api'
import { notifyError } from '../lib/notify'
import type { GoalItem, GoalPeriod } from '../types'
import { Empty } from './Ui'

// What a year is checked against: the Action items written in the previous year's retro, and the year's own goals
// (year, H1 and H2 periods, merged by category name). Checks and comments are saved on those same goal items.
const normName = (s: string) => s.trim().toLowerCase()

interface ReviewEntry {
  item: GoalItem
  half: 1 | 2 | null
}

interface ReviewGroup {
  key: 'actions' | 'goals'
  title: string
  sections: { name: string | null; entries: ReviewEntry[] }[]
}

export function reviewGroups(periods: GoalPeriod[], year: number): ReviewGroup[] {
  const actions = periods
    .find(p => p.kind === 'retro' && p.year === year - 1)
    ?.categories.find(c => normName(c.name) === 'action items')?.items ?? []

  const byCategory = new Map<string, { name: string; entries: ReviewEntry[] }>()
  const goalPeriods = periods
    .filter(p => (p.kind === 'year' || p.kind === 'half') && p.year === year)
    .sort((a, b) => (a.half ?? 0) - (b.half ?? 0))
  for (const p of goalPeriods) {
    for (const c of p.categories) {
      const section = byCategory.get(normName(c.name)) ?? { name: c.name, entries: [] }
      section.entries.push(...c.items.map(item => ({ item, half: p.half })))
      byCategory.set(normName(c.name), section)
    }
  }
  const goals = [...byCategory.values()].filter(s => s.entries.length > 0)

  const groups: ReviewGroup[] = []
  if (actions.length > 0) {
    groups.push({ key: 'actions', title: `From ${year - 1} · Action items`, sections: [{ name: null, entries: actions.map(item => ({ item, half: null })) }] })
  }
  if (goals.length > 0) groups.push({ key: 'goals', title: `${year} · Goals`, sections: goals })
  return groups
}

export function RetroReview({ periods, year, onItemChange }: { periods: GoalPeriod[]; year: number; onItemChange: (i: GoalItem) => void }) {
  const groups = reviewGroups(periods, year)
  if (groups.length === 0) {
    return <Empty icon="flag" title={`Nothing to review for ${year}`} hint={`Action items from the ${year - 1} retro and goals for ${year} show up here.`} />
  }
  const items = groups.flatMap(g => g.sections).flatMap(s => s.entries).map(e => e.item)

  return (
    <div>
      <p className="retro-tally">{items.filter(i => i.completed).length} of {items.length} done</p>
      <div className="retro-review-grid">
        {groups.map(g => (
          <section key={g.key} aria-label={g.title}>
            <div className="section-label">{g.title}</div>
            {g.sections.map(s => (
              <div key={s.name ?? g.key}>
                {s.name && <h3 className="retro-subhead">{s.name}</h3>}
                <div className="goal-items">
                  {s.entries.map(e => <ReviewRow key={e.item.id} entry={e} onChange={onItemChange} />)}
                </div>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  )
}

function ReviewRow({ entry: { item, half }, onChange }: { entry: ReviewEntry; onChange: (i: GoalItem) => void }) {
  const [note, setNote] = useState(item.note ?? '')

  async function save(data: Parameters<typeof api.goals.updateItem>[1]) {
    try {
      onChange(await api.goals.updateItem(item.id, data))
    } catch (e) { notifyError(e) }
  }

  return (
    <div className={`goal-item${item.completed ? ' goal-item-done' : ''}${item.crossed_out ? ' goal-item-crossed' : ''}`}>
      <label className="goal-item-check">
        {/* Checking a struck-through item also removes the strike. */}
        <input
          type="checkbox"
          aria-label={item.text}
          checked={item.completed}
          onChange={() => { void save(item.completed ? { completed: false } : { completed: true, crossed_out: false }) }}
        />
        <span className="goal-check-box" />
      </label>
      <div className="goal-item-body">
        <span className={`goal-item-text${item.crossed_out ? ' goal-text-strike' : ''}`}>{item.text}</span>
        <input
          className="goal-note-input"
          value={note}
          onChange={e => setNote(e.target.value)}
          placeholder="Add comment…"
          aria-label={`Comment on ${item.text}`}
          onBlur={() => { const v = note.trim() || null; if (v !== (item.note ?? null)) void save({ note: v }) }}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
        />
      </div>
      {half && <span className="goal-rollup-badge">H{half}</span>}
    </div>
  )
}
