// When the step-up lock happens because of the app leaving the screen. One place for the whole app, so it also
// works while no step-up view is mounted.
//   desktop  hidden tab → lock at once
//   touch    hidden app → stays unlocked, covered; locks when it was away longer than AWAY_LIMIT_MS. An app
//            that was restarted inside that time (iOS ends background apps) is unlocked again without a prompt.
// The other locks (the Lock button, the end of the 1-hour passkey session) are in useStepUp.
import { api, hasAuthHint, STEP_UP_EVENT } from './api'
import { keepsOpenAway, lapsed, readMarker, writeMarker } from './stepUpMarker'

const HEARTBEAT_MS = 5000
const COVER_CLASS = 'kp-covered'

// A view's unsaved work (Notes autosave). It runs before a lock and when the app leaves the screen, and must
// start its request synchronously: the token may be cleared right after.
const beforeLock = new Set<() => void>()
export function addBeforeLock(fn: () => void): () => void {
  beforeLock.add(fn)
  return () => { beforeLock.delete(fn) }
}
const saveWork = () => beforeLock.forEach(fn => fn())

export function lockStepUp() {
  saveWork()
  api.passkey.lock()
  api.assets.clearToken()
}

// Nothing private in the app-switcher picture (best effort: the system decides when it takes it).
const cover = () => document.documentElement.classList.add(COVER_CLASS)

// Whether auth's "signed in" hint cookie was there at the unlock. If it disappears, the owner signed out somewhere
// else (another tab, the account page), which a phone that stays unlocked would not notice.
let signedIn = false

// Touch only: lock if the app was away too long, else note that it is on screen. The check comes before the
// note, so a timer that fires first after the phone wakes up cannot hide how long it slept.
function check() {
  if (!keepsOpenAway()) return
  // A token that ran out while away is dropped now, so the views are empty before the cover goes.
  if (!api.assets.hasToken()) { api.assets.clearToken(); return }
  const at = readMarker()
  if (at === null || lapsed(at) || (signedIn && !hasAuthHint())) lockStepUp()
  else if (!document.hidden) writeMarker(Date.now())
}

function onHidden() {
  if (!keepsOpenAway()) { lockStepUp(); return }
  saveWork()
  if (!api.assets.hasToken()) return
  const at = readMarker()
  if (at !== null && !lapsed(at)) writeMarker(Date.now()) // the moment of leaving
  cover()
}

function onVisible() {
  check()
  void api.passkey.restore()
  // Uncover after React has painted the result of a lock, so old values do not flash.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!document.hidden) document.documentElement.classList.remove(COVER_CLASS)
  }))
}

// Called once at startup, before React renders.
export function startStepUpSession() {
  document.addEventListener('visibilitychange', () => (document.hidden ? onHidden() : onVisible()))
  setInterval(check, HEARTBEAT_MS)
  // Registered here, so it runs before any view renders the unlock.
  window.addEventListener(STEP_UP_EVENT, () => {
    if (!api.assets.hasToken()) return
    signedIn = hasAuthHint()
    if (keepsOpenAway() && document.hidden) cover() // an unlock that finished off screen
  })
  void api.passkey.restore()
}
