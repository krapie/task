import type { Slot, Template, Addition, Settings, ExportData, CalendarEvent, DailyEvent, TodoItem } from '../types'

const KEYS = {
  TEMPLATES: 'task_templates',
  DAILY: 'task_daily',
  SETTINGS: 'task_settings',
  EVENTS: 'calendar_events',
  EVENT_COMPLETIONS: 'calendar_event_completions',
  CACHE: 'task_cache',
}

type StoredTemplates = Record<Slot, Template[]>
type StoredDailyEntry = { additions: Addition[]; completions: string[]; skips?: string[]; dayOff?: { reason: string } | null }
type StoredDaily = Record<string, StoredDailyEntry>

const DEFAULT_SETTINGS: Settings = { rotateHour: 6, rotateMinute: 0, keepBonus: false, workWeek: 'mon-fri' }
const DEFAULT_TEMPLATES: StoredTemplates = { mon: [], tue: [], wed: [], thu: [], fri: [], weekend: [] }

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key)
    return v ? (JSON.parse(v) as T) : fallback
  } catch {
    return fallback
  }
}

function save(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value))
}

// Last server state of the signed-in user, shown at once on the next open while fresh data loads.
// Owned by one username so another SSO user on the same browser never sees it.
export interface SignedInCache {
  user: string
  settings: Settings
  templates: StoredTemplates
  todos: TodoItem[]
  events: CalendarEvent[]
  daily: Record<string, { completions: string[]; additions: Addition[]; eventCompletions: string[]; skips?: string[]; dayOff?: { reason: string } | null }>
}
const CACHE_DAYS = 7

export const storage = {
  cache: {
    get: (user: string): SignedInCache | null => {
      const c = load<SignedInCache | null>(KEYS.CACHE, null)
      if (!c || c.user !== user || !c.settings || !c.templates) return null
      return { ...c, templates: { ...DEFAULT_TEMPLATES, ...c.templates }, todos: c.todos ?? [], events: c.events ?? [], daily: c.daily ?? {} }
    },
    put: (c: SignedInCache): void => {
      const dates = Object.keys(c.daily).sort().slice(-CACHE_DAYS)
      const daily = Object.fromEntries(dates.map(d => [d, c.daily[d]]))
      try { save(KEYS.CACHE, { ...c, daily }) } catch { /* quota or private mode: the cache is optional */ }
    },
    clear: (): void => {
      try { localStorage.removeItem(KEYS.CACHE) } catch { /* ignore */ }
    },
  },

  getTemplates: (): StoredTemplates =>
    ({ ...DEFAULT_TEMPLATES, ...load<StoredTemplates>(KEYS.TEMPLATES, DEFAULT_TEMPLATES) }),

  setTemplates: (t: StoredTemplates): void => save(KEYS.TEMPLATES, t),

  getSettings: (): Settings =>
    ({ ...DEFAULT_SETTINGS, ...load<Partial<Settings>>(KEYS.SETTINGS, {}) }),

  setSettings: (s: Settings): void => save(KEYS.SETTINGS, s),

  getDaily: (slotDate: string): StoredDailyEntry => {
    const all = load<StoredDaily>(KEYS.DAILY, {})
    return all[slotDate] ?? { additions: [], completions: [] }
  },

  setDaily: (slotDate: string, data: StoredDailyEntry): void => {
    const all = load<StoredDaily>(KEYS.DAILY, {})
    all[slotDate] = data
    save(KEYS.DAILY, all)
  },

  getAdditionsForRange: (from: string, to: string): Addition[] => {
    const all = load<StoredDaily>(KEYS.DAILY, {})
    const result: Addition[] = []
    for (const [date, entry] of Object.entries(all)) {
      if (date >= from && date <= to) result.push(...entry.additions)
    }
    return result
  },

  getEvents: (): CalendarEvent[] => load<CalendarEvent[]>(KEYS.EVENTS, []),

  setEvents: (events: CalendarEvent[]): void => save(KEYS.EVENTS, events),

  getEventCompletionsForDate: (slotDate: string): string[] => {
    const all = load<Record<string, string[]>>(KEYS.EVENT_COMPLETIONS, {})
    return all[slotDate] ?? []
  },

  toggleEventCompletion: (eventId: string, slotDate: string, completed: boolean): void => {
    const all = load<Record<string, string[]>>(KEYS.EVENT_COMPLETIONS, {})
    const existing = all[slotDate] ?? []
    if (completed && !existing.includes(eventId)) {
      all[slotDate] = [...existing, eventId]
    } else if (!completed) {
      all[slotDate] = existing.filter(id => id !== eventId)
    }
    save(KEYS.EVENT_COMPLETIONS, all)
  },

  getEventsForDate: (slotDate: string): DailyEvent[] => {
    const events = storage.getEvents()
    const completions = new Set(storage.getEventCompletionsForDate(slotDate))
    const [, currM, currD] = slotDate.split('-').map(Number)
    const currDow = new Date(slotDate).getDay()
    const matched = events.filter(e => {
      if (!e.recurrence) return e.start_date === slotDate && e.end_date === slotDate
      const [, origM, origD] = e.start_date.split('-').map(Number)
      if (e.recurrence === 'yearly') return origM === currM && origD === currD
      if (e.recurrence === 'monthly') return origD === currD
      if (e.recurrence === 'weekly') return new Date(e.start_date).getDay() === currDow
      return false
    })
    return matched
      .sort((a, b) => (a.time ?? '99:99').localeCompare(b.time ?? '99:99'))
      .map(e => ({ id: e.id, title: e.title, time: e.time, completed: completions.has(e.id) }))
  },

  export: (): ExportData => ({
    version: 1,
    exported_at: new Date().toISOString(),
    templates: storage.getTemplates(),
    settings: storage.getSettings(),
  }),

  import: (data: ExportData, mode: 'merge' | 'replace'): void => {
    if (mode === 'replace') {
      storage.setTemplates(data.templates)
      storage.setSettings(data.settings)
      return
    }
    const existing = storage.getTemplates()
    const merged = { ...existing }
    for (const slot of Object.keys(data.templates) as Slot[]) {
      const existingTexts = new Set((existing[slot] ?? []).map(t => t.text))
      const newItems = (data.templates[slot] ?? []).filter(t => !existingTexts.has(t.text))
      merged[slot] = [...(existing[slot] ?? []), ...newItems]
    }
    storage.setTemplates(merged)
  },
}
