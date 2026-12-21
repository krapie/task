import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../lib/api'
import { clockKst, hoursText, monthLabel, monthName, num, pct, shortDate, signedPct, signedWon, signedWonExact, won, wonShort } from '../lib/format'
import { useStepUp } from '../lib/useStepUp'
import type { AssetSummary, HealthSummary, TraderSummary } from '../types'
import { LineChart, Ring, Spark } from './Charts'
import { Icon } from './Icons'
import { SHAPE_ASSETS, SHAPE_HEALTH, SHAPE_TRADER } from '../lib/overviewShape'
import { Panel } from './OverviewPanel'
import StepUpBar from './StepUpBar'

export type SecureView = 'health' | 'assets' | 'trader'

const MASK = '••••••'
// `loaded` tells "not asked yet" from "asked, nothing there" (a null health summary is a valid answer).
type Slice<T> = { data: T | null; failed: boolean; loaded: boolean }
const empty = <T,>(): Slice<T> => ({ data: null, failed: false, loaded: false })

// The lower band of the Overview: health, assets and the trader. All private, so it is locked behind the
// passkey step-up like the Assets, Health and Trader tabs (one unlock, one shared token): while locked it
// holds placeholders and requests nothing; on Lock, backgrounding or expiry the fetched values are dropped.
// `fixed`: the band has the height the owner dragged it to (its panels scroll inside); `splitter` is the drag
// handle on its top edge.
export default function OverviewSecure({ isAuth, onOpen, fixed, splitter }: { isAuth: boolean; onOpen: (v: SecureView) => void; fixed?: boolean; splitter?: ReactNode }) {
  const [masked, setMasked] = useState(false)
  const [health, setHealth] = useState<Slice<HealthSummary | null>>(empty())
  const [assets, setAssets] = useState<Slice<AssetSummary>>(empty())
  const [trader, setTrader] = useState<Slice<TraderSummary>>(empty())

  // A request that returns after a lock must not put data back: every lock moves the generation on.
  const gen = useRef(0)
  const clearData = useCallback(() => {
    gen.current++
    setMasked(false)
    setHealth(empty())
    setAssets(empty())
    setTrader(empty())
  }, [])
  const { unlocked, busy, setBusy, error, setError, remaining, lock, unlock, handleError } = useStepUp('overview', isAuth, clearData)

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    // Each panel fails on its own; an expired or refused passkey relocks the whole band.
    const g = gen.current
    const [h, a, t] = await Promise.allSettled([api.health.getSummary(), api.assets.getSummary(), api.trader.getSummary()])
    if (g !== gen.current) { setBusy(false); return } // locked meanwhile
    const session = [h, a, t].find(r => r.status === 'rejected' && r.reason instanceof Error && /^(ASSET_SESSION_EXPIRED|STEP_UP_FORBIDDEN)$/.test(r.reason.message))
    if (session && session.status === 'rejected') handleError(session.reason)
    else {
      setHealth(h.status === 'fulfilled' ? { data: h.value, failed: false, loaded: true } : { data: null, failed: true, loaded: true })
      setAssets(a.status === 'fulfilled' ? { data: a.value, failed: false, loaded: true } : { data: null, failed: true, loaded: true })
      setTrader(t.status === 'fulfilled' ? { data: t.value, failed: false, loaded: true } : { data: null, failed: true, loaded: true })
    }
    setBusy(false)
  }, [handleError, setBusy, setError])
  useEffect(() => { if (unlocked) load() }, [unlocked, load])

  return (
    <div className={`ov-band ov-secure${fixed ? ' ov-secure-fixed' : ''}${unlocked ? '' : ' ov-secure-locked'}`}>
      {splitter}
      <div className="ov-secure-head">
        <span className="ov-secure-title"><Icon name="lock" size={14} /> Private</span>
        <StepUpBar unlocked={unlocked} busy={busy} remaining={remaining} masked={masked} onToggleMask={() => setMasked(m => !m)} onUnlock={unlock} onLock={lock} />
      </div>
      {error && <p className="ov-secure-error">{error}</p>}
      {/* Locked, the panels keep their full shape under a blur (made-up numbers), so the Overview reads as full. */}
      <div className="ov-secure-grid">
        <HealthPanel unlocked={unlocked} masked={masked} s={health} onOpen={() => onOpen('health')} />
        <AssetsPanel unlocked={unlocked} masked={masked} s={assets} onOpen={() => onOpen('assets')} />
        <TraderPanel unlocked={unlocked} masked={masked} s={trader} onOpen={() => onOpen('trader')} />
      </div>
    </div>
  )
}

// What a panel shows while locked: its own layout drawn from made-up numbers under a blur, with the reason on top, so
// the band keeps its shape and no real value is on the screen. Unlocked but loading, failed or empty it is the note
// alone: made-up numbers must not pass for stale real ones.
function Veil({ unlocked, failed, loaded, hint, children }: { unlocked: boolean; failed: boolean; loaded: boolean; hint: string; children: ReactNode }) {
  return (
    <div className="ov-veil">
      {!unlocked && <div className="ov-veil-shape" aria-hidden="true">{children}</div>}
      <div className="ov-veil-note">
        <Icon name="lock" size={20} />
        <p>{!unlocked ? hint : failed ? 'Unavailable right now.' : !loaded ? 'Loading…' : 'No data yet.'}</p>
      </div>
    </div>
  )
}

interface PanelProps<T> { unlocked: boolean; masked: boolean; s: Slice<T>; onOpen: () => void }

function HealthPanel({ unlocked, masked, s, onOpen }: PanelProps<HealthSummary | null>) {
  const h = s.data
  if (!unlocked || !h || masked) {
    return (
      <Panel title="Health" onOpen={onOpen} className="ov-health">
        {masked && unlocked && h ? <p className="ov-masked">{MASK}</p> : <Veil unlocked={unlocked} failed={s.failed} loaded={s.loaded} hint="Last night's sleep, activity rings and steps."><HealthBody h={SHAPE_HEALTH} /></Veil>}
      </Panel>
    )
  }
  return (
    <Panel title="Health" count={h.asOf ? shortDate(h.asOf.slice(0, 10)) : ''} onOpen={onOpen} className="ov-health">
      <HealthBody h={h} />
    </Panel>
  )
}

function HealthBody({ h }: { h: HealthSummary }) {
  const d = h.day
  const night = h.lastNight
  const bed = clockKst(night?.bedtime)
  const wake = clockKst(night?.wakeTime)
  const rings = [
    { label: 'Move', value: d?.activeKcal, goal: d?.activeGoal },
    { label: 'Exercise', value: d?.exerciseMin, goal: d?.exerciseGoal },
    { label: 'Stand', value: d?.standHours, goal: d?.standGoal },
  ]
  return (
    <>
      <div className="ov-hero">
        <div>
          <b className="ov-big">{hoursText(night?.asleepH)}</b>
          <span className="ov-sub-inline">asleep last night{bed && wake && <> · <span className="ov-nowrap">{bed} → {wake}</span></>}</span>
        </div>
        <div className="ov-rings">
          {rings.map(r => (
            <div key={r.label} className="ov-ring-item">
              <Ring value={r.value ?? 0} max={r.goal ?? 0} size={46} stroke={5} label={r.label}>
                <b className="ov-ring-pct">{r.goal ? Math.min(Math.round(((r.value ?? 0) / r.goal) * 100), 999) : '–'}</b>
              </Ring>
              <span>{r.label}</span>
            </div>
          ))}
        </div>
      </div>
      <ul className="ov-facts">
        <li><span>Steps</span><b>{num(d?.steps)}</b></li>
        <li><span>Resting HR</span><b>{num(h.week?.restingHr, ' bpm')}</b></li>
      </ul>
    </>
  )
}

// The net worth with its monthly trend beside it (the last 12 months), so the chart costs no height. The line under
// the number is the change since the first month, or the month under the pointer while hovering the chart.
function AssetsHero({ a }: { a: AssetSummary }) {
  const [hover, setHover] = useState<number | null>(null)
  const nw = (a.netWorthHistory ?? []).slice(-12)
  const from = nw[0]
  const delta = from ? a.netWorth - from[1] : 0
  const debt = a.totalDebt ? `debt ${wonShort(a.totalDebt)}` : ''
  const at = hover != null ? nw[hover] : undefined // the data can shrink under a stale index
  return (
    <div className="ov-hero ov-hero-trend">
      <div className="ov-hero-main">
        <b className="ov-big">{won(a.netWorth)}</b>
        <span className="ov-sub-inline">
          {at ? <><b>{won(at[1])}</b> · {monthName(at[0])}</>
            : from ? [`${signedWon(delta)} (${signedPct(delta / from[1])}) since ${monthName(from[0])}`, debt].filter(Boolean).join(' · ')
            : ['net worth', debt].filter(Boolean).join(' · ')}
        </span>
      </div>
      {nw.length > 1 && <LineChart points={nw} onActive={setHover} label="Net worth by month" />}
    </div>
  )
}

function AssetsPanel({ unlocked, masked, s, onOpen }: PanelProps<AssetSummary>) {
  const a = s.data
  if (!unlocked || !a || masked) {
    return (
      <Panel title="Assets" onOpen={onOpen} className="ov-assets">
        {masked && unlocked && a ? <p className="ov-masked">{MASK}</p> : <Veil unlocked={unlocked} failed={s.failed} loaded={s.loaded} hint="Net worth and this month's income and spending."><AssetsBody a={SHAPE_ASSETS} /></Veil>}
      </Panel>
    )
  }
  return (
    <Panel title="Assets" onOpen={onOpen} className="ov-assets">
      <AssetsBody a={a} />
    </Panel>
  )
}

function AssetsBody({ a }: { a: AssetSummary }) {
  const m = a.thisMonth
  return (
    <>
      <AssetsHero a={a} />
      <ul className="ov-facts ov-facts-line">
        <li><span>Income · {monthLabel(m.month)}</span><b>{wonShort(m.income)}</b></li>
        <li><span>Spent</span><b>{wonShort(m.expense)}</b></li>
        <li><span>Net</span><b>{signedWon(m.netSavings)}</b></li>
        <li><span>Investment P&amp;L</span><b>{signedWon(a.investment.pnl)}</b></li>
      </ul>
    </>
  )
}

function TraderPanel({ unlocked, masked, s, onOpen }: PanelProps<TraderSummary>) {
  const t = s.data
  if (!unlocked || !t || masked) {
    return (
      <Panel title="Trader" onOpen={onOpen} className="ov-trader">
        {masked && unlocked && t ? <p className="ov-masked">{MASK}</p> : <Veil unlocked={unlocked} failed={s.failed} loaded={s.loaded} hint="Portfolio value, weekly buys and the day trade."><TraderBody t={SHAPE_TRADER} /></Veil>}
      </Panel>
    )
  }
  return (
    <Panel title="Trader" count={`${t.env === 'real' ? 'Real' : 'Paper'} · ${t.verdict.level === 'clear' ? 'all clear' : t.verdict.level === 'attention' ? 'needs a look' : 'problem'}`} onOpen={onOpen} className="ov-trader">
      <TraderBody t={t} />
    </Panel>
  )
}

// Like the Assets hero: the account value on the left, its line on the right as tall as the numbers (dashed: the starting
// value). Under it the two results as numbers (weekly buys: return per week; day trade: net), then the facts on one line.
// The bar charts and the ETF mix are in the Trader tab.
function TraderBody({ t }: { t: TraderSummary }) {
  const hist = t.trader.history ?? []
  const series = hist.map(h => h[1])
  const start = series[0]
  const change = series.length > 1 && start > 0 ? series[series.length - 1] - start : null // no percentage from a zero start
  const days = t.daytrade?.days ?? []
  const last = t.buys.rows[0]
  return (
    <>
      <div className="ov-hero ov-hero-trend">
        <div className="ov-hero-main">
          <b className="ov-big">{won(t.trader.total_value)}</b>
          <span className="ov-sub-inline">{change != null ? `${signedWon(change)} (${signedPct(change / start)}) since start` : 'account value'}</span>
        </div>
        {series.length > 1 && start > 0 && (
          <div className="ov-hero-spark">
            <div className="ov-hero-spark-plot"><Spark points={series} base={start} label="Account value since the start" /></div>
            <div className="ov-chart-cap"><span>{shortDate(hist[0][0])} · dashed = start</span></div>
          </div>
        )}
      </div>
      {(t.buys.rows.length > 0 || days.length > 0) && (
        <div className="ov-block ov-results">
          {t.buys.rows.length > 0 && (
            <div className="ov-result">
              <span className="ov-sub">Weekly buys</span>
              <b className="ov-big">{signedPct(t.buys.ret)}</b>
              <span className="ov-sub-inline">{t.buys.n} {t.buys.n === 1 ? 'buy' : 'buys'} so far</span>
            </div>
          )}
          {days.length > 0 && (
            <div className="ov-result">
              <span className="ov-sub">Day trade · est. net</span>
              <b className="ov-big">{signedWonExact(t.trader.daytrade_net)}</b>
              <span className="ov-sub-inline">since {shortDate(days[0].date)}</span>
            </div>
          )}
        </div>
      )}
      <ul className="ov-facts ov-facts-line">
        <li><span>Cash</span><b>{wonShort(t.trader.cash)}</b></li>
        <li><span>ETF gain</span><b>{signedWon(t.trader.gain)} ({signedPct(t.trader.gain_pct)})</b></li>
        {last && <li><span>Last buy · {last.period.replace(/^\d{4}-/, '')}</span><b>{wonShort(last.bought)} · {pct(last.ret)}</b></li>}
      </ul>
    </>
  )
}
