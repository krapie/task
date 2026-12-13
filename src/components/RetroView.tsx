import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import { notify, notifyError, promptDialog } from '../lib/notify'
import type { GoalCategory, GoalItem, GoalPeriod } from '../types'
import { GoalItemRow } from './GoalView'
import { RetroReview, reviewGroups } from './RetroReview'
import { Empty, Loading } from './Ui'

// Yearly retrospective (Keep / Problem / Try / Action Items). Stored as a goal period of kind 'retro'; each section is a
// fixed category, each entry a goal item (text, comment, crossed out when dropped). Only Action items have a checkbox.
const RETRO_SECTION_NAMES = ['Keep', 'Problem', 'Try', 'Action Items'] as const
type RetroSectionName = (typeof RETRO_SECTION_NAMES)[number]
const SECTION_LABEL: Record<RetroSectionName, string> = { Keep: 'Keep', Problem: 'Problem', Try: 'Try', 'Action Items': 'Action items' }
const sectionHint = (name: RetroSectionName, year: number) =>
  name === 'Keep' ? 'What went well' : name === 'Problem' ? 'What fell short' : name === 'Try' ? 'Worth trying' : `What to do in ${year + 1}`
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export function RetroView() {
  const thisYear = new Date().getFullYear()
  const [periods, setPeriods] = useState<GoalPeriod[] | null>(null)
  // Open on the year being looked back on: the previous one until June, this one from July.
  const lookBack = new Date().getMonth() < 6 ? thisYear - 1 : thisYear
  const [year, setYear] = useState(lookBack)
  // null until picked: Review when the year has something to check, else KPT.
  const [picked, setPicked] = useState<'review' | 'kpt' | null>(null)

  useEffect(() => {
    api.goals.getAll()
      .then(all => {
        setPeriods(all)
        const hasContent = all.some(p => p.kind === 'retro' && p.year === lookBack) || reviewGroups(all, lookBack).length > 0
        // Leave a year picked while loading alone.
        if (!hasContent) setYear(y => (y === lookBack ? thisYear : y))
      })
      .catch(e => { notifyError(e); setPeriods([]) })
  }, [lookBack, thisYear])

  // A tab for every year with a retro, every past year with something to review, the open year and this one.
  const years = useMemo(() => {
    const all = periods ?? []
    const listed = all
      .map(p => p.year)
      .filter((y): y is number => y != null)
      .filter(y => all.some(p => p.kind === 'retro' && p.year === y) || (y <= thisYear && reviewGroups(all, y).length > 0))
    return Array.from(new Set([...listed, year, thisYear])).sort((a, b) => a - b)
  }, [periods, year, thisYear])
  const period = periods?.find(p => p.kind === 'retro' && p.year === year)

  const tab = picked ?? (periods && reviewGroups(periods, year).length === 0 ? 'kpt' : 'review')

  function showYear(y: number) {
    setYear(y)
    setPicked(null)
  }

  function putPeriod(p: GoalPeriod) {
    setPeriods(prev => [...(prev ?? []).filter(x => x.id !== p.id), p])
  }

  async function start(y: number) {
    try {
      putPeriod(await api.goals.getOrCreateRetro(y))
      setYear(y)
      setPicked('kpt')
    } catch (e) { notifyError(e) }
  }

  // After a failed save the screen may no longer match the server: read it again.
  function reload() {
    api.goals.getAll().then(setPeriods).catch(notifyError)
  }

  function updateItem(item: GoalItem) {
    setPeriods(prev => prev?.map(p => ({
      ...p,
      categories: p.categories.map(c => ({ ...c, items: c.items.map(i => (i.id === item.id ? item : i)) })),
    })) ?? prev)
  }

  async function addYear() {
    const v = await promptDialog({ title: 'New retro year', body: 'Which year is it for?', placeholder: String(thisYear), confirmLabel: 'Create' })
    const y = parseInt(v ?? '', 10)
    if (!Number.isInteger(y) || y < 2000 || y > 2100) { if (v) notify('Enter a year between 2000 and 2100', 'error'); return }
    await start(y)
  }

  function updateCategory(c: GoalCategory) {
    if (!period) return
    putPeriod({ ...period, categories: period.categories.map(x => (x.id === c.id ? c : x)) })
  }

  return (
    <div className="goal-view retro-view">
      <div className="goal-year-bar retro-bar">
        <div className="goal-year-tabs">
          {years.map(y => (
            <button key={y} className={`goal-year-btn${y === year ? ' goal-year-active' : ''}`} onClick={() => showYear(y)}>{y}</button>
          ))}
          <button className="goal-add-year-btn" onClick={addYear} title="Add year">+</button>
        </div>
        <div className="goal-half-tabs" role="group" aria-label="Retro view">
          {(['review', 'kpt'] as const).map(t => (
            <button key={t} className={`goal-half-btn${tab === t ? ' goal-half-active' : ''}`} aria-pressed={tab === t} onClick={() => setPicked(t)}>
              {t === 'kpt' ? 'KPT' : 'Review'}
            </button>
          ))}
        </div>
      </div>

      <div className="retro-body">
        {periods === null ? (
          <Loading rows={4} />
        ) : tab === 'review' ? (
          // Keyed by year so comment drafts never carry over between years.
          <RetroReview key={year} periods={periods} year={year} onItemChange={updateItem} />
        ) : !period ? (
          <Empty
            icon="flag"
            title={`No retro for ${year}`}
            hint="Keep, Problem, Try and Action items for the year. Start a blank one."
            action={{ label: `Start ${year} retro`, onClick: () => { void start(year) } }}
          />
        ) : (
          <div className="retro-grid">
            {RETRO_SECTION_NAMES.map(name => {
              const category = period.categories.find(c => sameName(c.name, name))
              return category ? (
                <RetroSection key={name} name={name} year={year} category={category} onChange={updateCategory} onSaveFailed={reload} />
              ) : null
            })}
          </div>
        )}
      </div>
    </div>
  )
}

function RetroSection({ name, year, category, onChange, onSaveFailed }: { name: RetroSectionName; year: number; category: GoalCategory; onChange: (c: GoalCategory) => void; onSaveFailed: () => void }) {
  const [adding, setAdding] = useState(false)
  const [text, setText] = useState('')
  // Order saves run one after another, so quick presses cannot land out of order.
  const orderSave = useRef(Promise.resolve())

  function move(from: number, to: number) {
    const items = [...category.items]
    ;[items[from], items[to]] = [items[to], items[from]]
    onChange({ ...category, items })
    orderSave.current = orderSave.current
      .then(() => api.goals.reorderItems(category.id, items.map(i => i.id)))
      .catch(err => { notifyError(err); onSaveFailed() })
  }

  async function add(e: React.FormEvent) {
    e.preventDefault()
    const t = text.trim()
    if (!t) return
    try {
      const item = await api.goals.createItem(category.id, t)
      onChange({ ...category, items: [...category.items, item] })
      setText('')
    } catch (err) { notifyError(err) }
  }
  async function remove(id: string) {
    try {
      await api.goals.deleteItem(id)
      onChange({ ...category, items: category.items.filter(i => i.id !== id) })
    } catch (err) { notifyError(err) }
  }
  const update = (item: GoalItem) => onChange({ ...category, items: category.items.map(i => (i.id === item.id ? item : i)) })

  return (
    <section className="goal-category retro-section" aria-label={SECTION_LABEL[name]}>
      <div className="retro-section-head">
        <span className="section-label">{SECTION_LABEL[name]}</span>
        <span className="retro-hint">{sectionHint(name, year)}</span>
      </div>
      <div className="goal-items">
        {category.items.map((item, i) => (
          <GoalItemRow
            key={item.id}
            item={item}
            plain={name !== 'Action Items'}
            onUpdate={update}
            onDelete={() => { void remove(item.id) }}
            move={{
              up: i > 0 ? () => move(i, i - 1) : undefined,
              down: i < category.items.length - 1 ? () => move(i, i + 1) : undefined,
            }}
          />
        ))}
        {adding ? (
          <form className="goal-add-item-form" onSubmit={add}>
            <input
              className="goal-item-input"
              autoFocus
              value={text}
              onChange={e => setText(e.target.value)}
              placeholder="New entry"
              onKeyDown={e => { if (e.key === 'Escape') { setAdding(false); setText('') } }}
            />
            <button type="submit" className="goal-add-confirm">Add</button>
            <button type="button" className="goal-add-cancel" onClick={() => { setAdding(false); setText('') }}>Cancel</button>
          </form>
        ) : (
          <button className="goal-add-item-btn" onClick={() => setAdding(true)}>+ Add item</button>
        )}
      </div>
    </section>
  )
}
