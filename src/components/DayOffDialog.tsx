import { useState } from 'react'
import { Dialog } from './Ui'

interface DayOffDialogProps {
  // Calendar date of the selected board day, the default start of the range.
  startDate: string
  current: { reason: string } | null
  onClose: () => void
  // Calendar dates of the range (inclusive); the app maps them to slot dates.
  onApply: (dates: string[], off: boolean, reason: string) => void
}

const MAX_DAYS = 60

function pad2(n: number) { return String(n).padStart(2, '0') }

// Every calendar date from `from` to `to`, inclusive. Empty when the range is reversed or longer than MAX_DAYS.
export function dateRange(from: string, to: string): string[] {
  const out: string[] = []
  const [fy, fm, fd] = from.split('-').map(Number)
  const [ty, tm, td] = to.split('-').map(Number)
  const end = new Date(ty, tm - 1, td)
  for (let d = new Date(fy, fm - 1, fd); d <= end; d.setDate(d.getDate() + 1)) {
    out.push(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`)
    if (out.length > MAX_DAYS) return []
  }
  return out
}

export function DayOffDialog({ startDate, current, onClose, onApply }: DayOffDialogProps) {
  const [from, setFrom] = useState(startDate)
  const [to, setTo] = useState(startDate)
  const [reason, setReason] = useState(current?.reason ?? '')
  const dates = from && to ? dateRange(from, to) : []
  const invalid = dates.length === 0

  return (
    <Dialog
      title="Day off"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          {current && <button type="button" className="btn-ghost" onClick={() => onApply(dateRange(startDate, startDate), false, '')}>Resume this day</button>}
          <button type="button" className="btn-primary" disabled={invalid} onClick={() => onApply(dates, true, reason.trim())}>
            {dates.length > 1 ? `Set ${dates.length} days off` : 'Set day off'}
          </button>
        </>
      }
    >
      <div className="field">
        <label className="field-label" htmlFor="dayoff-from">From</label>
        <input id="dayoff-from" type="date" className="field-input" value={from} onChange={e => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value) }} />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="dayoff-to">To</label>
        <input id="dayoff-to" type="date" className="field-input" value={to} min={from} onChange={e => setTo(e.target.value)} />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="dayoff-reason">Reason (optional)</label>
        <input id="dayoff-reason" type="text" className="field-input" value={reason} maxLength={100} placeholder="Note" onChange={e => setReason(e.target.value)} />
      </div>
      <p className="modal-hint">
        Daily routines are hidden and not counted on these days. Bonus items, events and todos stay. A weekend slot counts as one day.
        {invalid && ` Pick a range of up to ${MAX_DAYS} days.`}
      </p>
    </Dialog>
  )
}
