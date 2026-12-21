import type { AssetSummary, HealthSummary, TraderSummary } from '../types'

// Made-up round numbers that give the Overview's private panels their shape while they are locked: the real panels draw
// them under a blur, so the band reads as full without a single real value on the screen.

const day = (i: number) => `2000-01-${String(i + 1).padStart(2, '0')}`

export const SHAPE_HEALTH: HealthSummary = {
  asOf: null, exportedAt: null, importedAt: null,
  day: { steps: 8000, activeKcal: 400, activeGoal: 500, exerciseMin: 30, exerciseGoal: 30, standHours: 10, standGoal: 12 },
  week: { stepsAvg: 8000, sleepAvgH: 7, restingHr: 60, hrvMs: null },
  vo2max: null,
  lastNight: { night: day(13), asleepH: 7, deepH: 1, coreH: 3.5, remH: 1.6, awakeH: 0.5, bedtime: null, wakeTime: null },
  runs: [],
}

export const SHAPE_ASSETS: AssetSummary = {
  netWorth: 100_000_000, totalAssets: 120_000_000, totalDebt: 20_000_000, creditScore: null,
  categoryBreakdown: [],
  investment: { principal: 40_000_000, value: 44_000_000, pnl: 4_000_000 },
  thisMonth: { month: '2000-01', income: 4_000_000, expense: 3_000_000, netSavings: 1_000_000 },
  netWorthHistory: Array.from({ length: 12 }, (_, i) => [`2000-${String(i + 1).padStart(2, '0')}`, 80_000_000 + i * 2_000_000 + ((i * 7) % 3) * 1_000_000] as [string, number]),
}

export const SHAPE_TRADER: TraderSummary = {
  env: 'paper', generated_at: day(0),
  trader: {
    holdings_value: 9_000_000, invested: 9_000_000, gain: 100_000, gain_pct: 0.01, daytrade_net: 10_000, cash: 1_000_000, total_value: 10_000_000,
    as_of: null, source: 'broker', history: Array.from({ length: 12 }, (_, i) => [day(i), 9_900_000 + i * 12_000 + ((i * 5) % 3) * 8_000] as [string, number]),
  },
  portfolio: { value: 0, cost: 0, gain: 0, gain_pct: 0, as_of: null, history: [] },
  daytrade: { days: [{ date: day(0), entries: 1, net: 8_000 }] },
  etfs: [],
  buys: {
    rows: [{ period: '2000-W01', date: day(0), state: 'done', tier: null, bought: 500_000, value_now: 510_000, ret: 0.02, bench: 0 }],
    n: 5, bought: 2_500_000, value_now: 2_550_000, ret: 0.02, enough: true, min_buys: 4,
  },
  checks: [], verdict: { level: 'clear', bad: 0, warn: 0 },
}
