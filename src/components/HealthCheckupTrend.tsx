import { useContext } from 'react'
import type { HealthReport, HealthReportMetric } from '../types'
import { Spark } from './Charts'
import { Flag, MASK, SECTIONS, num } from './checkupShared'
import { trendRows, watchKind, type TrendRow, type WatchKind } from '../lib/checkupTrend'
import { HealthTextContext } from '../lib/healthText'

const WATCH: { kind: WatchKind; title: string }[] = [
  { kind: 'still', title: 'Still outside the range' },
  { kind: 'new', title: 'Outside the range for the first time' },
  { kind: 'back', title: 'Back in the range' },
  { kind: 'unjudged', title: 'Outside before, no range this time' },
  { kind: 'unchecked', title: 'Outside before, not retested' },
]

// The numbers worth following every year. 'bp' is one row made of the two pressures.
const KEY_ROWS: { title: string; keys: string[] }[] = [
  { title: 'Body (InBody)', keys: ['height', 'weight', 'skeletal_muscle_mass', 'body_fat_mass', 'body_fat_pct', 'bmi', 'waist', 'visceral_fat_area', 'smi', 'bmr', 'inbody_score'] },
  { title: 'Vitals', keys: ['bp', 'heart_rate'] },
  { title: 'Glucose and lipids', keys: ['fasting_glucose', 'hba1c', 'total_cholesterol', 'hdl', 'ldl', 'triglyceride'] },
  { title: 'Liver and kidney', keys: ['ast', 'alt', 'ggt', 'creatinine', 'egfr', 'uric_acid'] },
]

// Systolic and diastolic as one row, "117/61" per year.
function pressureRow(sbp: TrendRow | undefined, dbp: TrendRow | undefined): TrendRow | null {
  if (!sbp || !dbp) return null
  const part = (m: HealthReportMetric | null) => (m?.value != null ? num(m.value) : '—')
  return {
    key: 'bp', section: 'vitals', label: 'Blood pressure', labelKo: '혈압', unit: sbp.unit, mixedUnits: false,
    cells: sbp.cells.map((s, i) => {
      const d = dbp.cells[i]
      if (!s && !d) return null
      return { ...(s ?? d)!, key: 'bp', value: null, text: `${part(s)}/${part(d)}`, flag: s?.flag ?? d?.flag ?? null }
    }),
  }
}

function Table({ rows, years, hide }: { rows: TrendRow[]; years: string[]; hide: boolean }) {
  const text = useContext(HealthTextContext)
  return (
    <table className="ck-trend">
      <thead>
        <tr>
          <th scope="col">{text.t('Item')}</th>
          {years.map((y, i) => <th key={i} scope="col">{hide ? MASK : y}</th>)}
          <th scope="col" className="ck-tspark" aria-label={text.t('Trend')} />
        </tr>
      </thead>
      <tbody>
        {rows.map(row => {
          const values = row.cells.map(c => c?.value ?? null)
          const line = !hide && !row.mixedUnits && values.every(v => v != null) ? values as number[] : null
          return (
            <tr key={row.key}>
              <th scope="row">{text.label(row)}{row.unit && !row.mixedUnits && <small>{text.unit(row.unit)}</small>}</th>
              {/* words get the sans font and hyphenation so they fit a narrow year column */}
              {row.cells.map((c, i) => (
                <td key={i} lang={text.ko ? 'ko' : 'en'} className={hide ? undefined : [c?.flag && 'ck-tflag', c && c.value == null && /[a-z]{4}|[가-힣]/i.test(text.free(c.text ?? '')) && 'ck-ttext'].filter(Boolean).join(' ') || undefined}>
                  {hide ? MASK : !c ? '—' : c.value != null ? `${num(c.value)}${row.mixedUnits && c.unit ? ` ${text.unit(c.unit)}` : ''}` : c.text ? text.free(c.text) : '—'}
                  {!hide && c && <Flag flag={c.flag} />}
                </td>
              ))}
              <td className="ck-tspark">{line && <Spark points={line} />}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

interface Props {
  reports: HealthReport[] // oldest first
  hide: boolean
}

export default function HealthCheckupTrend({ reports, hide }: Props) {
  const text = useContext(HealthTextContext)
  const { t } = text
  const years = reports.map(r => text.date(r.examDate, { year: 'numeric' }))
  const rows = trendRows(reports)
  const byKey = new Map(rows.map(r => [r.key, r]))
  const keyGroups = KEY_ROWS.map(g => ({
    title: g.title,
    rows: g.keys
      .map(k => (k === 'bp' ? pressureRow(byKey.get('sbp'), byKey.get('dbp')) : byKey.get(k)))
      .filter((r): r is TrendRow => !!r),
  })).filter(g => g.rows.length > 0)
  // The group a row is in names it as out of range, so the whole block is left out while values are hidden.
  const watch = hide ? [] : WATCH.map(w => ({ ...w, rows: rows.filter(r => watchKind(r) === w.kind) })).filter(w => w.rows.length > 0)
  const known = Object.keys(SECTIONS)
  const sections = [
    ...known.map(key => ({ key, title: SECTIONS[key], rows: rows.filter(r => r.section === key) })),
    { key: 'other', title: 'Other', rows: rows.filter(r => !known.includes(r.section)) },
  ].filter(g => g.rows.length > 0)
  const clinics = new Set(reports.map(r => r.institution ?? ''))

  const group = (g: { title: string; rows: TrendRow[] }) => (
    <div key={g.title} className="ck-tgroup">
      <div className="ck-sub">{t(g.title)}</div>
      <Table rows={g.rows} years={years} hide={hide} />
    </div>
  )

  return (
    <>
      {!hide && clinics.size > 1 && (
        <p className="ck-note">
          {t("Each arrow uses that year's reference range, and clinics differ:")} {reports.map((r, i) => `${years[i]} ${r.institution ? text.free(r.institution) : t('unknown')}`).join(' · ')}
        </p>
      )}

      {watch.length > 0 && (
        <>
          <div className="ck-theading">{t('Watch')}</div>
          <div className="ck-twatch">{watch.map(group)}</div>
        </>
      )}

      <div className="ck-theading">{t('Key numbers')}</div>
      <div className="ck-tcols">
        <div className="ck-col">{keyGroups.slice(0, 1).map(group)}</div>
        <div className="ck-col">{keyGroups.slice(1).map(group)}</div>
      </div>

      <div className="ck-theading">{t("Doctor's findings")}</div>
      <div className="ck-tyears">
        {reports.map((r, i) => ({ r, year: years[i] })).reverse().map(({ r, year }) => (
          <div key={r.examDate} className="ck-tgroup">
            <div className="ck-sub">{hide ? MASK : year}</div>
            <ul className="ck-tfindings">
              {r.findings.map((f, i) => (
                <li key={`${i}:${f.title}`}>
                  <span className="ck-level">{hide ? MASK : t(f.level === 'follow_up' ? 'Follow up' : 'Advice')}</span>
                  <span className="ck-title">{hide ? MASK : text.ko && f.titleKo ? f.titleKo : text.free(f.title)}</span>
                </li>
              ))}
              {r.findings.length === 0 && <li><span className="ck-title">{hide ? MASK : t('None')}</span></li>}
            </ul>
          </div>
        ))}
      </div>

      <div className="ck-theading">{t('All results')}</div>
      <div className="ck-tcols">
        {[sections.slice(0, Math.ceil(sections.length / 2)), sections.slice(Math.ceil(sections.length / 2))].map((half, i) => (
          <div key={i} className="ck-col">
            {half.map(g => (
              <details key={g.key} className="ck-group">
                <summary>{t(g.title)}<span>{g.rows.length}</span></summary>
                <Table rows={g.rows} years={years} hide={hide} />
              </details>
            ))}
          </div>
        ))}
      </div>
    </>
  )
}
