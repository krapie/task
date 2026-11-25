// What survives a lock or an app restart about the step-up session: one number in localStorage, never a token.
//   absent   nothing to restore, nothing owed
//   > 0      touch devices: when the app was last on screen while unlocked
//   0        a lock was asked for and auth has not confirmed it yet

// How long a phone may be away from the app (screen locked, another app) and still come back unlocked.
export const AWAY_LIMIT_MS = 15 * 60_000
const KEY = 'task-step-up-seen'

// Only touch devices stay unlocked while away; a desktop locks as soon as the tab is hidden.
export const keepsOpenAway = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

// Used once localStorage has refused (private mode, full storage): this page still works, a restart just locks.
let fallback: number | null = null
let broken = false

export function readMarker(): number | null {
  if (broken) return fallback
  try {
    const raw = localStorage.getItem(KEY)
    if (raw === null) return null
    const n = Number(raw)
    return Number.isFinite(n) ? n : 0
  } catch {
    return fallback
  }
}

export function writeMarker(at: number | null) {
  fallback = at
  try {
    if (at === null) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, String(at))
  } catch { broken = true /* the fallback holds it from here on */ }
}

// A time in the future (the clock was set back) counts as lapsed too; 0 (lock owed) always does.
export function lapsed(at: number): boolean {
  const away = Date.now() - at
  return away > AWAY_LIMIT_MS || away < -60_000
}
