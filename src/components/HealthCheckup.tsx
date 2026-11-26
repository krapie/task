import { useContext } from 'react'
import type { HealthReport, HealthReportMetric } from '../types'
import HealthCheckupTrend from './HealthCheckupTrend'
import { Flag, MASK, SECTIONS, num } from './checkupShared'
import { HealthTextContext, type HealthText } from '../lib/healthText'
import { trendReports } from '../lib/checkupTrend'

// The headline numbers shown as cards under the findings. 'bp' is one card made of the two pressures.
const KEY_GROUPS: { title: string; keys: string[] }[] = [
  { title: 'Body', keys: ['height', 'weight', 'bmi', 'body_fat_pct', 'waist'] },
  { title: 'Vitals', keys: ['bp', 'heart_rate'] },
  { title: 'Body composition', keys: ['inbody_score', 'skeletal_muscle_mass', 'body_fat_mass', 'visceral_fat_area', 'smi', 'bmr'] },
]

function valueText(m: HealthReportMetric, text: HealthText): string {
  if (m.value == null) return m.text ? text.free(m.text) : '—'
  return `${num(m.value)}${m.unit ? ` ${text.unit(m.unit)}` : ''}${m.text ? ` · ${text.free(m.text)}` : ''}`
}

function rangeText(m: HealthReportMetric, text: HealthText): string {
  if (m.refLow != null && m.refHigh != null) return `${m.refLow}–${m.refHigh}`
  if (m.refHigh != null) return `≤ ${m.refHigh}`
  if (m.refLow != null) return `≥ ${m.refLow}`
  return m.refText ? text.free(m.refText) : ''
}

function Row({ m, hide }: { m: HealthReportMetric; hide: boolean }) {
  const text = useContext(HealthTextContext)
  const range = rangeText(m, text)
  return (
    <li className={m.flag && !hide ? 'ck-flagged' : undefined}>
      <span>{text.label(m)}</span>
      <span>
        {hide ? MASK : valueText(m, text)}
        {!hide && <Flag flag={m.flag} />}
        {!hide && range && <small className="ck-range">{range}</small>}
      </span>
    </li>
  )
}

interface Card { id: string; label: string; value: string; unit: string | null; range: string; flag: 'H' | 'L' | null }

function cardOf(m: HealthReportMetric, text: HealthText): Card {
  return {
    id: m.key, label: text.label(m), flag: m.flag, range: rangeText(m, text),
    value: m.value != null ? num(m.value) : m.text ? text.free(m.text) : '—',
    unit: m.value != null && m.unit ? text.unit(m.unit) : null,
  }
}

// Systolic and diastolic as one card, "117 / 61 mmHg".
function pressureCard(sbp: HealthReportMetric | undefined, dbp: HealthReportMetric | undefined, text: HealthText): Card | null {
  if (!sbp && !dbp) return null
  const part = (m: HealthReportMetric | undefined) => (m?.value != null ? num(m.value) : '—')
  return {
    id: 'bp', label: text.t('Blood pressure'), unit: sbp?.unit ?? dbp?.unit ?? null, flag: sbp?.flag ?? dbp?.flag ?? null,
    value: `${part(sbp)} / ${part(dbp)}`,
    range: [sbp, dbp].map(m => (m ? rangeText(m, text) : '')).filter(Boolean).join(' / '),
  }
}

function StatCard({ c, hide }: { c: Card; hide: boolean }) {
  return (
    <div className={`assets-stat ck-stat${c.flag && !hide ? ' ck-stat-flag' : ''}`}>
      <span className="assets-stat-label">{c.label}</span>
      <span className="assets-stat-value">
        {hide ? MASK : c.value}
        {!hide && c.unit && <small className="ck-unit">{c.unit}</small>}
        {!hide && <Flag flag={c.flag} />}
      </span>
      {!hide && c.range && <small className="ck-range">{c.range}</small>}
    </div>
  )
}

interface HealthCheckupProps {
  reports: HealthReport[] // newest first, at least one
  hide: boolean
  mode: 'latest' | 'trend' // held by the tab, which translates what is on screen
  onMode: (mode: 'latest' | 'trend') => void
}

// Health-checkup results: the latest report, or the newest reports side by side ("Trend", offered
// from the second report on). Latest order: the doctor's findings, the headline numbers (body,
// vitals, body composition) as cards, then the other results outside the reference range and every
// other test group collapsed. Values, range markers and the names of out-of-range results are all
// masked together with the rest of the tab.
export default function HealthCheckup({ reports, hide, mode, onMode }: HealthCheckupProps) {
  const text = useContext(HealthTextContext)
  const { t } = text
  const report = reports[0]
  const years = trendReports(reports)
  const trend = mode === 'trend' && years.length > 1
  const byKey = new Map(report.metrics.map(m => [m.key, m]))
  const shown = new Set<string>()
  const keyGroups = KEY_GROUPS.map(g => {
    const cards: Card[] = []
    for (const key of g.keys) {
      if (key === 'bp') {
        const c = pressureCard(byKey.get('sbp'), byKey.get('dbp'), text)
        if (c) { cards.push(c); shown.add('sbp'); shown.add('dbp') }
      } else if (byKey.has(key)) {
        cards.push(cardOf(byKey.get(key)!, text)); shown.add(key)
      }
    }
    return { title: g.title, cards }
  }).filter(g => g.cards.length > 0)

  const rest = report.metrics.filter(m => !shown.has(m.key))
  const flagged = rest.filter(m => m.flag)
  const known = Object.keys(SECTIONS)
  const groups = [
    ...known.map(key => ({ key, title: SECTIONS[key], rows: rest.filter(m => m.section === key) })),
    { key: 'other', title: 'Other', rows: rest.filter(m => !known.includes(m.section)) },
  ].filter(g => g.rows.length > 0)
  const day = (r: HealthReport, options: Intl.DateTimeFormatOptions) => text.date(r.examDate, options)
  const date = trend
    ? `${day(years[0], { year: 'numeric' })}–${day(report, { year: 'numeric' })}`
    : day(report, { year: 'numeric', month: 'short', day: 'numeric' })

  const head = (
    <div className="section-label ck-head">
      <span>{t('Checkup')} · {hide ? MASK : date}</span>
      <span className="ck-head-actions">
        {years.length > 1 && (
          <span className="ck-modes" role="group" aria-label={t('Checkup view')}>
            {(['latest', 'trend'] as const).map(m => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => onMode(m)}>{t(m === 'latest' ? 'Latest' : 'Trend')}</button>
            ))}
          </span>
        )}
      </span>
    </div>
  )

  if (trend) {
    return (
      <div className="assets-section ck-section">
        {head}
        <HealthCheckupTrend reports={years} hide={hide} />
      </div>
    )
  }

  return (
    <div className="assets-section ck-section">
      {head}
      {!hide && report.judgement && (
        <p className="sleep-times">{text.free(report.judgement)}{report.institution ? ` · ${text.free(report.institution)}` : ''}</p>
      )}

      {report.findings.length > 0 && (
        <ul className="ck-findings">
          {report.findings.map((f, i) => (
            <li key={`${i}:${f.title}`}>
              <span className="ck-level">{hide ? MASK : t(f.level === 'follow_up' ? 'Follow up' : 'Advice')}</span>
              <span className="ck-title">{hide ? MASK : text.ko && f.titleKo ? f.titleKo : text.free(f.title)}</span>
              {!hide && f.detail && <span className="ck-detail">{text.free(f.detail)}</span>}
            </li>
          ))}
        </ul>
      )}

      {keyGroups.length > 0 && (
        <div className="ck-key">
          {keyGroups.map(g => (
            <div key={g.title} className="ck-keygroup">
              <div className="ck-sub">{t(g.title)}</div>
              <div className="assets-stat-grid">{g.cards.map(c => <StatCard key={c.id} c={c} hide={hide} />)}</div>
            </div>
          ))}
        </div>
      )}

      <div className={`ck-cols${hide ? ' ck-masked' : ''}`}>
        <div className="ck-col">
          {!hide && flagged.length > 0 && (
            <>
              <div className="ck-sub">{t('Other results outside the range')}</div>
              <ul className="assets-category-list ck-list">{flagged.map(m => <Row key={`${m.section}:${m.key}`} m={m} hide={hide} />)}</ul>
            </>
          )}
        </div>
        <div className="ck-col">
          {groups.map(g => (
            <details key={g.key} className="ck-group">
              <summary>{t(g.title)}<span>{g.rows.length}</span></summary>
              <ul className="assets-category-list ck-list">{g.rows.map(m => <Row key={`${m.section}:${m.key}`} m={m} hide={hide} />)}</ul>
            </details>
          ))}
        </div>
      </div>
    </div>
  )
}
