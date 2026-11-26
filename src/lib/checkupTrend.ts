// Year-by-year view of the checkup reports: one row per result, one cell per report. Rules only, no
// judgement of its own: a cell's arrow is the flag stored with that report (that clinic's range).
import type { HealthReport, HealthReportMetric } from '../types'

export const TREND_YEARS = 3

export interface TrendRow {
  key: string
  section: string
  label: string
  labelKo: string | null
  unit: string | null
  mixedUnits: boolean // the reports use different units: each cell names its own, and no line is drawn
  cells: (HealthReportMetric | null)[] // oldest report first
}

// still: outside the range now and before · new: outside now only · back: was outside, now inside ·
// unjudged: was outside, the newest report gives nothing to compare with · unchecked: was outside, not
// tested in the newest report
export type WatchKind = 'still' | 'new' | 'back' | 'unjudged' | 'unchecked'

// The newest reports (the API sends newest first), returned oldest first for left-to-right columns.
export function trendReports(reports: HealthReport[]): HealthReport[] {
  return reports.slice(0, TREND_YEARS).reverse()
}

// Rows in the newest report's order; results only older reports have follow. Label and unit are the newest ones.
export function trendRows(reports: HealthReport[]): TrendRow[] {
  const rows = new Map<string, TrendRow>()
  for (let i = reports.length - 1; i >= 0; i--) {
    for (const m of reports[i].metrics) {
      let row = rows.get(m.key)
      if (!row) {
        row = { key: m.key, section: m.section, label: m.label, labelKo: m.labelKo ?? null, unit: null, mixedUnits: false, cells: reports.map(() => null) }
        rows.set(m.key, row)
      }
      row.cells[i] = m
      if (m.value != null && m.unit) {
        if (!row.unit) row.unit = m.unit
        else if (row.unit !== m.unit) row.mixedUnits = true
      }
    }
  }
  return [...rows.values()]
}

// A missing arrow means "inside" only when there was something to compare with: a number needs a numeric
// range (arrows are derived from it), a text result any stated reference.
function judged(m: HealthReportMetric): boolean {
  const range = m.refLow != null || m.refHigh != null
  return m.value != null ? range : range || !!m.refText
}

export function watchKind(row: TrendRow): WatchKind | null {
  const latest = row.cells[row.cells.length - 1]
  const before = row.cells.slice(0, -1).some(c => c?.flag)
  if (latest?.flag) return before ? 'still' : 'new'
  if (!before) return null
  if (!latest) return 'unchecked'
  return judged(latest) ? 'back' : 'unjudged'
}
