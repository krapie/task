// The News tab's sidebar filter, remembered per browser. Overview writes it too, so a section label there opens News on that category.
export type NewsFilter = { kind: 'all' | 'flagged' } | { kind: 'category' | 'source'; id: string }

const FILTER_KEY = 'task_news_filter'

export function readNewsFilter(): NewsFilter {
  try {
    const v = JSON.parse(localStorage.getItem(FILTER_KEY) ?? 'null')
    if (v && (v.kind === 'all' || v.kind === 'flagged')) return { kind: v.kind }
    if (v && (v.kind === 'category' || v.kind === 'source') && typeof v.id === 'string') return { kind: v.kind, id: v.id }
  } catch { /* an unreadable value means no saved filter */ }
  return { kind: 'all' }
}

export function writeNewsFilter(f: NewsFilter): void {
  try { localStorage.setItem(FILTER_KEY, JSON.stringify(f)) } catch { /* private mode: the choice just is not remembered */ }
}
