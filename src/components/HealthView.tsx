import { useState, useEffect, useCallback, useContext } from 'react'
import { api } from '../lib/api'
import { useStepUp } from '../lib/useStepUp'
import StepUpBar from './StepUpBar'
import { NightBars } from './Charts'
import HealthCheckup from './HealthCheckup'
import { Empty, Meter } from './Ui'
import { TranslateButton } from './TranslateButton'
import { clockKst } from '../lib/format'
import { useTranslation } from '../lib/translate'
import { HealthTextContext, aiTexts, healthText } from '../lib/healthText'
import type { HealthReport, HealthSummary } from '../types'

const MASK = '••••'

// 5.94 min/km -> 5'56"
function paceText(p: number | null): string {
  if (p == null) return '—'
  const sec = Math.round(p * 60)
  return `${Math.floor(sec / 60)}'${String(sec % 60).padStart(2, '0')}"`
}

function num(n: number | null | undefined, suffix = ''): string {
  return n == null ? '—' : `${n.toLocaleString('en-US')}${suffix}`
}

function ofGoal(value: number | null | undefined, goal: number | null | undefined, unit: string): string {
  if (value == null) return '—'
  return goal ? `${value.toLocaleString('en-US')} / ${goal.toLocaleString('en-US')}${unit}` : `${value.toLocaleString('en-US')}${unit}`
}

const STAGES = [
  { key: 'deepH', label: 'Deep', shade: 'var(--kp-fg)' },
  { key: 'coreH', label: 'Core', shade: 'var(--kp-fg-3)' },
  { key: 'remH', label: 'REM', shade: 'var(--kp-fg-4)' },
  { key: 'awakeH', label: 'Awake', shade: 'var(--kp-border-strong)' },
] as const

function SleepStages({ night }: { night: NonNullable<HealthSummary['lastNight']> }) {
  const { t, hours } = useContext(HealthTextContext)
  const total = STAGES.reduce((sum, st) => sum + (night[st.key] ?? 0), 0)
  if (!total) return null
  return (
    <>
      <div className="sleep-bar" aria-hidden="true">
        {STAGES.map(st => (night[st.key] ? <span key={st.key} style={{ flex: night[st.key]!, background: st.shade }} /> : null))}
      </div>
      <ul className="sleep-legend">
        {STAGES.map(st => (
          <li key={st.key}><i style={{ background: st.shade }} />{t(st.label)} {hours(night[st.key])}</li>
        ))}
      </ul>
    </>
  )
}

interface HealthViewProps {
  isAuth: boolean
}

// Apple Health summary behind the same passkey step-up as Assets. The tab
// opens without a passkey but shows placeholders only; nothing is requested
// from /api/health-data/* until the step-up succeeds. GPS routes and raw
// samples never reach this app (the server can only read hk_task_summary and hk_task_reports).
export default function HealthView({ isAuth }: HealthViewProps) {
  const [masked, setMasked] = useState(false)
  const [summary, setSummary] = useState<HealthSummary | null>(null)
  const [reports, setReports] = useState<HealthReport[]>([])
  const [mode, setMode] = useState<'latest' | 'trend'>('latest')

  const clearData = useCallback(() => {
    setMasked(false)
    setSummary(null)
    setReports([])
  }, [])
  const { unlocked, busy, setBusy, error, setError, remaining, lock, unlock, handleError } =
    useStepUp('health', isAuth, clearData)

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      // The checkup reports are a separate view: a failure there must not hide the summary.
      let reportsFailed = false
      const [s, r] = await Promise.all([
        api.health.getSummary(),
        api.health.getReports().catch(() => { reportsFailed = true; return [] as HealthReport[] }),
      ])
      if (!s) setError('No health data imported yet')
      else if (reportsFailed) setError('Checkup results are unavailable right now')
      setSummary(s)
      setReports(r ?? [])
    } catch (err) {
      handleError(err)
    } finally {
      setBusy(false)
    }
  }, [handleError, setBusy, setError])

  useEffect(() => {
    if (unlocked) load()
  }, [unlocked, load])

  // One translate button for the whole tab. Hidden values are never sent for translation.
  const tx = useTranslation(masked ? [] : aiTexts(reports, mode === 'trend' && reports.length > 1))
  const text = healthText(tx.on, tx.t)
  const { t, hours } = text
  const kst = (iso: string | null | undefined, options: Intl.DateTimeFormatOptions) => (iso ? text.date(iso, options) : '—')

  const hide = masked || !summary
  const show = (text: string) => (hide ? MASK : text)
  const day = summary?.day
  const week = summary?.week
  const nights = summary?.sleepNights ?? []
  const bed = clockKst(summary?.lastNight?.bedtime)
  const wake = clockKst(summary?.lastNight?.wakeTime)

  if (!unlocked) {
    return (
      <div className="assets-view">
        {error && <p className="assets-error">{t(error)}</p>}
        <Empty icon="lock" title={t('Health is locked')} hint={t('Verify with your passkey to see your data. Everything stays hidden until then.')} action={{ label: t('Show with passkey'), onClick: unlock, disabled: busy }} />
      </div>
    )
  }

  return (
    <HealthTextContext.Provider value={text}>
    <div className="assets-view">
      <StepUpBar
        extra={<TranslateButton on={tx.on} busy={tx.busy} error={tx.error} onToggle={tx.toggle} />}
        labels={text.ko ? { verified: left => `인증됨 · ${left} 남음`, show: '표시', hide: '숨기기', lock: '잠금' } : undefined}
        unlocked={unlocked}
        busy={busy}
        remaining={remaining}
        masked={masked}
        onToggleMask={() => setMasked(m => !m)}
        onUnlock={unlock}
        onLock={lock}
      />

      {error && <p className="assets-error">{t(error)}</p>}

      {!hide && summary?.lastNight && (
        <div className="assets-section">
          <div className="section-label">{t('Last night')} · {hours(summary.lastNight.asleepH)}</div>
          {bed && wake && <p className="sleep-times">{bed} → {wake}</p>}
          <SleepStages night={summary.lastNight} />
        </div>
      )}

      {!hide && nights.length > 0 && (
        <div className="assets-section">
          <div className="section-label">{t('Last 14 nights')}{week?.sleepAvgH != null ? ` · ${t('7-day avg')} ${hours(week.sleepAvgH)}` : ''}</div>
          <NightBars nights={nights} avg={week?.sleepAvgH} axis label={t('Hours asleep per night')} formatDate={d => text.date(`${d}T12:00:00+09:00`, { month: 'short', day: 'numeric' })} formatHours={hours} />
        </div>
      )}

      <div className="assets-section">
        <div className="section-label">{t('7-day average')}</div>
        <div className="assets-stat-grid">
          <div className="assets-stat assets-stat-primary">
            <span className="assets-stat-label">{t('Sleep')}</span>
            <span className="assets-stat-value">{show(hours(week?.sleepAvgH))}</span>
          </div>
          <div className="assets-stat">
            <span className="assets-stat-label">{t('Resting HR')}</span>
            <span className="assets-stat-value">{show(num(week?.restingHr, ' bpm'))}</span>
          </div>
          <div className="assets-stat">
            <span className="assets-stat-label">{t('HRV')}</span>
            <span className="assets-stat-value">{show(num(week?.hrvMs, ' ms'))}</span>
          </div>
          <div className="assets-stat">
            <span className="assets-stat-label">{t('VO2max')}</span>
            <span className="assets-stat-value">{show(num(summary?.vo2max?.value))}</span>
          </div>
          <div className="assets-stat">
            <span className="assets-stat-label">{t('Steps')}</span>
            <span className="assets-stat-value">{show(num(week?.stepsAvg))}</span>
          </div>
        </div>
      </div>

      <div className="assets-section">
        <div className="section-label">
          {t('Activity')} · {show(kst(summary?.asOf, { month: 'long', day: 'numeric', weekday: 'short' }))}
        </div>
        <div className="assets-stat-grid">
          <div className="assets-stat">
            <span className="assets-stat-label">{t('Active energy')}</span>
            <span className="assets-stat-value">{show(ofGoal(day?.activeKcal, day?.activeGoal, ' kcal'))}</span>
            {!hide && <Meter value={day?.activeKcal} max={day?.activeGoal} label={t('Active energy')} />}
          </div>
          <div className="assets-stat">
            <span className="assets-stat-label">{t('Exercise')}</span>
            <span className="assets-stat-value">{show(ofGoal(day?.exerciseMin, day?.exerciseGoal, t(' min')))}</span>
            {!hide && <Meter value={day?.exerciseMin} max={day?.exerciseGoal} label={t('Exercise')} />}
          </div>
          <div className="assets-stat">
            <span className="assets-stat-label">{t('Stand')}</span>
            <span className="assets-stat-value">{show(ofGoal(day?.standHours, day?.standGoal, t(' h')))}</span>
            {!hide && <Meter value={day?.standHours} max={day?.standGoal} label={t('Stand')} />}
          </div>
          <div className="assets-stat">
            <span className="assets-stat-label">{t('Steps')}</span>
            <span className="assets-stat-value">{show(num(day?.steps))}</span>
          </div>
        </div>
      </div>

      <div className="assets-section">
        <div className="section-label">{t('Recent runs')}</div>
        <ul className="assets-category-list">
          {summary && !masked
            ? summary.runs.map(r => (
                <li key={r.at}>
                  <span>{kst(r.at, { month: 'numeric', day: 'numeric' })}</span>
                  <span>{num(r.km, ' km')} · {paceText(r.paceMinKm)} · {num(r.avgHr, ' bpm')}</span>
                </li>
              ))
            : [0, 1, 2].map(i => (
                <li key={i}><span>{MASK}</span><span>{MASK}</span></li>
              ))}
          {summary && !masked && summary.runs.length === 0 && <li><span>{t('No runs recorded')}</span><span /></li>}
        </ul>
      </div>

      {reports.length > 0 && <HealthCheckup reports={reports} hide={masked} mode={mode} onMode={setMode} />}

      {unlocked && summary && (
        <div className="assets-section">
          <div className="section-label">{t('Data')}</div>
          <p className="assets-sync-info">
            {t('Exported')} {kst(summary.exportedAt, { dateStyle: 'medium', timeStyle: 'short' })}
            {' · '}{t('Imported')} {kst(summary.importedAt, { dateStyle: 'medium', timeStyle: 'short' })}
          </p>
          <p className="assets-locked-sub">
            {t('Upload export.zip from the iPhone Health app to the health folder in Drive; it is picked up at 15 past each hour.')}
          </p>
        </div>
      )}

      <a className="assets-grafana-link" href="https://dashboard.kevinprk.com/d/health" target="_blank" rel="noreferrer">
        {t('View details in Grafana →')}
      </a>
    </div>
    </HealthTextContext.Provider>
  )
}
