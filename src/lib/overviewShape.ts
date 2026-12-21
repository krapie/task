import type { AssetSummary, HealthSummary, TraderSummary } from '../types'

// Made-up round numbers that give the Overview's private panels their shape while they are locked: the real panels draw
// them under a blur, so the band reads as full without a single real value on the screen.

const day = (i: number) => `2000-01-${String(i + 1).padStart(2, '0')}`

export const SHAPE_HEALTH: HealthSummary = {
  asOf: null, exportedAt: null, importedAt: null,
  day: { steps: 8000, activeKcal: 400, activeGoal: 500, exerciseMin: 30, exerciseGoal: 30, standHours: 10, standGoal: 12 },
  week: { stepsAvg: 8000, sleepAvgH: 7, restingHr: 60, hrvMs: 50, },
  vo2max: { value: 40, at: day(0) },
  lastNight: { night: day(13), asleepH: 7, deepH: 1, coreH: 3.5, remH: 1.6, awakeH: 0.5, bedtime: null, wakeTime: null },
  sleepNights: Array.from({ length: 14 }, (_, i) => ({ night: day(i), asleepH: 6 + ((i * 5) % 4) / 2, deepH: 1, coreH: 3, remH: 1.5, awakeH: 0.5 })),
  runs: [],
}

export const SHAPE_ASSETS: AssetSummary = {
  netWorth: 100_000_000, totalAssets: 120_000_000, totalDebt: 20_000_000, creditScore: 900,
  categoryBreakdown: [
    { category: 'Investments', amount: 40_000_000 }, { category: 'Savings', amount: 30_000_000 },
    { category: 'Deposit', amount: 20_000_000 }, { category: 'Cash', amount: 10_000_000 },
  ],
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
  daytrade: { days: Array.from({ length: 14 }, (_, i) => ({ date: day(i), entries: 1, net: ((i * 7) % 5 - 2) * 8_000 })) },
  etfs: [
    { code: 'A', name: 'ETF A', target: 0.4, qty: 1, avg: 1, price: 1, value: 1, gain: 0, gain_pct: 0, share: 0.45, series: [] },
    { code: 'B', name: 'ETF B', target: 0.3, qty: 1, avg: 1, price: 1, value: 1, gain: 0, gain_pct: 0, share: 0.25, series: [] },
    { code: 'C', name: 'ETF C', target: 0.3, qty: 1, avg: 1, price: 1, value: 1, gain: 0, gain_pct: 0, share: 0.3, series: [] },
  ],
  buys: {
    rows: Array.from({ length: 5 }, (_, i) => ({ period: `2000-W${String(i + 1).padStart(2, '0')}`, date: day(i), state: 'done', tier: null, bought: 500_000, value_now: 510_000, ret: ((i * 3) % 5 - 1) * 0.01, bench: 0 })),
    n: 5, bought: 2_500_000, value_now: 2_550_000, ret: 0.02, enough: true, min_buys: 4,
  },
  checks: [], verdict: { level: 'clear', bad: 0, warn: 0 },
}
