// What the latest-report view (HealthCheckup) and the year-by-year view (HealthCheckupTrend) share.
import { useContext } from 'react'
import { HealthTextContext } from '../lib/healthText'

export const MASK = '••••'

// Test groups, in the order they are listed.
export const SECTIONS: Record<string, string> = {
  body: 'Body',
  vitals: 'Vitals',
  senses: 'Eyes and ears',
  cbc: 'Blood count',
  wbc_diff: 'White cell differential',
  liver: 'Liver',
  serology: 'Hepatitis and serology',
  lipid: 'Lipids',
  endocrine: 'Glucose, pancreas, thyroid, hormones',
  kidney: 'Kidney and electrolytes',
  urine: 'Urine',
  vitamin: 'Vitamin D',
  tumor: 'Tumor markers',
  exams: 'Imaging and function tests',
  inbody: 'Body composition (InBody)',
  allergy: 'Allergy',
  risk: 'Risk and lifestyle',
}

export function num(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 3 })
}

export function Flag({ flag }: { flag: 'H' | 'L' | null }) {
  const { t } = useContext(HealthTextContext)
  if (!flag) return null
  return <b className="ck-flag" aria-label={t(flag === 'H' ? 'above range' : 'below range')}>{flag === 'H' ? '↑' : '↓'}</b>
}
