import { useState, useEffect, useRef } from 'react'
import { TASK_DATA_CHANGED } from '../lib/assistantStore'
import { api } from '../lib/api'
import type { GoalPeriod, GoalCategory, GoalItem } from '../types'
import { notifyError } from '../lib/notify'
import { Empty, Loading } from './Ui'
import { ChevronDownIcon, ChevronUpIcon } from './RoutineBoard'

function currentHalf(): { year: number; half: 1 | 2 } {
  const now = new Date()
  return { year: now.getFullYear(), half: now.getMonth() < 6 ? 1 : 2 }
}

// Category names are matched loosely so an annual "Career" and a half-year
// "career " roll up under one heading in the consolidated Year view.
const normName = (s: string) => s.trim().toLowerCase()

interface RollupItem {
  item: GoalItem
  half: 1 | 2
}

// Groups the selected year's H1/H2 goal items by category name for the Year
// column: `byName` merges into matching annual categories, `extras` are
// half-only categories rendered read-only after the annual ones.
function buildYearRollup(
  annual: GoalPeriod | null,
  h1: GoalPeriod | null,
  h2: GoalPeriod | null,
): { byName: Map<string, RollupItem[]>; extras: { name: string; items: RollupItem[] }[] } {
  const byName = new Map<string, RollupItem[]>()
  const displayName = new Map<string, string>()
  for (const [p, half] of [[h1, 1], [h2, 2]] as const) {
    if (!p) continue
    for (const cat of p.categories) {
      const key = normName(cat.name)
      if (!byName.has(key)) { byName.set(key, []); displayName.set(key, cat.name) }
      const arr = byName.get(key)!
      for (const it of cat.items) arr.push({ item: it, half })
    }
  }
  const annualKeys = new Set((annual?.categories ?? []).map(c => normName(c.name)))
  const extras = [...byName.entries()]
    .filter(([key]) => !annualKeys.has(key))
    .map(([key, items]) => ({ name: displayName.get(key)!, items }))
  return { byName, extras }
}

// Up / down for the entries of one category (Goals and Retro). The screen changes at once; the order saves run one after
// another, so quick presses cannot land out of order. After a failed save the caller reads the server's order again,
// once no queued save is left that could change it afterwards.
export function useItemOrder(category: GoalCategory, onChange: (c: GoalCategory) => void, onSaveFailed: () => void) {
  const saving = useRef(Promise.resolve())
  const queued = useRef(0)
  const failed = useRef(false)

  function swap(from: number, to: number) {
    const items = [...category.items]
    ;[items[from], items[to]] = [items[to], items[from]]
    onChange({ ...category, items })
    queued.current += 1
    saving.current = saving.current
      .then(() => api.goals.reorderItems(category.id, items.map(i => i.id)))
      .catch(e => { failed.current = true; notifyError(e) })
      .finally(() => {
        queued.current -= 1
        if (queued.current === 0 && failed.current) {
          failed.current = false
          onSaveFailed()
        }
      })
  }

  return (index: number) => ({
    up: index > 0 ? () => swap(index, index - 1) : undefined,
    down: index < category.items.length - 1 ? () => swap(index, index + 1) : undefined,
  })
}

interface GoalViewProps {
  isAuth: boolean
}

type MobileTab = 'general' | 'year' | 'half'

// Temporarily off: hides the General (bucket-list) column and stops creating its period.
// Existing general goals stay in the database; set to true to bring the column back.
const SHOW_GENERAL_GOALS = false

export function GoalView({ isAuth }: GoalViewProps) {
  const [periods, setPeriods] = useState<GoalPeriod[]>([])
  const [selectedYear, setSelectedYear] = useState(() => currentHalf().year)
  const [selectedHalf, setSelectedHalf] = useState<1 | 2>(() => currentHalf().half)
  const [mobileTab, setMobileTab] = useState<MobileTab>('half')
  const [addingYear, setAddingYear] = useState(false)
  const [newYearVal, setNewYearVal] = useState('')
  const [loading, setLoading] = useState(true)
  const yearInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (addingYear) yearInputRef.current?.focus()
  }, [addingYear])

  useEffect(() => {
    if (!isAuth) { setLoading(false); return }
    api.goals.getAll()
      .then(async loaded => {
        setPeriods(loaded)
        // The general (bucket-list) period is always shown next to the
        // half-year goals, so make sure it exists from the first visit
        // instead of requiring an explicit "initialize" step.
        if (SHOW_GENERAL_GOALS && !loaded.some(p => p.kind === 'general')) {
          const general = await api.goals.getOrCreateGeneral()
          setPeriods(prev => [...prev, general])
        }
      })
      .catch(notifyError)
      .finally(() => setLoading(false))
  }, [isAuth])

  const halfPeriod = periods.find(p => p.kind === 'half' && p.year === selectedYear && p.half === selectedHalf) ?? null
  const yearPeriod = periods.find(p => p.kind === 'year' && p.year === selectedYear) ?? null
  const h1Period = periods.find(p => p.kind === 'half' && p.year === selectedYear && p.half === 1) ?? null
  const h2Period = periods.find(p => p.kind === 'half' && p.year === selectedYear && p.half === 2) ?? null
  const generalPeriod = periods.find(p => p.kind === 'general') ?? null

  const allYears = Array.from(new Set([
    ...periods.filter(p => p.kind === 'half' || p.kind === 'year').map(p => p.year as number),
    currentHalf().year,
  ])).sort((a, b) => a - b)

  function insertPeriod(p: GoalPeriod) {
    setPeriods(prev => [p, ...prev].sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || (b.half ?? 0) - (a.half ?? 0)))
  }

  async function handleCreateHalf() {
    try {
      insertPeriod(await api.goals.createPeriod(selectedYear, selectedHalf))
    } catch (e) { notifyError(e) }
  }

  async function handleCreateYear() {
    try {
      insertPeriod(await api.goals.createPeriod(selectedYear))
    } catch (e) { notifyError(e) }
  }

  async function handleAddYear(e: React.FormEvent) {
    e.preventDefault()
    const year = parseInt(newYearVal, 10)
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return
    try {
      if (!periods.some(p => (p.kind === 'half' || p.kind === 'year') && p.year === year)) {
        insertPeriod(await api.goals.createPeriod(year))
      }
      setSelectedYear(year)
      setNewYearVal('')
      setAddingYear(false)
    } catch (err) { notifyError(err) }
  }

  function updatePeriod(updated: GoalPeriod) {
    setPeriods(prev => prev.map(p => p.id === updated.id ? updated : p))
  }

  // After a failed order save the screen may no longer match the server: read it again.
  function reload() {
    api.goals.getAll().then(setPeriods).catch(notifyError)
  }

  // The Assistant changed a goal (or the owner pressed Undo on its card): read the goals again.
  useEffect(() => {
    if (!isAuth) return
    const onChanged = () => { api.goals.getAll().then(setPeriods).catch(notifyError) }
    window.addEventListener(TASK_DATA_CHANGED, onChanged)
    return () => window.removeEventListener(TASK_DATA_CHANGED, onChanged)
  }, [isAuth])

  function renderScopedBody(period: GoalPeriod | null, label: string, onInit: () => void) {
    if (loading) return <div className="goal-empty"><Loading /></div>
    if (!period) {
      return (
        <div className="goal-empty-state">
          <Empty icon="flag" title={`No goals for ${label}`} hint="Start a list to track what you want to get done." action={{ label: `Initialize ${label}`, onClick: onInit }} />
        </div>
      )
    }
    return <PeriodContent period={period} onUpdate={updatePeriod} onSaveFailed={reload} />
  }

  function renderYearBody() {
    if (loading) return <div className="goal-empty"><Loading /></div>
    if (!yearPeriod) {
      return (
        <div className="goal-empty-state">
          <Empty icon="flag" title={`No goals for ${selectedYear}`} hint="Start a list to track what you want to get done this year." action={{ label: `Initialize ${selectedYear}`, onClick: handleCreateYear }} />
        </div>
      )
    }
    const rollup = buildYearRollup(yearPeriod, h1Period, h2Period)
    return (
      <PeriodContent
        period={yearPeriod}
        onUpdate={updatePeriod}
        onSaveFailed={reload}
        rollupByName={rollup.byName}
        readOnlyExtras={rollup.extras}
      />
    )
  }

  const mobileTabs: { key: MobileTab; label: string }[] = [
    ...(SHOW_GENERAL_GOALS ? [{ key: 'general' as const, label: 'General' }] : []),
    { key: 'year', label: 'Year' },
    { key: 'half', label: 'Half' },
  ]

  return (
    <div className="goal-view">
      <div className="goal-year-bar">
        <div className="goal-year-tabs">
          {allYears.map(y => (
            <button
              key={y}
              className={`goal-year-btn${y === selectedYear ? ' goal-year-active' : ''}`}
              onClick={() => setSelectedYear(y)}
            >{y}</button>
          ))}
          {addingYear ? (
            <form className="goal-add-year-form" onSubmit={handleAddYear}>
              <input
                ref={yearInputRef}
                className="goal-add-year-input"
                type="number"
                value={newYearVal}
                onChange={e => setNewYearVal(e.target.value)}
                placeholder="Year"
                onBlur={() => { setAddingYear(false); setNewYearVal('') }}
                onKeyDown={e => { if (e.key === 'Escape') { setAddingYear(false); setNewYearVal('') } }}
              />
            </form>
          ) : (
            <button
              className="goal-add-year-btn"
              onClick={() => setAddingYear(true)}
              title="Add year"
            >+</button>
          )}
        </div>
      </div>

      <div className="goal-mobile-switcher">
        {mobileTabs.map(t => (
          <button
            key={t.key}
            className={`goal-mobile-tab${mobileTab === t.key ? ' goal-mobile-tab-active' : ''}`}
            onClick={() => setMobileTab(t.key)}
          >{t.label}</button>
        ))}
      </div>

      <div className={`goal-columns goal-mobile-${mobileTab}`}>
        {SHOW_GENERAL_GOALS && (
          <div className="goal-general-column">
            <div className="goal-period-bar goal-general-bar">
              <span className="goal-general-label">General goals</span>
            </div>
            <div className="goal-body">
              {loading || !generalPeriod ? (
                <div className="goal-empty"><Loading /></div>
              ) : (
                <PeriodContent period={generalPeriod} onUpdate={updatePeriod} onSaveFailed={reload} />
              )}
            </div>
          </div>
        )}

        <div className="goal-year-column">
          <div className="goal-period-bar goal-general-bar">
            <span className="goal-general-label">Year · {selectedYear}</span>
          </div>
          <div className="goal-body">
            {renderYearBody()}
          </div>
        </div>

        <div className="goal-half-column">
          <div className="goal-period-bar">
            <span className="goal-general-label">Half</span>
            <div className="goal-half-tabs">
              <button
                className={`goal-half-btn${selectedHalf === 1 ? ' goal-half-active' : ''}`}
                onClick={() => setSelectedHalf(1)}
              >H1</button>
              <button
                className={`goal-half-btn${selectedHalf === 2 ? ' goal-half-active' : ''}`}
                onClick={() => setSelectedHalf(2)}
              >H2</button>
            </div>
          </div>
          <div className="goal-body">
            {renderScopedBody(halfPeriod, `${selectedYear} H${selectedHalf}`, handleCreateHalf)}
          </div>
        </div>
      </div>
    </div>
  )
}

interface PeriodContentProps {
  period: GoalPeriod
  onUpdate: (p: GoalPeriod) => void
  onSaveFailed: () => void
  // Year column only: read-only half-year items merged in by category name,
  // plus half-only categories rendered after the editable ones.
  rollupByName?: Map<string, RollupItem[]>
  readOnlyExtras?: { name: string; items: RollupItem[] }[]
}

function PeriodContent({ period, onUpdate, onSaveFailed, rollupByName, readOnlyExtras }: PeriodContentProps) {
  const [addingCategory, setAddingCategory] = useState(false)
  const [newCatName, setNewCatName] = useState('')
  const catInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (addingCategory) catInputRef.current?.focus()
  }, [addingCategory])

  async function handleAddCategory(e: React.FormEvent) {
    e.preventDefault()
    if (!newCatName.trim()) return
    try {
      const cat = await api.goals.createCategory(period.id, newCatName.trim())
      onUpdate({ ...period, categories: [...period.categories, cat] })
      setNewCatName('')
      setAddingCategory(false)
    } catch (e) { notifyError(e) }
  }

  function updateCategory(updated: GoalCategory) {
    onUpdate({ ...period, categories: period.categories.map(c => c.id === updated.id ? updated : c) })
  }

  async function handleDeleteCategory(catId: string) {
    try {
      await api.goals.deleteCategory(catId)
      onUpdate({ ...period, categories: period.categories.filter(c => c.id !== catId) })
    } catch (e) { notifyError(e) }
  }

  return (
    <div className="goal-period-content">
      {period.categories.map(cat => (
        <CategoryBlock
          key={cat.id}
          category={cat}
          onUpdate={updateCategory}
          onSaveFailed={onSaveFailed}
          onDelete={() => handleDeleteCategory(cat.id)}
          rollupItems={rollupByName?.get(normName(cat.name))}
        />
      ))}

      {readOnlyExtras?.map(ex => (
        <CategoryBlock
          key={`ro-${ex.name}`}
          readOnly
          category={{ id: `ro-${ex.name}`, period_id: period.id, name: ex.name, position: 0, items: [] }}
          onUpdate={() => {}}
          onSaveFailed={onSaveFailed}
          onDelete={() => {}}
          rollupItems={ex.items}
        />
      ))}

      {addingCategory ? (
        <form className="goal-add-cat-form" onSubmit={handleAddCategory}>
          <input
            ref={catInputRef}
            className="goal-cat-input"
            value={newCatName}
            onChange={e => setNewCatName(e.target.value)}
            placeholder="Category name"
            onKeyDown={e => { if (e.key === 'Escape') { setAddingCategory(false); setNewCatName('') } }}
          />
          <button type="submit" className="goal-add-confirm">Add</button>
          <button type="button" className="goal-add-cancel" onClick={() => { setAddingCategory(false); setNewCatName('') }}>Cancel</button>
        </form>
      ) : (
        <button className="goal-add-cat-btn" onClick={() => setAddingCategory(true)}>
          + Add category
        </button>
      )}
    </div>
  )
}

interface CategoryBlockProps {
  category: GoalCategory
  onUpdate: (c: GoalCategory) => void
  onSaveFailed: () => void
  onDelete: () => void
  // Read-only half-year items shown under this category in the Year column.
  rollupItems?: RollupItem[]
  // Half-only category: no name edit, delete, or add-item; rollupItems only.
  readOnly?: boolean
}

function CategoryBlock({ category, onUpdate, onSaveFailed, onDelete, rollupItems, readOnly }: CategoryBlockProps) {
  const [editingName, setEditingName] = useState(false)
  const [nameVal, setNameVal] = useState(category.name)
  const [addingItem, setAddingItem] = useState(false)
  const [newItemText, setNewItemText] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)
  const itemRef = useRef<HTMLInputElement>(null)
  const moveFor = useItemOrder(category, onUpdate, onSaveFailed)

  useEffect(() => { if (editingName) nameRef.current?.focus() }, [editingName])
  useEffect(() => { if (addingItem) itemRef.current?.focus() }, [addingItem])

  async function saveName() {
    if (!nameVal.trim() || nameVal === category.name) { setEditingName(false); setNameVal(category.name); return }
    try {
      const updated = await api.goals.updateCategory(category.id, nameVal.trim())
      onUpdate({ ...category, name: updated.name })
      setEditingName(false)
    } catch (e) { notifyError(e) }
  }

  async function handleAddItem(e: React.FormEvent) {
    e.preventDefault()
    if (!newItemText.trim()) return
    try {
      const item = await api.goals.createItem(category.id, newItemText.trim())
      onUpdate({ ...category, items: [...category.items, item] })
      setNewItemText('')
    } catch (e) { notifyError(e) }
  }

  function updateItem(updated: GoalItem) {
    onUpdate({ ...category, items: category.items.map(i => i.id === updated.id ? updated : i) })
  }

  async function handleDeleteItem(itemId: string) {
    try {
      await api.goals.deleteItem(itemId)
      onUpdate({ ...category, items: category.items.filter(i => i.id !== itemId) })
    } catch (e) { notifyError(e) }
  }

  return (
    <div className={`goal-category${readOnly ? ' goal-category-readonly' : ''}`}>
      <div className="goal-cat-header">
        {editingName && !readOnly ? (
          <input
            ref={nameRef}
            className="goal-cat-name-input"
            value={nameVal}
            onChange={e => setNameVal(e.target.value)}
            onBlur={saveName}
            onKeyDown={e => { if (e.key === 'Enter') saveName(); if (e.key === 'Escape') { setEditingName(false); setNameVal(category.name) } }}
          />
        ) : readOnly ? (
          <span className="section-label goal-cat-name-btn goal-cat-name-static">{category.name}</span>
        ) : (
          <button className="section-label goal-cat-name-btn" onClick={() => setEditingName(true)}>
            {category.name}
          </button>
        )}
        {!readOnly && (
          <button className="goal-cat-delete icon-btn" onClick={onDelete} title="Delete category">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>

      <div className="goal-items">
        {category.items.map((item, i) => (
          <GoalItemRow
            key={item.id}
            item={item}
            onUpdate={updateItem}
            onDelete={() => handleDeleteItem(item.id)}
            move={moveFor(i)}
          />
        ))}

        {rollupItems?.map(({ item, half }) => (
          <RollupRow key={item.id} item={item} half={half} />
        ))}

        {!readOnly && (addingItem ? (
          <form className="goal-add-item-form" onSubmit={handleAddItem}>
            <input
              ref={itemRef}
              className="goal-item-input"
              value={newItemText}
              onChange={e => setNewItemText(e.target.value)}
              placeholder="New goal item"
              onKeyDown={e => { if (e.key === 'Escape') { setAddingItem(false); setNewItemText('') } }}
            />
            <button type="submit" className="goal-add-confirm">Add</button>
            <button type="button" className="goal-add-cancel" onClick={() => { setAddingItem(false); setNewItemText('') }}>Cancel</button>
          </form>
        ) : (
          <button className="goal-add-item-btn" onClick={() => setAddingItem(true)}>
            + Add item
          </button>
        ))}
      </div>
    </div>
  )
}

// Read-only mirror of a half-year goal item shown in the consolidated Year
// column. Reflects completed/crossed-out state but has no interactions.
function RollupRow({ item, half }: RollupItem) {
  return (
    <div className={`goal-item goal-item-readonly${item.completed ? ' goal-item-done' : ''}${item.crossed_out ? ' goal-item-crossed' : ''}`}>
      <label className="goal-item-check">
        <input type="checkbox" checked={item.completed} disabled readOnly />
        <span className="goal-check-box" />
      </label>
      <div className="goal-item-body">
        <span className={`goal-item-text${item.crossed_out ? ' goal-text-strike' : ''}`}>
          {item.text}
        </span>
        {item.note && <span className="goal-rollup-note">{item.note}</span>}
      </div>
      <span className="goal-rollup-badge">H{half}</span>
    </div>
  )
}

interface GoalItemRowProps {
  item: GoalItem
  onUpdate: (i: GoalItem) => void
  onDelete: () => void
  // A plain list entry: no checkbox and no done styling (retro Keep / Problem / Try).
  plain?: boolean
  // Up / down buttons; a missing direction is shown disabled (first and last entry).
  move?: { up?: () => void; down?: () => void }
}

export function GoalItemRow({ item, onUpdate, onDelete, plain, move }: GoalItemRowProps) {
  const done = item.completed && !plain
  const [noteVal, setNoteVal] = useState(item.note ?? '')
  const [editing, setEditing] = useState(false)
  const [textVal, setTextVal] = useState(item.text)
  const textRef = useRef<HTMLInputElement>(null)
  // Escape unmounts the input, which may still fire blur; that blur must not save.
  const cancelled = useRef(false)

  useEffect(() => {
    if (!editing) return
    textRef.current?.focus()
    textRef.current?.select()
  }, [editing])

  function startEdit() {
    setTextVal(item.text)
    cancelled.current = false
    setEditing(true)
  }

  async function saveText() {
    if (cancelled.current) return
    const text = textVal.trim()
    setEditing(false)
    if (!text || text === item.text) return
    try {
      const updated = await api.goals.updateItem(item.id, { text })
      onUpdate(updated)
    } catch (e) { notifyError(e) }
  }

  async function toggleCompleted() {
    try {
      const updated = await api.goals.updateItem(item.id, { completed: !item.completed })
      onUpdate(updated)
    } catch (e) { notifyError(e) }
  }

  async function toggleCrossedOut() {
    try {
      const updated = await api.goals.updateItem(item.id, { crossed_out: !item.crossed_out })
      onUpdate(updated)
    } catch (e) { notifyError(e) }
  }

  async function saveNote() {
    const note = noteVal.trim() || null
    if (note === (item.note ?? null)) return
    try {
      const updated = await api.goals.updateItem(item.id, { note })
      onUpdate(updated)
    } catch (e) { notifyError(e) }
  }

  return (
    <div className={`goal-item${done ? ' goal-item-done' : ''}${item.crossed_out ? ' goal-item-crossed' : ''}`}>
      {!plain && (
        <label className="goal-item-check">
          <input
            type="checkbox"
            checked={item.completed}
            onChange={toggleCompleted}
          />
          <span className="goal-check-box" />
        </label>
      )}

      <div className="goal-item-body">
        {editing ? (
          <input
            ref={textRef}
            className="goal-item-input goal-item-edit"
            value={textVal}
            onChange={e => setTextVal(e.target.value)}
            onBlur={saveText}
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') { cancelled.current = true; setEditing(false); setTextVal(item.text) }
            }}
          />
        ) : (
          <span
            className={`goal-item-text goal-item-text-edit${item.crossed_out ? ' goal-text-strike' : ''}`}
            onClick={startEdit}
            title="Click to edit"
          >
            {item.text}
          </span>
        )}
        <input
          className="goal-note-input"
          value={noteVal}
          onChange={e => setNoteVal(e.target.value)}
          placeholder="Add comment…"
          onBlur={saveNote}
          onKeyDown={e => { if (e.key === 'Enter') { e.currentTarget.blur() } }}
        />
      </div>

      {move && (
        <div className="goal-reorder">
          <button type="button" className="task-reorder-btn" onClick={move.up} disabled={!move.up} aria-label={`Move up: ${item.text}`}>
            <ChevronUpIcon />
          </button>
          <button type="button" className="task-reorder-btn" onClick={move.down} disabled={!move.down} aria-label={`Move down: ${item.text}`}>
            <ChevronDownIcon />
          </button>
        </div>
      )}

      <div className="goal-item-actions">
        {!done && (
          <button
            className={`goal-action-btn${item.crossed_out ? ' goal-action-active' : ''}`}
            onClick={toggleCrossedOut}
            title={item.crossed_out ? 'Remove strikethrough' : 'Strike through'}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 12H3.75m16.5 0H12m0 0V3.75M12 12v8.25M6.75 5.25l10.5 13.5" />
            </svg>
          </button>
        )}
        <button className="goal-action-btn goal-action-delete" onClick={onDelete} title="Delete">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  )
}
