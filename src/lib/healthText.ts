// The Health tab in English or Korean. Screen text comes from the dictionary here, test names from the
// report (labelKo, titleKo), generic result words from the rules below; only the remaining free wording
// (findings detail, judgement, result and reference notes) goes to the AI translation (lib/translate).
import { createContext } from 'react'
import type { HealthReport } from '../types'
import { trendReports } from './checkupTrend'

const KO: Record<string, string> = {
  // locked state and errors
  'Health is locked': '건강 데이터가 잠겨 있습니다',
  'Verify with your passkey to see your data. Everything stays hidden until then.': '패스키로 인증하면 데이터를 볼 수 있습니다. 그전까지는 모두 숨겨집니다.',
  'Show with passkey': '패스키로 보기',
  'No health data imported yet': '아직 가져온 건강 데이터가 없습니다',
  'Checkup results are unavailable right now': '지금은 검진 결과를 불러올 수 없습니다',
  'This account cannot view this data': '이 계정은 이 데이터를 볼 수 없습니다',
  'Failed to load': '불러오지 못했습니다',
  'Passkey unlock failed': '패스키 인증에 실패했습니다',
  // sleep, activity, runs
  'Last night': '어젯밤',
  'Last 14 nights': '최근 14일 수면',
  '7-day avg': '7일 평균',
  '7-day average': '7일 평균',
  'Hours asleep per night': '밤마다 잔 시간',
  Deep: '깊은 수면',
  Core: '코어 수면',
  REM: '렘수면',
  Awake: '깸',
  Sleep: '수면',
  'Resting HR': '안정 시 심박수',
  HRV: '심박 변이도',
  VO2max: '최대 산소 섭취량',
  Steps: '걸음 수',
  Activity: '활동',
  'Active energy': '활동 에너지',
  Exercise: '운동',
  Stand: '일어서기',
  ' min': '분',
  ' h': '시간',
  'Recent runs': '최근 러닝',
  'No runs recorded': '러닝 기록이 없습니다',
  Data: '데이터',
  Exported: '내보냄',
  Imported: '가져옴',
  'Upload export.zip from the iPhone Health app to the health folder in Drive; it is picked up at 15 past each hour.': 'iPhone 건강 앱의 export.zip을 Drive의 health 폴더에 올리면 매시 15분에 반영됩니다.',
  'View details in Grafana →': 'Grafana에서 자세히 보기 →',
  // checkup
  Checkup: '건강검진',
  'Checkup view': '검진 보기',
  Latest: '최신',
  Trend: '연도별 비교',
  Body: '신체',
  Vitals: '활력 징후',
  'Body composition': '체성분',
  'Body (InBody)': '신체·체성분 (InBody)',
  'Glucose and lipids': '혈당·지질',
  'Liver and kidney': '간·신장',
  'Blood pressure': '혈압',
  'Eyes and ears': '눈·귀',
  'Blood count': '일반혈액검사',
  'White cell differential': '백혈구 감별',
  Liver: '간 기능',
  'Hepatitis and serology': '간염·혈청 검사',
  Lipids: '지질',
  'Glucose, pancreas, thyroid, hormones': '혈당·췌장·갑상선·호르몬',
  'Kidney and electrolytes': '신장·전해질',
  Urine: '소변',
  'Vitamin D': '비타민 D',
  'Tumor markers': '종양표지자',
  'Imaging and function tests': '영상·기능 검사',
  'Body composition (InBody)': '체성분 (InBody)',
  Allergy: '알레르기',
  'Risk and lifestyle': '위험도·생활습관',
  Other: '기타',
  'Follow up': '추적 관찰',
  Advice: '권고',
  'Other results outside the range': '그 밖의 참고범위 밖 결과',
  Watch: '주의 항목',
  'Still outside the range': '계속 범위 밖',
  'Outside the range for the first time': '처음 범위를 벗어남',
  'Back in the range': '범위 안으로 돌아옴',
  'Outside before, no range this time': '이전에 범위 밖, 이번에는 참고범위 없음',
  'Outside before, not retested': '이전에 범위 밖, 재검 안 함',
  'Key numbers': '주요 수치',
  "Doctor's findings": '의사 소견',
  'All results': '전체 결과',
  Item: '항목',
  None: '없음',
  unknown: '알 수 없음',
  "Each arrow uses that year's reference range, and clinics differ:": '화살표는 그해 검진의 참고범위 기준이며, 해마다 검진기관이 다릅니다:',
  'above range': '범위 초과',
  'below range': '범위 미만',
}

// Generic result wording that needs no translation service. Nothing specific to a person belongs here.
const WORDS: Record<string, string> = {
  Normal: '정상', 'Normal / Normal': '정상 / 정상', Negative: '음성', Positive: '양성', Trace: '약양성',
  'Trace or less': '약양성 이하', 'Non-smoker': '비흡연', years: '세',
}
const PATTERNS: [RegExp, (m: string) => string][] = [
  [/^Negative \((.+)\)$/, m => `음성 (${m})`],
  [/^Actual age (\d+)$/, m => `실제 나이 ${m}세`],
  [/^Peer average (.+)$/, m => `또래 평균 ${m}`],
  [/^Target (\d+) or more$/, m => `목표 ${m}회 이상`],
  [/^(\d+) times a week$/, m => `주 ${m}회`],
]

function byRule(s: string): string | null {
  if (WORDS[s]) return WORDS[s]
  for (const [re, to] of PATTERNS) {
    const m = s.match(re)
    if (m) return to(m[1])
  }
  return null
}

export interface HealthText {
  ko: boolean
  t: (en: string) => string // fixed screen text
  free: (s: string) => string // wording that came with the data
  label: (m: { label: string; labelKo?: string | null }) => string
  unit: (u: string) => string
  date: (iso: string, options: Intl.DateTimeFormatOptions) => string // in Seoul
  hours: (h: number | null | undefined) => string
}

// `ai` returns the AI translation of a text once it has arrived, the text itself until then.
export function healthText(ko: boolean, ai: (s: string) => string): HealthText {
  return {
    ko,
    t: en => (ko ? KO[en] ?? en : en),
    free: s => (ko ? byRule(s) ?? ai(s) : s),
    label: m => (ko && m.labelKo ? m.labelKo : m.label),
    unit: u => (ko ? WORDS[u] ?? u : u),
    date: (iso, options) => new Date(iso).toLocaleString(ko ? 'ko-KR' : 'en-US', { timeZone: 'Asia/Seoul', ...options }),
    hours: h => {
      if (h == null) return '—'
      const total = Math.round(h * 60)
      return ko ? `${Math.floor(total / 60)}시간 ${total % 60}분` : `${Math.floor(total / 60)}h ${total % 60}m`
    },
  }
}

export const HealthTextContext = createContext<HealthText>(healthText(false, s => s))

// The wording on screen that needs the AI translation. Measured numbers are never sent.
export function aiTexts(reports: HealthReport[], trend: boolean): string[] {
  const shown = trend ? trendReports(reports) : reports.slice(0, 1)
  const texts = shown.flatMap(r => [
    r.institution,
    trend ? null : r.judgement,
    ...r.findings.flatMap(f => [f.titleKo ? null : f.title, trend ? null : f.detail]),
    ...r.metrics.flatMap(m => [m.text, !trend && m.refLow == null && m.refHigh == null ? m.refText : null]),
  ])
  return [...new Set(texts.filter((s): s is string => !!s && /[A-Za-z]{2}/.test(s) && byRule(s) == null))]
}
