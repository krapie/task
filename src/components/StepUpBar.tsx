import type { ReactNode } from 'react'
import { formatRemaining } from '../lib/useStepUp'

function LockIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z" />
    </svg>
  )
}
function EyeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
    </svg>
  )
}
function EyeSlashIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 0 0 1.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.451 10.451 0 0 1 12 4.5c4.756 0 8.774 3.162 10.066 7.498a10.522 10.522 0 0 1-4.293 5.774M6.228 6.228 3 3m3.228 3.228 3.65 3.65m7.894 7.894L21 21m-3.228-3.228-3.65-3.65m0 0a3 3 0 1 0-4.243-4.243m4.242 4.242L9.88 9.88" />
    </svg>
  )
}

interface StepUpBarProps {
  unlocked: boolean
  busy: boolean
  remaining: number
  masked: boolean
  onToggleMask: () => void
  onUnlock: () => void
  onLock: () => void
  extra?: ReactNode // a tab's own control, before Hide
  labels?: { verified: (remaining: string) => string; show: string; hide: string; lock: string }
  locked?: { chip: string; unlock: string } // the locked bar's words, when the tab shows something without the passkey
}

const LABELS: NonNullable<StepUpBarProps['labels']> = { verified: remaining => `Verified · ${remaining} left`, show: 'Show', hide: 'Hide', lock: 'Lock' }

// Top bar of the Assets and Health tabs: a passkey button while the data is
// hidden, the step-up countdown with Hide/Lock once it is shown.
export default function StepUpBar({ unlocked, busy, remaining, masked, onToggleMask, onUnlock, onLock, extra, labels = LABELS, locked = { chip: 'Data is hidden', unlock: 'Show with passkey' } }: StepUpBarProps) {
  if (!unlocked) {
    return (
      <div className="assets-topbar">
        <span className="assets-status-chip"><LockIcon /> {locked.chip}</span>
        <div className="assets-topbar-actions">
          <button className="btn-primary btn-sm" onClick={onUnlock} disabled={busy}>{locked.unlock}</button>
        </div>
      </div>
    )
  }
  return (
    <div className="assets-topbar">
      <span className="assets-status-chip">{labels.verified(formatRemaining(remaining))}</span>
      <div className="assets-topbar-actions">
        {extra}
        <button className="btn-ghost btn-sm" onClick={onToggleMask}>
          {masked ? <EyeIcon /> : <EyeSlashIcon />} {masked ? labels.show : labels.hide}
        </button>
        <button className="btn-ghost btn-sm" onClick={onLock}>{labels.lock}</button>
      </div>
    </div>
  )
}
