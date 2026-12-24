// Types for server/streaks.js, so the staging mocks (src/mocks) can run the real computation.
import type { RoutineHistory } from '../src/types'

export function routineHistory(input: {
  templates: { id: string; slot: string; created_at: number }[]
  completions: Set<string>
  skips: Set<string>
  daysOff: Set<string>
  workWeek: string
  today: string
  date?: string
  weeks?: number
  timeZone?: string
}): RoutineHistory
export function parseDate(s: string): number
export function fmtDate(ms: number): string
export function localDate(ms: number, timeZone: string): string
