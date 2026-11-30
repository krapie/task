// The input of the operator's show_chart tool (apps/operator src/chart-tool.js), checked again before drawing because
// it comes from a model and from stored turns: change the two together. Also the number and axis formats of a chart.
import { monthName } from './format'

export type ChartType = 'line' | 'column' | 'bar' | 'share'
export interface ChartSeries { name: string; values: (number | null)[] }
export interface ChartSpec { type: ChartType; title: string; unit?: string; x: string[]; series: ChartSeries[]; note?: string }

const LIMITS: Record<ChartType, { series: number; min: number; max: number }> = {
  line: { series: 4, min: 2, max: 120 },
  column: { series: 3, min: 1, max: 62 },
  bar: { series: 3, min: 1, max: 20 },
  share: { series: 1, min: 2, max: 12 },
}

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0

// null when the input cannot be drawn; the caller then shows the plain tool call.
export function parseChart(input: unknown): ChartSpec | null {
  const i = input as Partial<ChartSpec> | null
  if (!i || !text(i.title) || !i.type || !Object.prototype.hasOwnProperty.call(LIMITS, i.type)) return null
  const limit = LIMITS[i.type]
  const { x, series } = i
  if (!Array.isArray(x) || x.length < limit.min || x.length > limit.max || !x.every(text)) return null
  if (!Array.isArray(series) || !series.length || series.length > limit.series) return null
  const ok = series.every(s => s && text(s.name) && Array.isArray(s.values) && s.values.length === x.length
    && s.values.every(v => v === null || Number.isFinite(v)) && s.values.some(v => v !== null))
  if (!ok) return null
  if (i.type === 'share' && (series[0].values.some(v => v === null || v < 0) || !series[0].values.some(v => (v as number) > 0))) return null
  return { type: i.type, title: i.title, x, series, unit: text(i.unit) ? i.unit : undefined, note: text(i.note) ? i.note : undefined }
}

// Clean tick values (steps of 1, 2, 2.5 or 5) that cover lo..hi.
export function niceTicks(lo: number, hi: number, count = 4): number[] {
  if (hi === 0 && lo === 0) hi = 1 // all zero: the baseline stays at the bottom, no negative ticks
  if (hi === lo) {
    const pad = Math.abs(lo) * 0.05 || 1
    lo -= pad
    hi += pad
  }
  const raw = (hi - lo) / count
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = ([1, 2, 2.5, 5].map(m => m * mag).find(s => s >= raw)) ?? 10 * mag
  const first = Math.floor(lo / step + 1e-9)
  const last = Math.ceil(hi / step - 1e-9)
  return Array.from({ length: last - first + 1 }, (_, k) => Number(((first + k) * step).toPrecision(12)))
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 6 })
export const formatTick = (v: number) => compact.format(v)

// The exact figure, as the tooltip, the rows and the data table show it.
export function formatNumber(v: number | null): string {
  if (v === null) return '—'
  return v.toLocaleString('en-US', { maximumFractionDigits: v === 0 || Math.abs(v) >= 1 ? 2 : 4 })
}
export function formatValue(v: number | null, unit?: string): string {
  if (v === null || !unit) return formatNumber(v)
  return unit === '%' ? `${formatNumber(v)}%` : `${formatNumber(v)} ${unit}`
}

// Axis labels: dates drop the year (and months become names) when every label is in the same one.
export function axisLabels(x: string[]): string[] {
  const oneYear = x.every(l => l.slice(0, 4) === x[0].slice(0, 4))
  if (x.every(l => /^\d{4}-\d{2}-\d{2}$/.test(l))) return x.map(l => (oneYear ? l.slice(5) : l.slice(2)))
  if (x.every(l => /^\d{4}-(0[1-9]|1[0-2])$/.test(l))) return x.map(l => (oneYear ? monthName(l) : l.slice(2)))
  return x.map(l => (l.length > 12 ? `${l.slice(0, 11)}…` : l))
}
