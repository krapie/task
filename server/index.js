import express from 'express'
import pg from 'pg'
import { randomBytes, randomUUID, timingSafeEqual } from 'crypto'
import fetch from 'node-fetch'
import webpush from 'web-push'
import { load as loadHtml } from 'cheerio'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { getOrCreateRetro } from './retro.js'
import { TranslateError, translateTexts } from './translate.js'
import { MAX_AUDIO_BYTES, UNAVAILABLE, VoiceError, auditName, forwardVoice } from './voice.js'
import { startMetricsServer, telemetry, withSpan } from './telemetry.js'
import { poolOptions, warmPool } from './pool.js'
import { noteAccess, NOTE_EDIT_AUDIT_WINDOW_MINUTES } from './notes-access.js'
import { occursOn } from './recurrence.js'
import { fmtDate, parseDate, routineHistory } from './streaks.js'
import { ACTIVE as RESERVATION_ACTIVE, FINISHED as RESERVATION_FINISHED, STATES as RESERVATION_STATES, canMove, jobFromInput, sameBooking, PRESSED_ON_CANCEL, pushFor, kstDate, seriesPlan, seriesPush } from './reservations.js'
import { AGENT_LOGIN_STATUSES, SEED_SITES, allowedDomains, duplicateOf, firstVisit, siteChanges, siteFromInput, tooManyDomains } from './browser-sites.js'
import { browserSession } from './browser-session.js'
import { CATEGORIES as NEWS_CATEGORIES, getNews, newsSources, sanitizeHtml, warmNews } from './news.js'
import { latestDigest, startDigestScheduler } from './news-digest.js'

const PORT = process.env.PORT || 3000
// Sign-in is on auth.kevinprk.com. The web app sends access tokens from
// GET /api/token?aud=task (client "task": admins only); they are verified
// here against the auth JWKS.
const AUTH_ISSUER = (process.env.AUTH_ISSUER || 'https://auth.kevinprk.com').replace(/\/$/, '')
const AUTH_AUDIENCE = process.env.AUTH_AUDIENCE || 'task'
// The keys are downloaded at start and refreshed in the background (keepJwksWarm), well inside the cache age, so no
// request waits for the download through Cloudflare (a cold start once made every first request take about 2 s).
const JWKS = createRemoteJWKSet(new URL(`${AUTH_ISSUER}/keys`), { cacheMaxAge: 2 * 60 * 60_000 })
const MAIL_BRIDGE_URL = process.env.MAIL_BRIDGE_URL || 'http://localhost:3001'
const FINANCE_URL = process.env.FINANCE_URL || 'http://finance-svc:3002'
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || ''
// Personal assistant: the operator's personal profile (in-cluster, bearer token),
// and the token ops uses to ask for a push when a scheduled report is ready.
const OPERATOR_URL = (process.env.OPERATOR_URL || 'http://operator-svc.ops.svc').replace(/\/$/, '')
const PERSONAL_TOKEN = process.env.PERSONAL_TOKEN || ''
const INTERNAL_PUSH_TOKEN = process.env.INTERNAL_PUSH_TOKEN || ''
// Voice for the Assistant tab: a `mic serve` service in the cluster (server/voice.js).
const MIC_URL = (process.env.MIC_URL || '').replace(/\/$/, '')
const MIC_TOKEN = process.env.MIC_TOKEN || ''
const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || ''
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || ''
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@localhost'
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || ''
const TRANSLATE_MODEL = 'claude-haiku-4-5-20251001'
const MAX_TRANSLATE_CHARS = 8000
// Higher than MAX_TRANSLATE_CHARS because this only counts actual text-node
// content (markup, scripts, styles already excluded), so the same cap would
// be needlessly strict here.
const MAX_HTML_TRANSLATE_CHARS = 12000

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)
}

// The web UI polls in bursts; the default 10 s idle timeout closed every connection in between, so each burst paid
// 90-300 ms of pg.connect (traces, 2026-10-31) against 1-6 ms of query. Idle connections are kept for ever and a few are
// opened at start (pool.js); TCP keepalive drops one that a NAT or a postgres restart killed silently.
const pool = new pg.Pool(poolOptions(process.env.POSTGRES_URL, { max: 8, application_name: 'task-api' }))
// Without a listener a dropped idle connection (postgres restart) is an uncaught 'error' event and kills the process.
pool.on('error', err => console.error('pg pool:', err.message))

// The sites of the assistant's browser (docs/apps/browser-agent.md). A fresh table is seeded once with the sites the
// browser knew before the list was editable; a later start never re-adds what the owner removed.
async function initBrowserSites() {
  // One transaction under an advisory lock: two pods starting together, or a crash in the middle, cannot leave a doubled or a partial seed.
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    await c.query('SELECT pg_advisory_xact_lock(7240101)')
    const had = (await c.query(`SELECT to_regclass('browser_sites') AS t`)).rows[0].t
    await c.query(`
      CREATE TABLE IF NOT EXISTS browser_sites (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        url TEXT NOT NULL,
        domains TEXT[] NOT NULL,
        login_domains TEXT[] NOT NULL DEFAULT '{}',
        quick_link BOOLEAN NOT NULL DEFAULT true,
        enabled BOOLEAN NOT NULL DEFAULT true,
        note TEXT NOT NULL DEFAULT '',
        login_status TEXT NOT NULL DEFAULT 'unknown',
        login_checked_at TIMESTAMPTZ,
        login_note TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT 'owner',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `)
    if (!had) {
      for (const s of SEED_SITES) {
        await c.query('INSERT INTO browser_sites (id, label, url, domains, quick_link, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [randomUUID(), s.label, s.url, s.domains, s.quick_link, s.note ?? '', 'seed'])
      }
    }
    await c.query('COMMIT')
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    c.release()
  }
}

// Scheduled reservations: the owner approves a job (the passkey), the operator runs it at the opening time (docs/apps/browser-agent.md).
async function initReservations() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS reservation_jobs (
      id TEXT PRIMARY KEY,
      shop_name TEXT NOT NULL,
      shop_url TEXT NOT NULL,
      party INTEGER NOT NULL,
      slots TEXT[] NOT NULL,
      open_time TEXT NOT NULL,
      date TEXT NOT NULL,
      fire_at TIMESTAMPTZ NOT NULL,
      mode TEXT NOT NULL DEFAULT 'live',
      state TEXT NOT NULL DEFAULT 'scheduled',
      result JSONB NOT NULL DEFAULT '{}',
      attempts JSONB NOT NULL DEFAULT '[]',
      created_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS reservation_jobs_state ON reservation_jobs (state, fire_at);
    ALTER TABLE reservation_jobs ADD COLUMN IF NOT EXISTS series_id TEXT;
    ALTER TABLE reservation_jobs ADD COLUMN IF NOT EXISTS options JSONB NOT NULL DEFAULT '{}';
    CREATE TABLE IF NOT EXISTS reservation_series (
      id TEXT PRIMARY KEY,
      shop_name TEXT NOT NULL,
      shop_url TEXT NOT NULL,
      party INTEGER NOT NULL,
      slots TEXT[] NOT NULL,
      open_time TEXT NOT NULL,
      ends_on TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'active',
      last_date TEXT,
      note TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS reservation_watches (
      id TEXT PRIMARY KEY,
      shop_name TEXT NOT NULL,
      shop_url TEXT NOT NULL,
      party INTEGER NOT NULL,
      dates TEXT[] NOT NULL,
      from_time TEXT NOT NULL,
      to_time TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'live',
      state TEXT NOT NULL DEFAULT 'active',
      expires_on TEXT NOT NULL,
      last_checked_at TIMESTAMPTZ,
      last_note TEXT NOT NULL DEFAULT '',
      hits INTEGER NOT NULL DEFAULT 0,
      notified JSONB NOT NULL DEFAULT '{}',
      failures INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE reservation_watches ADD COLUMN IF NOT EXISTS failures INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX IF NOT EXISTS reservation_watches_state ON reservation_watches (state)
  `)
}

// The daily series: once every 5 minutes, make the next day's job for each active series (see reservations.js, seriesPlan). The claim
// on last_date is one UPDATE, so a job is made once even if two ticks overlap; a job that already exists for the shop and day (a card
// job, a SQL job) is kept and no second one is made.
let seriesTicking = false
async function seriesTick() {
  if (seriesTicking) return
  seriesTicking = true
  try {
    const { rows } = await pool.query("SELECT * FROM reservation_series WHERE state = 'active' ORDER BY created_at")
    for (const s of rows) {
      // Its own jobs, and any job (a card, SQL) for the same shop from the day the series began: a reservation acquired any way ends it.
      const jobs = (await pool.query('SELECT date, state FROM reservation_jobs WHERE series_id = $1 OR (shop_url = $2 AND date >= $3)', [s.id, s.shop_url, kstDate(new Date(s.created_at))])).rows
      const plan = seriesPlan(s, jobs)
      if (plan.action === 'done' || plan.action === 'ended') {
        const upd = await pool.query("UPDATE reservation_series SET state = $2 WHERE id = $1 AND state = 'active'", [s.id, plan.action])
        const msg = upd.rowCount ? seriesPush(s, plan.action) : null
        if (msg) sendPushToAll({ ...msg, tag: 'reservation', url: '/#/assistant' }).catch((err) => console.error(`series push: ${err.message}`))
        continue
      }
      if (plan.action !== 'create') continue
      const claim = await pool.query("UPDATE reservation_series SET last_date = $2 WHERE id = $1 AND state = 'active' AND (last_date IS NULL OR last_date < $2) RETURNING id", [s.id, plan.date])
      if (!claim.rowCount) continue
      let j
      try {
        j = jobFromInput({ shop_name: s.shop_name, shop_url: s.shop_url, party: s.party, slots: s.slots, open_time: s.open_time, date: plan.date, mode: 'live' }, allowedDomains((await listSites()).filter((x) => x.enabled)))
      } catch (err) {
        await pool.query("UPDATE reservation_series SET state = 'paused', note = $2 WHERE id = $1", [s.id, String(err.message).slice(0, 200)])
        sendPushToAll({ ...seriesPush(s, 'paused', err.message), tag: 'reservation', url: '/#/assistant' }).catch(() => {})
        continue
      }
      const dup = await pool.query("SELECT 1 FROM reservation_jobs WHERE shop_url = $1 AND date = $2 AND state <> 'cancelled'", [j.shop_url, j.date])
      if (dup.rowCount) continue
      const id = randomUUID()
      try {
        await pool.query('INSERT INTO reservation_jobs (id, shop_name, shop_url, party, slots, open_time, date, fire_at, mode, created_by, series_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, j.shop_name, j.shop_url, j.party, j.slots, j.open_time, j.date, j.fire_at, j.mode, s.created_by, s.id])
      } catch (err) {
        // The day was claimed but no job exists: give the claim back so the next tick tries again.
        await pool.query('UPDATE reservation_series SET last_date = $3 WHERE id = $1 AND last_date = $2', [s.id, plan.date, s.last_date]).catch(() => {})
        throw err
      }
      await pool.query('INSERT INTO audit_log (event) VALUES ($1)', [`reservation_series_job:${s.id}:${id}`]).catch(() => {})
      console.log(`reservation series ${s.id}: job ${id} for ${j.date}`)
    }
  } catch (err) {
    console.error(`reservation series: ${err.message}`)
  } finally {
    seriesTicking = false
  }
}

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS templates (
      id TEXT PRIMARY KEY,
      slot TEXT NOT NULL,
      text TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      group_id UUID DEFAULT NULL,
      created_at BIGINT NOT NULL
    );
    ALTER TABLE templates ADD COLUMN IF NOT EXISTS group_id UUID DEFAULT NULL;
    CREATE TABLE IF NOT EXISTS daily_additions (
      id TEXT PRIMARY KEY,
      slot_date TEXT NOT NULL,
      text TEXT NOT NULL,
      completed BOOLEAN NOT NULL DEFAULT false,
      created_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS template_completions (
      template_id TEXT NOT NULL,
      slot_date TEXT NOT NULL,
      PRIMARY KEY (template_id, slot_date)
    );
    CREATE TABLE IF NOT EXISTS template_skips (
      template_id TEXT NOT NULL,
      slot_date TEXT NOT NULL,
      PRIMARY KEY (template_id, slot_date)
    );
    CREATE TABLE IF NOT EXISTS day_skips (
      slot_date TEXT PRIMARY KEY,
      reason TEXT NOT NULL DEFAULT '',
      created_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      time TEXT,
      recurrence TEXT,
      created_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS event_completions (
      event_id TEXT NOT NULL,
      slot_date TEXT NOT NULL,
      PRIMARY KEY (event_id, slot_date)
    );
    -- Sign-in moved to auth.kevinprk.com (2026-09-28): drop the old local
    -- session and passkey tables.
    DROP TABLE IF EXISTS refresh_tokens;
    DROP TABLE IF EXISTS webauthn_credentials;
    CREATE TABLE IF NOT EXISTS audit_log (
      id SERIAL PRIMARY KEY,
      event TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS todos (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      completed BOOLEAN NOT NULL DEFAULT false,
      due_date TEXT,
      group_id UUID DEFAULT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    ALTER TABLE todos ADD COLUMN IF NOT EXISTS group_id UUID DEFAULT NULL;
    ALTER TABLE events ADD COLUMN IF NOT EXISTS details TEXT NOT NULL DEFAULT '';
    CREATE TABLE IF NOT EXISTS news_saved (
      link TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT,
      published TEXT,
      preview TEXT,
      flagged BOOLEAN NOT NULL DEFAULT true,
      saved_at TIMESTAMPTZ DEFAULT NOW()
    );
    -- Stories saved before several sources existed all came from GeekNews: the default backfills them once,
    -- then goes, so a later save without a source stays NULL instead of claiming GeekNews.
    ALTER TABLE news_saved ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'GeekNews';
    ALTER TABLE news_saved ALTER COLUMN source DROP DEFAULT;
    -- The Overview's news summary (server/news-digest.js): one row per run, the newest is shown.
    CREATE TABLE IF NOT EXISTS news_digest (
      id BIGSERIAL PRIMARY KEY,
      generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      model TEXT NOT NULL,
      input_hash TEXT NOT NULL,
      items INTEGER NOT NULL,
      digest JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS goal_periods (
      id TEXT PRIMARY KEY,
      year INTEGER NOT NULL,
      half INTEGER NOT NULL CHECK (half IN (1, 2)),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(year, half)
    );
    -- 'general' is a single always-present bucket-list period, separate from
    -- the half-year ones (kind='half'). Its year/half are NULL.
    -- 'year' is one annual period per year (half NULL); shown between General
    -- and the half-year column.
    ALTER TABLE goal_periods ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'half';
    ALTER TABLE goal_periods ALTER COLUMN year DROP NOT NULL;
    ALTER TABLE goal_periods ALTER COLUMN half DROP NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS goal_periods_general_uniq ON goal_periods (kind) WHERE kind = 'general';
    -- half is NULL for year periods, so UNIQUE(year, half) does not dedupe them.
    CREATE UNIQUE INDEX IF NOT EXISTS goal_periods_year_uniq ON goal_periods (year) WHERE kind = 'year';
    -- 'retro' is the yearly retrospective (Keep / Problem / Try / Action Items as categories); one per year.
    CREATE UNIQUE INDEX IF NOT EXISTS goal_periods_retro_uniq ON goal_periods (year) WHERE kind = 'retro';
    CREATE TABLE IF NOT EXISTS goal_categories (
      id TEXT PRIMARY KEY,
      period_id TEXT NOT NULL REFERENCES goal_periods(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS goal_items (
      id TEXT PRIMARY KEY,
      category_id TEXT NOT NULL REFERENCES goal_categories(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      completed BOOLEAN NOT NULL DEFAULT false,
      crossed_out BOOLEAN NOT NULL DEFAULT false,
      note TEXT,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS username TEXT;
    ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS user_agent TEXT;
  `)
  // Notes (was assistant_memory): the owner's general notes, searched by the assistant.
  // Rename keeps rows and grants; the assistant_memory view keeps an older operator image working during rollout.
  await pool.query(`
    DO $$ BEGIN
      IF to_regclass('public.notes') IS NULL AND (SELECT relkind FROM pg_class WHERE oid = to_regclass('public.assistant_memory')) = 'r' THEN
        ALTER TABLE assistant_memory RENAME TO notes;
      END IF;
    END $$;
    CREATE TABLE IF NOT EXISTS notes (
      key TEXT PRIMARY KEY,
      title TEXT,
      body TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE notes ADD COLUMN IF NOT EXISTS title TEXT;
    ALTER TABLE notes ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  `)
  // Hidden notes are only shown with the passkey. One statement batch = one transaction: the column is added with
  // default true (every note that exists now is hidden), then the default for new notes becomes false. A later
  // start finds the column and only repeats the harmless SET DEFAULT.
  await pool.query(`
    ALTER TABLE notes ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE notes ALTER COLUMN hidden SET DEFAULT false;
  `)
  await pool.query(`UPDATE notes SET created_at = updated_at WHERE created_at > updated_at`)
  await pool.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS fts tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(title, '') || ' ' || body)) STORED`)
  await pool.query('CREATE INDEX IF NOT EXISTS notes_fts_idx ON notes USING GIN (fts)')
  await initBrowserSites()
  await initReservations()
  setTimeout(seriesTick, 60_000).unref()
  setInterval(seriesTick, 5 * 60_000).unref()
  await pool.query('CREATE EXTENSION IF NOT EXISTS pg_trgm').then(
    () => pool.query(`CREATE INDEX IF NOT EXISTS notes_trgm_idx ON notes USING GIN ((coalesce(title, '') || ' ' || body) gin_trgm_ops)`),
  ).catch(err => console.warn('notes pg_trgm:', err.message))
  await pool.query('CREATE OR REPLACE VIEW assistant_memory AS SELECT key, title, body, updated_at FROM notes')
  // The operator reads these as agent_ro; best effort (the role may not exist locally).
  await pool.query('GRANT SELECT ON notes, assistant_memory TO agent_ro').catch(err => console.warn('notes grant:', err.message))
  await pool.query(`
    INSERT INTO settings VALUES ('rotateHour', '6') ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('rotateMinute', '0') ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('keepBonus', 'false') ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('workWeek', 'mon-fri') ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('last_mail_push_at', to_char(NOW(), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('taskNotifyEnabled', 'false') ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('taskNotifyHour', '9') ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('taskNotifyMinute', '0') ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('taskNotifyTz', 'UTC') ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('financeNotifyEnabled', 'false') ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('financeNotifyDay', '1') ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('financeNotifyHour', '9') ON CONFLICT DO NOTHING;
    INSERT INTO settings VALUES ('financeNotifyMinute', '0') ON CONFLICT DO NOTHING;
  `)
}

const app = express()
app.use(telemetry)
app.use(express.json({ limit: '400kb' }))

async function audit(event, req) {
  const ip = req.ip || req.headers['x-forwarded-for'] || null
  const ua = req.headers['user-agent'] || null
  await pool.query('INSERT INTO audit_log (event, ip, user_agent) VALUES ($1, $2, $3)', [event, ip, ua]).catch(() => {})
}

async function verifyToken(req) {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) return null
  return withSpan('auth.verify', async (span) => {
    try {
      const { payload } = await jwtVerify(header.slice(7), JWKS, {
        issuer: AUTH_ISSUER,
        audience: AUTH_AUDIENCE,
        algorithms: ['RS256'],
        clockTolerance: 30,
      })
      return payload
    } catch {
      span.setAttribute('auth.result', 'invalid')
      return null
    }
  })
}

// Downloads the signing keys now (at most 5 s of waiting) and again every 30 minutes. A failed download keeps the
// keys already cached; jose also fetches by itself when a token names an unknown key.
async function keepJwksWarm() {
  const reload = () => withSpan('auth.jwks.reload', () => JWKS.reload()).catch((e) => console.error('JWKS reload failed:', e.message))
  await Promise.race([reload(), new Promise((r) => setTimeout(r, 5000))])
  setInterval(reload, 30 * 60_000).unref()
}

async function auth(req, res, next) {
  const payload = await verifyToken(req)
  if (!payload) return res.status(401).json({ error: 'Unauthorized' })
  req.user = { username: payload.preferred_username, sub: payload.sub }
  next()
}

// ── Step-up auth (passkey) for Assets and Health ────────────────────────
// Two-tier trust boundary: a normal session token never reaches
// /api/assets/* or /api/health-data/*. Only a step-up token does: auth
// issues it for GET /api/token?aud=task&step_up=1 when a passkey was verified
// in the last 6 hours; the token itself lives 5 minutes (auth re-issues it silently).
// On top of that, only the users in STEP_UP_USERS (personal data of one
// person) pass; any other admin gets 403 even with a valid passkey.
const STEP_UP_USERS = new Set(
  (process.env.STEP_UP_USERS || 'kevinprk').split(',').map(s => s.trim()).filter(Boolean)
)

async function stepUpAuth(req, res, next) {
  res.set('Cache-Control', 'no-store')
  const payload = await verifyToken(req)
  if (!payload || payload.step_up !== true || !payload.amr?.includes('hwk')) {
    return res.status(401).json({ error: 'Step-up session expired or invalid' })
  }
  if (!STEP_UP_USERS.has(payload.preferred_username)) {
    await audit('step_up_denied', req)
    return res.status(403).json({ error: 'Forbidden' })
  }
  req.user = { username: payload.preferred_username, sub: payload.sub }
  next()
}
const assetAuth = stepUpAuth

// ── Health (Apple Health summary) ──────────────────────────────────────
// Reads ONE view, hk_task_summary, in the health DB on store-postgres as role
// health_task, which can read nothing else (no raw samples, no GPS routes).
// See ~/homeserver/docs/health-dashboard.md.
const healthPool = process.env.HEALTH_POSTGRES_URL
  ? new pg.Pool(poolOptions(process.env.HEALTH_POSTGRES_URL, { max: 2, application_name: 'task-api-health' }))
  : null
healthPool?.on('error', err => console.error('health pool:', err.message))

app.get('/api/health-data/summary', stepUpAuth, async (req, res) => {
  if (!healthPool) return res.status(503).json({ error: 'Health data not configured' })
  await audit('health_tab_view', req)
  try {
    const { rows } = await healthPool.query('SELECT summary FROM hk_task_summary')
    res.json(rows[0]?.summary ?? null)
  } catch (err) {
    console.error('health summary:', err.message)
    res.status(502).json({ error: 'Health data unavailable' })
  }
})

// Health-checkup reports (results of a PDF checkup, no identifiers). A second view, hk_task_reports,
// granted to the same role; loaded on demand so the summary stays small and fast.
app.get('/api/health-data/reports', stepUpAuth, async (req, res) => {
  if (!healthPool) return res.status(503).json({ error: 'Health data not configured' })
  await audit('health_reports_view', req)
  try {
    const { rows } = await healthPool.query('SELECT reports FROM hk_task_reports')
    res.json(rows[0]?.reports ?? [])
  } catch (err) {
    console.error('health reports:', err.message)
    res.status(502).json({ error: 'Health data unavailable' })
  }
})

// ── Trader (summary from ops) ─────────────────────────────────────────
// The Trader views are fetched from ops GET /internal/trader-summary with its own token
// (TRADER_SUMMARY_TOKEN): the same numbers as the admin Trader tab, reduced to a summary with no run
// or order ids. Passkey step-up only, like Health and Assets (docs/apps/trader.md, "Task app").
const TRADER_SUMMARY_URL = (process.env.TRADER_SUMMARY_URL || '').replace(/\/$/, '')
const TRADER_SUMMARY_TOKEN = process.env.TRADER_SUMMARY_TOKEN || ''
let traderCache = null
let traderCacheAt = 0
let traderInflight = null

// One fetch at a time: the Overview asks on every unlock and the Trader tab may ask together with it.
function fetchTraderSummary() {
  traderInflight ??= fetch(`${TRADER_SUMMARY_URL}/internal/trader-summary?env=auto`, {
    headers: { Authorization: `Bearer ${TRADER_SUMMARY_TOKEN}` },
    signal: AbortSignal.timeout(10_000),
  })
    .then(async r => {
      if (!r.ok) throw new Error(`ops answered ${r.status}`)
      traderCache = await r.json()
      traderCacheAt = Date.now()
      return traderCache
    })
    .finally(() => { traderInflight = null })
  return traderInflight
}

app.get('/api/trader/summary', stepUpAuth, async (req, res) => {
  if (!TRADER_SUMMARY_URL || !TRADER_SUMMARY_TOKEN) return res.status(503).json({ error: 'Trader data not configured' })
  await audit('trader_view', req)
  if (traderCache && Date.now() - traderCacheAt < 60_000) return res.json(traderCache)
  try {
    res.json(await fetchTraderSummary())
  } catch (err) {
    console.error('trader summary:', err.message)
    res.status(502).json({ error: 'Trader data unavailable' })
  }
})

// ── Assets (finance) proxy ──────────────────────────────────────────────
// Everything below requires BOTH a normal session (auth) and a live
// passkey-issued asset token (assetAuth) — the actual amounts live in the
// finance service, this just forwards after both checks pass.
async function financeProxy(req, res, path, init = {}) {
  try {
    const r = await fetch(`${FINANCE_URL}${path}`, {
      ...init,
      headers: { 'x-internal-key': INTERNAL_API_KEY, 'Content-Type': 'application/json', ...init.headers },
    })
    const body = await r.json().catch(() => ({}))
    res.status(r.status).json(body)
  } catch (err) {
    res.status(502).json({ error: 'finance service unreachable', detail: err.message })
  }
}

app.get('/api/assets/summary', assetAuth, async (req, res) => {
  await audit('asset_tab_view', req)
  await financeProxy(req, res, '/internal/summary')
})
app.get('/api/assets/status', assetAuth, (req, res) => financeProxy(req, res, '/internal/status'))
app.post('/api/assets/sync', assetAuth, async (req, res) => {
  await audit('asset_sync', req)
  await financeProxy(req, res, '/internal/sync', { method: 'POST' })
})
app.get('/api/assets/password', assetAuth, (req, res) => financeProxy(req, res, '/internal/password'))
app.post('/api/assets/password', assetAuth, async (req, res) => {
  await audit('asset_password_set', req)
  await financeProxy(req, res, '/internal/password', { method: 'POST', body: JSON.stringify(req.body) })
})

// Monthly reminder settings — kept in task's own settings table (the
// scheduler that reads them lives here too), not proxied to finance.
app.get('/api/assets/notify-settings', assetAuth, async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT key, value FROM settings WHERE key IN ('financeNotifyEnabled','financeNotifyDay','financeNotifyHour','financeNotifyMinute')`
  )
  res.json(Object.fromEntries(rows.map(r => [r.key, r.value])))
})
app.post('/api/assets/notify-settings', assetAuth, async (req, res) => {
  const { financeNotifyEnabled, financeNotifyDay, financeNotifyHour, financeNotifyMinute } = req.body ?? {}
  const upsert = 'INSERT INTO settings VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value'
  if (financeNotifyEnabled !== undefined) await pool.query(upsert, ['financeNotifyEnabled', String(financeNotifyEnabled)])
  if (financeNotifyDay !== undefined) await pool.query(upsert, ['financeNotifyDay', String(financeNotifyDay)])
  if (financeNotifyHour !== undefined) await pool.query(upsert, ['financeNotifyHour', String(financeNotifyHour)])
  if (financeNotifyMinute !== undefined) await pool.query(upsert, ['financeNotifyMinute', String(financeNotifyMinute)])
  res.json({ ok: true })
})

// ── Health ──────────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => res.json({ ok: true }))

// ── Auth ────────────────────────────────────────────────────────────
app.get('/api/auth/me', auth, (req, res) => {
  res.json({ username: req.user.username })
})

// ── Templates ───────────────────────────────────────────────────────
app.get('/api/templates', auth, async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM templates ORDER BY slot, position')
  const grouped = { mon: [], tue: [], wed: [], thu: [], fri: [], weekend: [] }
  for (const row of rows) {
    if (Object.prototype.hasOwnProperty.call(grouped, row.slot)) grouped[row.slot].push(row)
  }
  res.json(grouped)
})

app.post('/api/templates', auth, async (req, res) => {
  const { slot, text } = req.body ?? {}
  const VALID = ['mon', 'tue', 'wed', 'thu', 'fri', 'weekend']
  if (!VALID.includes(slot) || !text?.trim()) return res.status(400).json({ error: 'Invalid slot or text' })
  const { rows: [{ m }] } = await pool.query('SELECT MAX(position) as m FROM templates WHERE slot = $1', [slot])
  const position = (m ?? -1) + 1
  const id = randomUUID()
  const now = Date.now()
  await pool.query('INSERT INTO templates VALUES ($1, $2, $3, $4, $5)', [id, slot, text.trim(), position, now])
  res.json({ id, slot, text: text.trim(), position, created_at: now })
})

app.put('/api/templates/reorder', auth, async (req, res) => {
  const { slot, ids } = req.body ?? {}
  if (!Array.isArray(ids)) return res.status(400).json({ error: 'ids must be array' })
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    for (let i = 0; i < ids.length; i++) {
      await client.query('UPDATE templates SET position = $1 WHERE id = $2 AND slot = $3', [i, ids[i], slot])
    }
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
  res.json({ ok: true })
})

app.put('/api/templates/:id', auth, async (req, res) => {
  const { text } = req.body ?? {}
  if (!text?.trim()) return res.status(400).json({ error: 'Text required' })
  await pool.query('UPDATE templates SET text = $1 WHERE id = $2', [text.trim(), req.params.id])
  const { rows: [row] } = await pool.query('SELECT * FROM templates WHERE id = $1', [req.params.id])
  res.json(row)
})

app.delete('/api/templates/:id', auth, async (req, res) => {
  await pool.query('DELETE FROM templates WHERE id = $1', [req.params.id])
  await pool.query('DELETE FROM template_completions WHERE template_id = $1', [req.params.id])
  await pool.query('DELETE FROM template_skips WHERE template_id = $1', [req.params.id])
  res.json({ ok: true })
})

// Link two templates into an OR-group
app.post('/api/templates/:id/link', auth, async (req, res) => {
  const { target_id } = req.body ?? {}
  if (!target_id) return res.status(400).json({ error: 'target_id required' })
  const { rows } = await pool.query('SELECT id, group_id FROM templates WHERE id = ANY($1)', [[req.params.id, target_id]])
  if (rows.length < 2) return res.status(404).json({ error: 'One or both templates not found' })
  const existingGroup = rows.find(r => r.group_id)?.group_id ?? randomUUID()
  await pool.query('UPDATE templates SET group_id = $1 WHERE id = ANY($2)', [existingGroup, [req.params.id, target_id]])
  const { rows: updated } = await pool.query('SELECT * FROM templates WHERE id = ANY($1)', [[req.params.id, target_id]])
  res.json(updated)
})

// Remove a template from its OR-group
app.delete('/api/templates/:id/link', auth, async (req, res) => {
  await pool.query('UPDATE templates SET group_id = NULL WHERE id = $1', [req.params.id])
  res.json({ ok: true })
})

// ── Daily ───────────────────────────────────────────────────────────
const DOW_TO_SLOT_MON_FRI = ['weekend', 'mon', 'tue', 'wed', 'thu', 'fri', 'weekend']

app.get('/api/daily/:slotDate', auth, async (req, res) => {
  const { slotDate } = req.params
  if (!/^\d{4}-\d{2}-\d{2}$/.test(slotDate)) return res.status(400).json({ error: 'Invalid date' })
  const [y, m, d] = slotDate.split('-').map(Number)
  const slot = DOW_TO_SLOT_MON_FRI[new Date(y, m - 1, d).getDay()]
  const { rows: templates } = await pool.query('SELECT * FROM templates WHERE slot = $1 ORDER BY position', [slot])
  const { rows: completionRows } = await pool.query(
    'SELECT template_id FROM template_completions WHERE slot_date = $1', [slotDate]
  )
  const completedIds = new Set(completionRows.map(r => r.template_id))
  const { rows: additions } = await pool.query(
    'SELECT * FROM daily_additions WHERE slot_date = $1 ORDER BY created_at', [slotDate]
  )
  const { rows: ecRows } = await pool.query(
    'SELECT event_id FROM event_completions WHERE slot_date = $1', [slotDate]
  )
  const { rows: skipRows } = await pool.query(
    'SELECT template_id FROM template_skips WHERE slot_date = $1', [slotDate]
  )
  const { rows: [dayOff] } = await pool.query('SELECT reason FROM day_skips WHERE slot_date = $1', [slotDate])
  res.json({
    slotDate,
    slot,
    dayOff: dayOff ? { reason: dayOff.reason } : null,
    templates: templates.map(t => ({ ...t, completed: completedIds.has(t.id) })),
    completionIds: completionRows.map(r => r.template_id),
    additions,
    eventCompletions: ecRows.map(r => r.event_id),
    skipIds: skipRows.map(r => r.template_id),
  })
})

// Hide a routine template for a single slot date
app.post('/api/daily/skip', auth, async (req, res) => {
  const { id, slotDate, skipped } = req.body ?? {}
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(slotDate ?? '')) return res.status(400).json({ error: 'Missing fields' })
  if (skipped) {
    await pool.query('INSERT INTO template_skips VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, slotDate])
  } else {
    await pool.query('DELETE FROM template_skips WHERE template_id = $1 AND slot_date = $2', [id, slotDate])
  }
  res.json({ ok: true })
})

// Days off (vacation): the routines of a slot date are hidden and not counted. Bonus items, events and todos stay.
// Keyed by slot date like completions and skips; the client turns a calendar range into slot dates.
const DAY_OFF_MAX = 60
app.get('/api/daily-off', auth, async (req, res) => {
  const { from, to } = req.query
  if (!DATE_RE.test(from ?? '') || !DATE_RE.test(to ?? '')) return res.status(400).json({ error: 'from and to (YYYY-MM-DD) required' })
  const { rows } = await pool.query(
    'SELECT slot_date, reason FROM day_skips WHERE slot_date >= $1 AND slot_date <= $2 ORDER BY slot_date', [from, to]
  )
  res.json(rows)
})

app.post('/api/daily/dayoff', auth, async (req, res) => {
  const { slotDates, off, reason } = req.body ?? {}
  if (!Array.isArray(slotDates) || slotDates.length === 0 || slotDates.length > DAY_OFF_MAX
    || !slotDates.every(d => typeof d === 'string' && DATE_RE.test(d))) {
    return res.status(400).json({ error: `slotDates: 1-${DAY_OFF_MAX} dates (YYYY-MM-DD) required` })
  }
  const dates = [...new Set(slotDates)]
  if (off) {
    const text = typeof reason === 'string' ? reason.trim().slice(0, 100) : ''
    await pool.query(
      `INSERT INTO day_skips (slot_date, reason, created_at) SELECT d, $2::text, $3::bigint FROM unnest($1::text[]) AS d
       ON CONFLICT (slot_date) DO UPDATE SET reason = EXCLUDED.reason`,
      [dates, text, Date.now()]
    )
  } else {
    await pool.query('DELETE FROM day_skips WHERE slot_date = ANY($1::text[])', [dates])
  }
  res.json({ ok: true, count: dates.length })
})

// Routine history for the Tasks tab heatmap (server/streaks.js). `today` is the
// active slot date and `tz` the browser's time zone: the client knows the reset hour.
app.get('/api/routines/history', auth, async (req, res) => {
  const { today, date, tz } = req.query
  // A real calendar day: the shape alone lets 2026-13-40 through, and that throws below.
  const realDay = v => typeof v === 'string' && DATE_RE.test(v) && fmtDate(parseDate(v)) === v
  if (!realDay(today)) return res.status(400).json({ error: 'today (YYYY-MM-DD) required' })
  if (date !== undefined && !realDay(date)) return res.status(400).json({ error: 'date must be YYYY-MM-DD' })
  let timeZone = 'Asia/Seoul'
  if (tz !== undefined) {
    if (typeof tz !== 'string') return res.status(400).json({ error: 'Unknown tz' })
    try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); timeZone = tz } catch { return res.status(400).json({ error: 'Unknown tz' }) }
  }
  try {
    const weeks = 53
    const from = fmtDate(parseDate(today) - (weeks * 7 + 7) * 86_400_000)
    const [{ rows: templates }, { rows: comp }, { rows: skip }, { rows: off }, { rows: [ww] }] = await Promise.all([
      pool.query('SELECT id, slot, created_at FROM templates'),
      pool.query('SELECT template_id, slot_date FROM template_completions WHERE slot_date >= $1 AND slot_date <= $2', [from, today]),
      pool.query('SELECT template_id, slot_date FROM template_skips WHERE slot_date >= $1 AND slot_date <= $2', [from, today]),
      pool.query('SELECT slot_date FROM day_skips WHERE slot_date >= $1 AND slot_date <= $2', [from, today]),
      pool.query("SELECT value FROM settings WHERE key = 'workWeek'"),
    ])
    res.json(routineHistory({
      templates,
      completions: new Set(comp.map(r => `${r.template_id}|${r.slot_date}`)),
      skips: new Set(skip.map(r => `${r.template_id}|${r.slot_date}`)),
      daysOff: new Set(off.map(r => r.slot_date)),
      workWeek: ww?.value ?? 'mon-fri',
      today,
      date,
      weeks,
      timeZone,
    }))
  } catch (err) {
    console.error('routines/history:', err)
    res.status(500).json({ error: 'Could not load the routine history' })
  }
})

app.post('/api/daily/additions', auth, async (req, res) => {
  const { slotDate, text } = req.body ?? {}
  if (!slotDate || !text?.trim()) return res.status(400).json({ error: 'Missing fields' })
  const id = randomUUID()
  const now = Date.now()
  await pool.query('INSERT INTO daily_additions VALUES ($1, $2, $3, false, $4)', [id, slotDate, text.trim(), now])
  res.json({ id, slot_date: slotDate, text: text.trim(), completed: false, created_at: now })
})

app.put('/api/daily/additions/:id', auth, async (req, res) => {
  const { text } = req.body ?? {}
  if (!text?.trim()) return res.status(400).json({ error: 'Text required' })
  await pool.query('UPDATE daily_additions SET text = $1 WHERE id = $2', [text.trim(), req.params.id])
  const { rows: [row] } = await pool.query('SELECT * FROM daily_additions WHERE id = $1', [req.params.id])
  res.json(row)
})

app.delete('/api/daily/additions/:id', auth, async (req, res) => {
  await pool.query('DELETE FROM daily_additions WHERE id = $1', [req.params.id])
  res.json({ ok: true })
})

app.post('/api/daily/toggle', auth, async (req, res) => {
  const { type, id, slotDate, completed } = req.body ?? {}
  if (type === 'template') {
    if (completed) {
      await pool.query(
        'INSERT INTO template_completions VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, slotDate]
      )
      // Propagate to OR-group members
      const { rows: [tmpl] } = await pool.query('SELECT group_id FROM templates WHERE id = $1', [id])
      let groupCompleted = []
      if (tmpl?.group_id) {
        const { rows: members } = await pool.query(
          'SELECT id FROM templates WHERE group_id = $1 AND id != $2', [tmpl.group_id, id]
        )
        for (const m of members) {
          await pool.query(
            'INSERT INTO template_completions VALUES ($1, $2) ON CONFLICT DO NOTHING', [m.id, slotDate]
          )
        }
        groupCompleted = members.map(m => m.id)
      }
      return res.json({ ok: true, groupCompleted })
    } else {
      await pool.query('DELETE FROM template_completions WHERE template_id = $1 AND slot_date = $2', [id, slotDate])
    }
  } else {
    await pool.query('UPDATE daily_additions SET completed = $1 WHERE id = $2', [completed, id])
  }
  res.json({ ok: true, groupCompleted: [] })
})

app.get('/api/daily/additions/range', auth, async (req, res) => {
  const { from, to } = req.query
  if (!from || !to) return res.status(400).json({ error: 'Missing from/to' })
  const { rows } = await pool.query(
    'SELECT * FROM daily_additions WHERE slot_date >= $1 AND slot_date <= $2 ORDER BY slot_date, created_at',
    [from, to]
  )
  res.json(rows)
})

// ── Events ──────────────────────────────────────────────────────────
// details is Markdown. A write without it keeps what is there (a cached older client never sends it); '' clears it.
const EVENT_DETAILS_MAX = 10_000
function badDetails(details) {
  if (details === undefined) return null
  if (typeof details !== 'string') return 'details must be a string'
  return details.length > EVENT_DETAILS_MAX ? `details is longer than ${EVENT_DETAILS_MAX} characters` : null
}

app.get('/api/events', auth, async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM events ORDER BY start_date, time')
  res.json(rows)
})

app.post('/api/events', auth, async (req, res) => {
  const { title, start_date, end_date, time, recurrence, details } = req.body ?? {}
  if (!title?.trim() || !start_date || !end_date) return res.status(400).json({ error: 'Missing fields' })
  if (end_date < start_date) return res.status(400).json({ error: 'end_date before start_date' })
  if (badDetails(details)) return res.status(400).json({ error: badDetails(details) })
  const id = randomUUID()
  const now = Date.now()
  await pool.query(
    'INSERT INTO events (id, title, start_date, end_date, time, recurrence, details, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [id, title.trim(), start_date, end_date, time || null, recurrence || null, details ?? '', now]
  )
  res.json({ id, title: title.trim(), start_date, end_date, time: time || null, recurrence: recurrence || null, details: details ?? '', created_at: now })
})

app.put('/api/events/:id', auth, async (req, res) => {
  const { title, start_date, end_date, time, recurrence, details } = req.body ?? {}
  if (!title?.trim() || !start_date || !end_date) return res.status(400).json({ error: 'Missing fields' })
  if (badDetails(details)) return res.status(400).json({ error: badDetails(details) })
  await pool.query(
    'UPDATE events SET title=$1, start_date=$2, end_date=$3, time=$4, recurrence=$5, details=COALESCE($6, details) WHERE id=$7',
    [title.trim(), start_date, end_date, time || null, recurrence || null, details ?? null, req.params.id]
  )
  const { rows: [row] } = await pool.query('SELECT * FROM events WHERE id = $1', [req.params.id])
  res.json(row)
})

app.delete('/api/events/:id', auth, async (req, res) => {
  await pool.query('DELETE FROM events WHERE id = $1', [req.params.id])
  await pool.query('DELETE FROM event_completions WHERE event_id = $1', [req.params.id])
  res.json({ ok: true })
})

app.post('/api/events/:id/toggle', auth, async (req, res) => {
  const { slot_date, completed } = req.body ?? {}
  if (!slot_date) return res.status(400).json({ error: 'Missing slot_date' })
  if (completed) {
    await pool.query('INSERT INTO event_completions VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.params.id, slot_date])
  } else {
    await pool.query('DELETE FROM event_completions WHERE event_id = $1 AND slot_date = $2', [req.params.id, slot_date])
  }
  res.json({ ok: true })
})

// ── Settings ─────────────────────────────────────────────────────────
app.get('/api/settings', auth, async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM settings')
  const s = Object.fromEntries(rows.map(r => [r.key, r.value]))
  res.json({
    rotateHour: parseInt(s.rotateHour ?? '6'),
    rotateMinute: parseInt(s.rotateMinute ?? '0'),
    keepBonus: s.keepBonus === 'true',
    workWeek: s.workWeek ?? 'mon-fri',
    taskNotifyEnabled: s.taskNotifyEnabled === 'true',
    taskNotifyHour: parseInt(s.taskNotifyHour ?? '9'),
    taskNotifyMinute: parseInt(s.taskNotifyMinute ?? '0'),
    taskNotifyTz: s.taskNotifyTz ?? 'UTC',
  })
})

app.put('/api/settings', auth, async (req, res) => {
  const { rotateHour, rotateMinute, keepBonus, workWeek, taskNotifyEnabled, taskNotifyHour, taskNotifyMinute, taskNotifyTz } = req.body ?? {}
  const upsert = 'INSERT INTO settings VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value'
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    if (rotateHour !== undefined) await client.query(upsert, ['rotateHour', String(rotateHour)])
    if (rotateMinute !== undefined) await client.query(upsert, ['rotateMinute', String(rotateMinute)])
    if (keepBonus !== undefined) await client.query(upsert, ['keepBonus', String(keepBonus)])
    if (workWeek !== undefined) await client.query(upsert, ['workWeek', String(workWeek)])
    if (taskNotifyEnabled !== undefined) await client.query(upsert, ['taskNotifyEnabled', String(taskNotifyEnabled)])
    if (taskNotifyHour !== undefined) await client.query(upsert, ['taskNotifyHour', String(taskNotifyHour)])
    if (taskNotifyMinute !== undefined) await client.query(upsert, ['taskNotifyMinute', String(taskNotifyMinute)])
    if (taskNotifyTz !== undefined) await client.query(upsert, ['taskNotifyTz', String(taskNotifyTz)])
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
  const { rows } = await pool.query('SELECT * FROM settings')
  const s = Object.fromEntries(rows.map(r => [r.key, r.value]))
  res.json({
    rotateHour: parseInt(s.rotateHour),
    rotateMinute: parseInt(s.rotateMinute),
    keepBonus: s.keepBonus === 'true',
    workWeek: s.workWeek ?? 'mon-fri',
    taskNotifyEnabled: s.taskNotifyEnabled === 'true',
    taskNotifyHour: parseInt(s.taskNotifyHour ?? '9'),
    taskNotifyMinute: parseInt(s.taskNotifyMinute ?? '0'),
    taskNotifyTz: s.taskNotifyTz ?? 'UTC',
  })
})

// ── Export / Import ──────────────────────────────────────────────────
app.get('/api/export', auth, async (_req, res) => {
  const { rows: tRows } = await pool.query('SELECT * FROM templates ORDER BY slot, position')
  const grouped = { mon: [], tue: [], wed: [], thu: [], fri: [], weekend: [] }
  for (const t of tRows) {
    if (Object.prototype.hasOwnProperty.call(grouped, t.slot)) grouped[t.slot].push(t)
  }
  const { rows: sRows } = await pool.query('SELECT * FROM settings')
  const s = Object.fromEntries(sRows.map(r => [r.key, r.value]))
  res.json({
    version: 1,
    exported_at: new Date().toISOString(),
    templates: grouped,
    settings: {
      rotateHour: parseInt(s.rotateHour ?? '6'),
      rotateMinute: parseInt(s.rotateMinute ?? '0'),
      keepBonus: s.keepBonus === 'true',
      workWeek: s.workWeek ?? 'mon-fri',
    },
  })
})

app.post('/api/import', auth, async (req, res) => {
  const { data, mode } = req.body ?? {}
  if (!data?.templates) return res.status(400).json({ error: 'Invalid data' })
  const VALID = ['mon', 'tue', 'wed', 'thu', 'fri', 'weekend']
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    if (mode === 'replace') {
      await client.query('DELETE FROM templates')
      await client.query('DELETE FROM template_completions')
      await client.query('DELETE FROM template_skips')
      await client.query('DELETE FROM day_skips')
    }
    for (const slot of VALID) {
      for (const t of data.templates[slot] ?? []) {
        if (mode === 'merge') {
          const { rows } = await client.query('SELECT id FROM templates WHERE slot = $1 AND text = $2', [slot, t.text])
          if (rows.length) continue
        }
        await client.query(
          'INSERT INTO templates VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
          [t.id || randomUUID(), slot, t.text, t.position ?? 0, t.created_at ?? Date.now()]
        )
      }
    }
    if (data.settings) {
      const upsert = 'INSERT INTO settings VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value'
      if (data.settings.rotateHour !== undefined) await client.query(upsert, ['rotateHour', String(data.settings.rotateHour)])
      if (data.settings.rotateMinute !== undefined) await client.query(upsert, ['rotateMinute', String(data.settings.rotateMinute)])
      if (data.settings.keepBonus !== undefined) await client.query(upsert, ['keepBonus', String(data.settings.keepBonus)])
    }
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
  res.json({ ok: true })
})

// ── Push notifications ───────────────────────────────────────────────
app.get('/api/push/vapid-key', (_req, res) => {
  if (!VAPID_PUBLIC_KEY) return res.status(503).json({ error: 'Push not configured' })
  res.json({ key: VAPID_PUBLIC_KEY })
})

app.post('/api/push/subscribe', auth, async (req, res) => {
  const { endpoint, keys } = req.body ?? {}
  if (!endpoint || !keys?.p256dh || !keys?.auth) return res.status(400).json({ error: 'Invalid subscription' })
  const id = randomUUID()
  const ua = (req.headers['user-agent'] || '').slice(0, 300) || null
  await pool.query(
    `INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, username, user_agent) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (endpoint) DO UPDATE SET p256dh=$3, auth=$4, username=$5, user_agent=$6`,
    [id, endpoint, keys.p256dh, keys.auth, req.user.username, ua]
  )
  res.json({ ok: true })
})

app.get('/api/push/subscriptions', auth, async (_req, res) => {
  const { rows } = await pool.query(
    'SELECT endpoint, username, user_agent, created_at FROM push_subscriptions ORDER BY created_at'
  )
  res.json({ subscriptions: rows })
})

app.delete('/api/push/unsubscribe', auth, async (req, res) => {
  const { endpoint } = req.body ?? {}
  if (!endpoint) return res.status(400).json({ error: 'endpoint required' })
  await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint])
  res.json({ ok: true })
})

// Returns how many devices accepted the push.
async function sendPushToAll(payload) {
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return 0
  const { rows } = await pool.query('SELECT * FROM push_subscriptions')
  let sent = 0
  await Promise.all(rows.map(async row => {
    try {
      await webpush.sendNotification(
        { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
        JSON.stringify(payload)
      )
      sent++
    } catch (err) {
      if (err.statusCode === 410 || err.statusCode === 404) {
        await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [row.endpoint])
      } else {
        console.error('Push send error:', err.message)
      }
    }
  }))
  return sent
}

app.post('/api/push/test', auth, async (req, res) => {
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return res.status(503).json({ error: 'Push not configured' })
  const sent = await sendPushToAll({ title: 'Test notification', body: `Sent from Task by ${req.user.username}`, tag: 'test', url: '/?tab=settings' })
  res.json({ sent })
})

async function checkAndPushNewMail() {
  try {
    const { rows: subRows } = await pool.query('SELECT COUNT(*) FROM push_subscriptions')
    if (parseInt(subRows[0].count) === 0) return

    const { rows: [setting] } = await pool.query(`SELECT value FROM settings WHERE key = 'last_mail_push_at'`)
    const since = setting?.value ?? new Date(Date.now() - 6 * 60 * 1000).toISOString()

    const url = `${MAIL_BRIDGE_URL}/internal/items/new?after=${encodeURIComponent(since)}`
    const res = await fetch(url, { headers: { 'X-Internal-Key': INTERNAL_API_KEY } })
    if (!res.ok) return
    const newItems = await res.json()
    if (!newItems.length) return

    // Send one notification per email (Gmail style: sender → title, subject + snippet → body)
    // Use a unique tag per item so notifications stack instead of replacing each other.
    // URL includes ?tab=mail&mail=<id> so tapping opens the specific email directly.
    for (const item of newItems) {
      const title = item.from_name || item.from_address || 'New email'
      const subject = (item.subject || '(no subject)').trim()
      const snippet = item.snippet ? item.snippet.trim().slice(0, 100) : ''
      const body = snippet ? `${subject}\n${snippet}` : subject
      await sendPushToAll({ title, body, tag: `mail-${item.id}`, url: `/?tab=mail&mail=${item.id}` })
    }
    await pool.query(`UPDATE settings SET value = $1 WHERE key = 'last_mail_push_at'`, [new Date().toISOString()])
  } catch (err) {
    console.error('Mail push check error:', err.message)
  }
}

// Background mail push poller (every 5 min, offset by 30s to let bridge sync first)
setTimeout(() => setInterval(checkAndPushNewMail, 5 * 60 * 1000), 30_000)

// ── Task digest push notification ─────────────────────────────────────
// Maps each workWeek variant's 0-6 (Sun-Sat) day index to a slot name.
const DAY_TO_SLOT = {
  'mon-fri': ['weekend', 'mon', 'tue', 'wed', 'thu', 'fri', 'weekend'],
  'tue-sat': ['weekend', 'weekend', 'tue', 'wed', 'thu', 'fri', 'mon'],
  'sun-thu': ['mon',     'tue',    'wed', 'thu', 'fri', 'weekend', 'weekend'],
}

// Returns { dateStr: 'YYYY-MM-DD', hour, minute, dow } for a given IANA timezone.
function nowInTz(tz) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: 'numeric', minute: 'numeric', weekday: 'short',
    hour12: false,
  }).formatToParts(new Date())
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]))
  // en-CA date format: YYYY-MM-DD
  const dateStr = `${p.year}-${p.month}-${p.day}`
  const hour = parseInt(p.hour) // 0-23; Intl may return '24' for midnight in some locales
  const minute = parseInt(p.minute)
  // weekday 'short' in en-CA: Sun Mon Tue Wed Thu Fri Sat
  const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  const dow = dowMap[p.weekday] ?? 0
  return { dateStr, hour: hour === 24 ? 0 : hour, minute, dow }
}

// Computes the active slot and its anchor date (the date stored in DB for that slot).
function activeSlotInfo(tz, rotateHour, rotateMinute, workWeek) {
  const { dateStr, hour, minute, dow } = nowInTz(tz)
  const nowMins = hour * 60 + minute
  const rotateMins = rotateHour * 60 + rotateMinute
  // If before reset, the "active day" is yesterday
  let activeDow = dow
  let activeDateStr = dateStr
  if (nowMins < rotateMins) {
    const d = new Date(`${dateStr}T12:00:00`) // noon to avoid DST edge
    d.setDate(d.getDate() - 1)
    const prev = nowInTz(tz)  // re-derive yesterday's dow via date arithmetic
    // Compute yesterday's date string directly
    const [y, m, day] = dateStr.split('-').map(Number)
    const yesterday = new Date(y, m - 1, day - 1)
    activeDateStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
    // dow for yesterday: (dow + 6) % 7
    activeDow = (dow + 6) % 7
  }
  const dayMap = DAY_TO_SLOT[workWeek] ?? DAY_TO_SLOT['mon-fri']
  const slot = dayMap[activeDow]
  // Anchor slotDate: walk back to find the earliest contiguous day with the same slot
  const [ay, am, ad] = activeDateStr.split('-').map(Number)
  let anchorDate = new Date(ay, am - 1, ad)
  for (let i = 1; i <= 6; i++) {
    const prev = new Date(ay, am - 1, ad - i)
    if (dayMap[prev.getDay()] !== slot) break
    anchorDate = prev
  }
  const slotDate = `${anchorDate.getFullYear()}-${String(anchorDate.getMonth() + 1).padStart(2, '0')}-${String(anchorDate.getDate()).padStart(2, '0')}`
  return { slot, slotDate }
}

async function checkAndPushTasks() {
  try {
    const { rows: subRows } = await pool.query('SELECT COUNT(*) FROM push_subscriptions')
    if (parseInt(subRows[0].count) === 0) return

    const { rows: sRows } = await pool.query('SELECT * FROM settings')
    const s = Object.fromEntries(sRows.map(r => [r.key, r.value]))

    if (s.taskNotifyEnabled !== 'true') return

    const notifyHour = parseInt(s.taskNotifyHour ?? '9')
    const notifyMinute = parseInt(s.taskNotifyMinute ?? '0')
    const tz = s.taskNotifyTz ?? 'UTC'
    const rotateHour = parseInt(s.rotateHour ?? '6')
    const rotateMinute = parseInt(s.rotateMinute ?? '0')
    const workWeek = s.workWeek ?? 'mon-fri'

    const { dateStr: todayStr, hour: curHour, minute: curMinute } = nowInTz(tz)

    // Fire only at the exact configured minute
    if (curHour !== notifyHour || curMinute !== notifyMinute) return
    // Fire only once per day
    if (s.last_task_notify_date === todayStr) return

    const { slot, slotDate } = activeSlotInfo(tz, rotateHour, rotateMinute, workWeek)

    // A day off has no routines to remind of (bonus items, events and todos still count)
    const { rows: offRows } = await pool.query('SELECT 1 FROM day_skips WHERE slot_date = $1', [slotDate])
    const isDayOff = offRows.length > 0

    // Incomplete routine templates for this slot
    const { rows: templates } = await pool.query(`
      SELECT t.id, t.text FROM templates t
      WHERE t.slot = $1
        AND NOT EXISTS (
          SELECT 1 FROM template_completions tc
          WHERE tc.template_id = t.id AND tc.slot_date = $2
        )
        AND NOT EXISTS (
          SELECT 1 FROM template_skips ts
          WHERE ts.template_id = t.id AND ts.slot_date = $2
        )
      ORDER BY t.position
    `, [slot, slotDate])

    // Incomplete bonus additions for this slot date
    const { rows: additions } = await pool.query(
      'SELECT id, text FROM daily_additions WHERE slot_date = $1 AND completed = false ORDER BY created_at',
      [slotDate]
    )

    // Calendar events on this slot date (repeating ones included) not yet completed
    const { rows: candidates } = await pool.query(`
      SELECT e.id, e.title AS text, e.start_date, e.end_date, e.recurrence FROM events e
      WHERE (COALESCE(e.recurrence, '') <> '' OR (e.start_date <= $1 AND e.end_date >= $1))
        AND NOT EXISTS (
          SELECT 1 FROM event_completions ec
          WHERE ec.event_id = e.id AND ec.slot_date = $2
        )
      ORDER BY e.time NULLS LAST
    `, [slotDate, slotDate])
    const events = candidates.filter(e => occursOn(e, slotDate))

    // Todos due today that are incomplete
    const { rows: todos } = await pool.query(
      'SELECT id, text FROM todos WHERE due_date = $1 AND completed = false ORDER BY created_at',
      [slotDate]
    )

    const all = [...(isDayOff ? [] : templates), ...additions, ...events, ...todos]
    if (all.length === 0) return

    // Format: "Walk · Workout · Read · +N more"
    const MAX_NAMES = 4
    const shown = all.slice(0, MAX_NAMES).map(t => t.text)
    const rest = all.length - shown.length
    const bodyLine = rest > 0
      ? shown.join(' · ') + ` · +${rest} more`
      : shown.join(' · ')

    // Human-friendly date label ("Aug 13")
    const [dy, dm, dd] = slotDate.split('-').map(Number)
    const dateLabel = new Date(dy, dm - 1, dd).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    const title = `Today's Tasks — ${dateLabel}`

    await sendPushToAll({ title, body: bodyLine, tag: 'tasks', url: '/?tab=routine' })
    await pool.query(
      `INSERT INTO settings VALUES ('last_task_notify_date', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [todayStr]
    )
  } catch (err) {
    console.error('Task push check error:', err.message)
  }
}

// Check every minute whether it's time to send the task digest
setInterval(checkAndPushTasks, 60_000)

// ── Finance reminder (own scheduler, not routed through events/recurrence) ──
// Two independent triggers sharing one settings toggle:
//   (a) scheduled monthly nudge on a configured day/hour/minute — "do it"
//   (b) a 35-day-since-last-ingest safety net — "you forgot", fires at most
//       once/month regardless of the schedule in (a)
// Push bodies never include amounts — lock-screen visible.
async function checkAndPushFinanceReminder() {
  try {
    const { rows: subRows } = await pool.query('SELECT COUNT(*) FROM push_subscriptions')
    if (parseInt(subRows[0].count) === 0) return

    const { rows: sRows } = await pool.query(
      `SELECT key, value FROM settings WHERE key IN
       ('financeNotifyEnabled','financeNotifyDay','financeNotifyHour','financeNotifyMinute',
        'last_finance_notify_date','last_finance_stale_alert_month')`
    )
    const s = Object.fromEntries(sRows.map(r => [r.key, r.value]))
    if (s.financeNotifyEnabled !== 'true') return

    const day = parseInt(s.financeNotifyDay ?? '1')
    const hour = parseInt(s.financeNotifyHour ?? '9')
    const minute = parseInt(s.financeNotifyMinute ?? '0')
    const { dateStr: todayStr, hour: curHour, minute: curMinute } = nowInTz('Asia/Seoul')
    const curDay = parseInt(todayStr.split('-')[2])
    const curMonth = todayStr.slice(0, 7)

    let lastTxnDate = null
    try {
      const r = await fetch(`${FINANCE_URL}/internal/status`, { headers: { 'x-internal-key': INTERNAL_API_KEY } })
      if (r.ok) {
        const body = await r.json()
        lastTxnDate = body?.dateRange?.[1] ?? null
      }
    } catch {
      // finance service being down shouldn't break task's own scheduler
    }

    if (curDay === day && curHour === hour && curMinute === minute && s.last_finance_notify_date !== todayStr) {
      await sendPushToAll({ title: '뱅크샐러드 내보내기 할 시간입니다', body: '이번 달 가계부 데이터를 내보내주세요', tag: 'finance', url: '/?tab=assets' })
      await pool.query(
        `INSERT INTO settings VALUES ('last_finance_notify_date', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [todayStr]
      )
    }

    if (lastTxnDate) {
      const daysSince = Math.floor((Date.now() - new Date(lastTxnDate).getTime()) / 86_400_000)
      if (daysSince >= 35 && s.last_finance_stale_alert_month !== curMonth) {
        await sendPushToAll({ title: '⚠️ 자산 동기화가 오래됐습니다', body: `${daysSince}일간 새 데이터가 없습니다`, tag: 'finance-stale', url: '/?tab=assets' })
        await pool.query(
          `INSERT INTO settings VALUES ('last_finance_stale_alert_month', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [curMonth]
        )
      }
    }
  } catch (err) {
    console.error('Finance push check error:', err.message)
  }
}
setInterval(checkAndPushFinanceReminder, 60_000)

// ── Mail proxy (forwards to mail-bridge) ────────────────────────────
async function mailProxy(req, res) {
  try {
    const url = `${MAIL_BRIDGE_URL}/internal${req.url.replace('/api/mail', '')}`
    const upstream = await fetch(url, {
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Key': INTERNAL_API_KEY,
      },
      body: ['POST', 'PUT', 'PATCH'].includes(req.method) ? JSON.stringify(req.body) : undefined,
    })
    const body = await upstream.json().catch(() => ({}))
    res.status(upstream.status).json(body)
  } catch {
    res.status(503).json({ error: 'mail-bridge unavailable' })
  }
}

app.get('/api/mail/accounts', auth, mailProxy)
app.post('/api/mail/accounts', auth, mailProxy)
app.delete('/api/mail/accounts/:id', auth, mailProxy)
app.get('/api/mail/items', auth, mailProxy)
app.get('/api/mail/items/:id', auth, mailProxy)
app.post('/api/mail/items/:id/read', auth, mailProxy)
app.post('/api/mail/items/:id/flag', auth, mailProxy)
// Conversations: thread ids are Message-IDs containing '/', which Envoy unescapes
// and redirects in paths, so they go in the query string / body, never the path.
app.get('/api/mail/threads', auth, mailProxy)
app.get('/api/mail/unread-counts', auth, mailProxy)
app.post('/api/mail/backfill-categories', auth, mailProxy)
app.get('/api/mail/threads/items', auth, mailProxy)
app.post('/api/mail/threads/read', auth, mailProxy)
app.post('/api/mail/threads/flag', auth, mailProxy)
app.post('/api/mail/threads/move', auth, mailProxy)
app.get('/api/mail/sender-rules', auth, mailProxy)
app.put('/api/mail/sender-rules', auth, mailProxy)
app.delete('/api/mail/sender-rules', auth, mailProxy)
// Sync runs in the background in mail-bridge: POST starts it (202), GET
// reports progress. New mail is pushed by the 5-minute push poller.
app.post('/api/mail/sync', auth, mailProxy)
app.get('/api/mail/sync', auth, mailProxy)

// ── Translation helpers ─────────────────────────────────────────────
const TRANSLATE_TARGET_NAME = { ko: 'Korean', en: 'English' }
// Tags whose text content is never user-visible copy (script/style bodies,
// <head> metadata) — skip these when walking text nodes.
const HTML_SKIP_TAGS = new Set(['script', 'style', 'head', 'title', 'noscript'])
// Any Unicode letter. Filters out nodes that are pure whitespace, numbers,
// punctuation, or symbols (prices, separators, dates) — nothing worth
// spending tokens translating, and mistranslating a price is worse than
// leaving it alone.
const HAS_LETTER_RE = /\p{L}/u

async function translatePlainText(text, target) {
  const targetName = TRANSLATE_TARGET_NAME[target]
  const aiRes = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: TRANSLATE_MODEL,
      max_tokens: 4096,
      temperature: 0,
      system: `Translate the given email body into ${targetName}. Output only the translated text — no preamble, no notes, no explanations. Preserve the original paragraph and line breaks. If the text is already in ${targetName}, return it unchanged.`,
      messages: [{ role: 'user', content: text }],
    }),
  })
  if (!aiRes.ok) {
    console.error('Anthropic translate error:', aiRes.status, await aiRes.text().catch(() => ''))
    return null
  }
  const aiJson = await aiRes.json()
  const translated = (aiJson.content ?? []).map(b => b.text ?? '').join('').trim()
  return translated || null
}

// Translates a batch of text fragments in one call via forced tool use, so
// the model must return a same-length, same-order JSON array instead of
// freeform text we'd have to split back apart (fragile if a translation
// happens to contain whatever delimiter we picked).
//
// De-duplicates before calling the model and maps translations back to every
// occurrence afterward. This isn't just a cost optimization (marketing email
// HTML routinely repeats the same string — a hidden preheader mirroring the
// visible heading, footer boilerplate): a same-length response is only
// guaranteed if we never ask the model to translate the same input twice,
// because it reliably collapses duplicate entries in its output even when
// explicitly told to preserve them 1:1.
async function translateFragments(fragments, target) {
  const targetName = TRANSLATE_TARGET_NAME[target]
  const uniqueFragments = [...new Set(fragments)]
  const aiRes = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: TRANSLATE_MODEL,
      max_tokens: 8192,
      // Deterministic output matters more than fluency variety here — every
      // degree of freedom the model takes (merging fragments, skipping ones
      // it considers untranslatable) is a fragment we can't place back.
      temperature: 0,
      system: `You translate email text fragments into ${targetName}. You receive a JSON array of unique text fragments extracted from an HTML email, each with its index. Call return_translations once per fragment, tagging each with the SAME index it came in with — you do not need to return them in order, and you may skip a fragment entirely if it has no translatable content (a code, a name, a URL). Each translation is a literal drop-in replacement for its fragment — don't merge fragments together or add commentary. If a fragment is already in ${targetName}, return it unchanged.`,
      tools: [{
        name: 'return_translations',
        description: 'Return the translated text fragments, each tagged with its original index',
        input_schema: {
          type: 'object',
          properties: {
            translations: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  index: { type: 'integer', description: 'Zero-based index of the input fragment this is a translation of' },
                  text: { type: 'string', description: 'The translation' },
                },
                required: ['index', 'text'],
              },
            },
          },
          required: ['translations'],
        },
      }],
      tool_choice: { type: 'tool', name: 'return_translations' },
      messages: [{ role: 'user', content: JSON.stringify(uniqueFragments.map((text, index) => ({ index, text }))) }],
    }),
  })
  if (!aiRes.ok) {
    console.error('Anthropic HTML-translate error:', aiRes.status, await aiRes.text().catch(() => ''))
    return null
  }
  const aiJson = await aiRes.json()
  const toolUse = (aiJson.content ?? []).find(b => b.type === 'tool_use')
  const items = toolUse?.input?.translations
  if (!Array.isArray(items)) {
    console.error('HTML translate: malformed tool response, falling back')
    return null
  }
  // Per-index lookup rather than a strict same-length array: a fragment the
  // model skipped or mis-indexed just stays untranslated instead of
  // discarding the whole batch over one bad entry.
  const translatedUnique = [...uniqueFragments]
  let hits = 0
  for (const item of items) {
    if (typeof item?.index === 'number' && item.index >= 0 && item.index < uniqueFragments.length && typeof item.text === 'string') {
      translatedUnique[item.index] = item.text
      hits++
    }
  }
  if (hits === 0) {
    console.error('HTML translate: model returned zero usable translations, falling back')
    return null
  }
  const byFragment = new Map(uniqueFragments.map((f, i) => [f, translatedUnique[i]]))
  return fragments.map(f => byFragment.get(f))
}

// Translates only the text nodes of an HTML email, leaving every tag and
// attribute untouched, so the client can render it in an iframe exactly
// like the original — same layout, images, links — with translated copy.
// Returns null (caller falls back to plain-text translation) on anything
// that doesn't look safely reversible: no translatable text, oversized
// content, or a malformed model response.
async function translateHtml(html, target) {
  try {
    const $ = loadHtml(html)
    const nodes = []
    $('*').contents().each((_, el) => {
      if (el.type !== 'text') return
      // htmlparser2 gives <script>/<style> element nodes their own node
      // .type ('script'/'style', not 'tag'), so check .name directly rather
      // than gating on .type === 'tag' — that would let their contents slip
      // through unfiltered.
      const parentTag = el.parent?.name ?? null
      if (parentTag && HTML_SKIP_TAGS.has(parentTag)) return
      if (!el.data || !HAS_LETTER_RE.test(el.data)) return
      nodes.push(el)
    })
    if (!nodes.length) return null

    const totalLen = nodes.reduce((sum, n) => sum + n.data.length, 0)
    if (totalLen > MAX_HTML_TRANSLATE_CHARS) return null

    const fragments = nodes.map(n => n.data)
    const translations = await translateFragments(fragments, target)
    if (!translations) return null

    nodes.forEach((node, i) => {
      // Keep the original fragment's surrounding whitespace so inline
      // spacing (word gaps across <span> boundaries etc.) doesn't collapse.
      const leading = node.data.match(/^\s*/)[0]
      const trailing = node.data.match(/\s*$/)[0]
      node.data = leading + translations[i].trim() + trailing
    })

    return { html: $.html(), plainFallback: translations.join('\n') }
  } catch (err) {
    console.error('HTML translate error:', err.message)
    return null
  }
}

// On-demand translation of text shown in the app (assistant answers, checkup findings): {texts, target} -> {texts}.
// Only when the user presses a button; same length and order as the request (translate.js).
app.post('/api/translate', auth, async (req, res) => {
  try {
    res.json({ texts: await translateTexts(req.user.username, req.body?.texts, req.body?.target) })
  } catch (err) {
    if (!(err instanceof TranslateError)) console.error('POST /api/translate:', err.stack || err)
    res.status(err instanceof TranslateError ? err.status : 500).json({ error: err instanceof TranslateError ? err.message : 'Translation failed' })
  }
})

// On-demand email translation (English/Japanese -> Korean, or vice versa).
// Never called from the sync path — only when the user clicks the button —
// so a busy inbox never burns API budget on its own.
app.post('/api/mail/items/:id/translate', auth, async (req, res) => {
  const { target } = req.body ?? {}
  if (target !== 'ko' && target !== 'en') {
    return res.status(400).json({ error: 'target must be "ko" or "en"' })
  }
  if (!ANTHROPIC_API_KEY) {
    return res.status(503).json({ error: 'Translation is not configured' })
  }
  try {
    const itemRes = await fetch(`${MAIL_BRIDGE_URL}/internal/items/${req.params.id}`, {
      headers: { 'X-Internal-Key': INTERNAL_API_KEY },
    })
    if (!itemRes.ok) return res.status(itemRes.status).json({ error: 'Mail item not found' })
    const item = await itemRes.json()

    if (item.translated_lang === target && (item.translated_html || item.translated_body)) {
      return res.json({
        translated: item.translated_body,
        html: item.translated_html ?? null,
        lang: target,
        cached: true,
      })
    }

    let translated = null
    let html = null

    if (item.html_body) {
      const htmlResult = await translateHtml(item.html_body, target)
      if (htmlResult) {
        html = htmlResult.html
        translated = htmlResult.plainFallback
      }
    }

    // No html_body, or the HTML path bailed out (too big, malformed, model
    // response didn't line up) — fall back to translating the plain body.
    if (!translated) {
      const source = (item.body || '').slice(0, MAX_TRANSLATE_CHARS)
      if (!source.trim()) return res.status(400).json({ error: 'Nothing to translate' })
      translated = await translatePlainText(source, target)
      if (!translated) return res.status(502).json({ error: 'Translation service error' })
    }

    // Cache for next time — best-effort, don't fail the request over it.
    fetch(`${MAIL_BRIDGE_URL}/internal/items/${req.params.id}/translate-cache`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Key': INTERNAL_API_KEY },
      body: JSON.stringify({ lang: target, text: translated, html }),
    }).catch(() => {})

    res.json({ translated, html, lang: target, cached: false })
  } catch (err) {
    console.error('Translate error:', err.message)
    res.status(500).json({ error: 'Translation failed' })
  }
})

// ── Todos ─────────────────────────────────────────────────────────────
app.get('/api/todos', auth, async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM todos ORDER BY completed ASC, created_at DESC')
  res.json(rows)
})

app.post('/api/todos', auth, async (req, res) => {
  const { text, due_date } = req.body ?? {}
  if (!text?.trim()) return res.status(400).json({ error: 'text required' })
  const id = randomUUID()
  const { rows } = await pool.query(
    'INSERT INTO todos (id, text, due_date) VALUES ($1, $2, $3) RETURNING *',
    [id, text.trim(), due_date ?? null]
  )
  res.json(rows[0])
})

app.patch('/api/todos/:id', auth, async (req, res) => {
  const { text, completed, due_date } = req.body ?? {}
  const sets = []
  const params = []
  if (text !== undefined) { params.push(text); sets.push(`text = $${params.length}`) }
  if (completed !== undefined) { params.push(completed); sets.push(`completed = $${params.length}`) }
  if ('due_date' in (req.body ?? {})) { params.push(due_date ?? null); sets.push(`due_date = $${params.length}`) }
  if (sets.length === 0) return res.status(400).json({ error: 'nothing to update' })
  params.push(req.params.id)
  const { rows } = await pool.query(
    `UPDATE todos SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`,
    params
  )
  if (!rows.length) return res.status(404).json({ error: 'Not found' })
  res.json(rows[0])
})

app.delete('/api/todos/:id', auth, async (req, res) => {
  await pool.query('DELETE FROM todos WHERE id = $1', [req.params.id])
  res.json({})
})

// ── Goals ─────────────────────────────────────────────────────────────
// Loads a period's categories + items nested, in display order.
async function loadPeriodCategories(periodId) {
  const { rows: categories } = await pool.query(
    'SELECT * FROM goal_categories WHERE period_id = $1 ORDER BY position ASC, created_at ASC',
    [periodId]
  )
  const catIds = categories.map(c => c.id)
  const items = catIds.length
    ? (await pool.query(
        'SELECT * FROM goal_items WHERE category_id = ANY($1) ORDER BY position ASC, created_at ASC',
        [catIds]
      )).rows
    : []
  const itemsByCategory = {}
  for (const item of items) {
    if (!itemsByCategory[item.category_id]) itemsByCategory[item.category_id] = []
    itemsByCategory[item.category_id].push(item)
  }
  return categories.map(c => ({ ...c, items: itemsByCategory[c.id] ?? [] }))
}

app.get('/api/goals', auth, async (_req, res) => {
  const { rows: periods } = await pool.query(
    "SELECT * FROM goal_periods ORDER BY kind ASC, year DESC NULLS LAST, half DESC NULLS LAST"
  )
  const { rows: categories } = await pool.query('SELECT * FROM goal_categories ORDER BY position ASC, created_at ASC')
  const { rows: items } = await pool.query('SELECT * FROM goal_items ORDER BY position ASC, created_at ASC')
  const itemsByCategory = {}
  for (const item of items) {
    if (!itemsByCategory[item.category_id]) itemsByCategory[item.category_id] = []
    itemsByCategory[item.category_id].push(item)
  }
  const categoriesByPeriod = {}
  for (const cat of categories) {
    if (!categoriesByPeriod[cat.period_id]) categoriesByPeriod[cat.period_id] = []
    categoriesByPeriod[cat.period_id].push({ ...cat, items: itemsByCategory[cat.id] ?? [] })
  }
  res.json(periods.map(p => ({ ...p, categories: categoriesByPeriod[p.id] ?? [] })))
})

app.post('/api/goals/periods', auth, async (req, res) => {
  const { year, half, kind } = req.body ?? {}
  if (!year) return res.status(400).json({ error: 'year required' })

  // kind 'retro' -> the yearly retrospective with its four sections (created on first use).
  if (kind === 'retro') return sendRetro(res, () => getOrCreateRetro(pool, year))

  // half omitted/null -> the annual (kind='year') period for that year.
  if (half == null) {
    const { rows: existing } = await pool.query(
      "SELECT * FROM goal_periods WHERE kind = 'year' AND year = $1 LIMIT 1",
      [year]
    )
    if (existing[0]) {
      const categories = await loadPeriodCategories(existing[0].id)
      return res.json({ ...existing[0], categories })
    }
    const { rows } = await pool.query(
      "INSERT INTO goal_periods (id, kind, year) VALUES ($1,'year',$2) RETURNING *",
      [randomUUID(), year]
    )
    return res.json({ ...rows[0], categories: [] })
  }

  if (![1, 2].includes(half)) return res.status(400).json({ error: 'half must be 1 or 2' })
  const id = randomUUID()
  const { rows } = await pool.query(
    "INSERT INTO goal_periods (id, kind, year, half) VALUES ($1,'half',$2,$3) ON CONFLICT (year, half) DO UPDATE SET year=$2 RETURNING *",
    [id, year, half]
  )
  res.json({ ...rows[0], categories: [] })
})

function sendRetro(res, run) {
  return run().then(period => res.json(period)).catch(e => {
    if (e.status === 400) return res.status(400).json({ error: e.message })
    console.error('retro error', e)
    res.status(500).json({ error: 'Internal error' })
  })
}

// Get-or-create the single always-present "general" (bucket-list) period,
// shown alongside the half-year goals rather than swapped in via a tab.
// TODO: once general goals can be "promoted" into a half-year period, add a
// PUT /api/goals/items/:id/promote (or extend the existing PUT handler with
// a target category_id) that moves the item's category_id — no schema
// change needed since items are already only linked via category_id.
app.post('/api/goals/periods/general', auth, async (_req, res) => {
  const { rows: existing } = await pool.query("SELECT * FROM goal_periods WHERE kind = 'general' LIMIT 1")
  let period = existing[0]
  if (!period) {
    const id = randomUUID()
    const { rows } = await pool.query("INSERT INTO goal_periods (id, kind) VALUES ($1, 'general') RETURNING *", [id])
    period = rows[0]
  }
  const categories = await loadPeriodCategories(period.id)
  res.json({ ...period, categories })
})

app.delete('/api/goals/periods/:id', auth, async (req, res) => {
  await pool.query('DELETE FROM goal_periods WHERE id = $1', [req.params.id])
  res.json({})
})

app.post('/api/goals/categories', auth, async (req, res) => {
  const { period_id, name } = req.body ?? {}
  if (!period_id || !name?.trim()) return res.status(400).json({ error: 'period_id and name required' })
  const { rows: [pos] } = await pool.query('SELECT COALESCE(MAX(position),0)+1 AS p FROM goal_categories WHERE period_id=$1', [period_id])
  const id = randomUUID()
  const { rows } = await pool.query(
    'INSERT INTO goal_categories (id, period_id, name, position) VALUES ($1,$2,$3,$4) RETURNING *',
    [id, period_id, name.trim(), pos.p]
  )
  res.json({ ...rows[0], items: [] })
})

app.put('/api/goals/categories/:id', auth, async (req, res) => {
  const { name } = req.body ?? {}
  if (!name?.trim()) return res.status(400).json({ error: 'name required' })
  const { rows } = await pool.query('UPDATE goal_categories SET name=$1 WHERE id=$2 RETURNING *', [name.trim(), req.params.id])
  if (!rows.length) return res.status(404).json({ error: 'Not found' })
  res.json(rows[0])
})

app.delete('/api/goals/categories/:id', auth, async (req, res) => {
  await pool.query('DELETE FROM goal_categories WHERE id = $1', [req.params.id])
  res.json({})
})

app.post('/api/goals/items', auth, async (req, res) => {
  const { category_id, text } = req.body ?? {}
  if (!category_id || !text?.trim()) return res.status(400).json({ error: 'category_id and text required' })
  const { rows: [pos] } = await pool.query('SELECT COALESCE(MAX(position),0)+1 AS p FROM goal_items WHERE category_id=$1', [category_id])
  const id = randomUUID()
  const { rows } = await pool.query(
    'INSERT INTO goal_items (id, category_id, text, position) VALUES ($1,$2,$3,$4) RETURNING *',
    [id, category_id, text.trim(), pos.p]
  )
  res.json(rows[0])
})

// One category's items in their new order. Declared before '/items/:id', which would take "reorder" as an id.
app.put('/api/goals/items/reorder', auth, async (req, res) => {
  const { category_id, ids } = req.body ?? {}
  if (!category_id || !Array.isArray(ids)) return res.status(400).json({ error: 'category_id and ids required' })
  await pool.query(
    'UPDATE goal_items i SET position = o.n FROM unnest($1::text[]) WITH ORDINALITY AS o(id, n) WHERE i.id = o.id AND i.category_id = $2',
    [ids, category_id]
  )
  res.json({ ok: true })
})

app.put('/api/goals/items/:id', auth, async (req, res) => {
  const { text, completed, crossed_out, note } = req.body ?? {}
  const sets = []
  const params = []
  if (text !== undefined) { params.push(text.trim()); sets.push(`text = $${params.length}`) }
  if (completed !== undefined) { params.push(completed); sets.push(`completed = $${params.length}`) }
  if (crossed_out !== undefined) { params.push(crossed_out); sets.push(`crossed_out = $${params.length}`) }
  if ('note' in (req.body ?? {})) { params.push(note ?? null); sets.push(`note = $${params.length}`) }
  if (sets.length === 0) return res.status(400).json({ error: 'nothing to update' })
  params.push(req.params.id)
  const { rows } = await pool.query(`UPDATE goal_items SET ${sets.join(', ')} WHERE id=$${params.length} RETURNING *`, params)
  if (!rows.length) return res.status(404).json({ error: 'Not found' })
  res.json(rows[0])
})

app.delete('/api/goals/items/:id', auth, async (req, res) => {
  await pool.query('DELETE FROM goal_items WHERE id = $1', [req.params.id])
  res.json({})
})

// News flags — persisted in task DB
app.get('/api/news/flagged', auth, async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM news_saved WHERE flagged = true ORDER BY saved_at DESC')
  res.json(rows)
})

app.post('/api/news/flag', auth, async (req, res) => {
  const { link, title, author, published, preview, source } = req.body
  if (!link || !title) return res.status(400).json({ error: 'link and title required' })
  // The preview is stored and drawn as HTML later: whatever the client sent goes through the allowlist again.
  const safePreview = typeof preview === 'string' ? sanitizeHtml(preview) : null
  await pool.query(
    `INSERT INTO news_saved (link, title, author, published, preview, source, flagged)
     VALUES ($1,$2,$3,$4,$5,$6,true)
     ON CONFLICT (link) DO UPDATE SET flagged = true, title=$2, author=$3, published=$4, preview=$5, source=$6`,
    [link, title, author ?? null, published ?? null, safePreview, typeof source === 'string' ? source.slice(0, 60) : null]
  )
  res.json({ flagged: true })
})

app.post('/api/news/unflag', auth, async (req, res) => {
  const { link } = req.body
  if (!link) return res.status(400).json({ error: 'link required' })
  await pool.query('UPDATE news_saved SET flagged = false WHERE link = $1', [link])
  res.json({ flagged: false })
})

// News — several RSS/Atom sources (server/news.js), cached per feed, merged newest first.
// Query: source=<id>, category=<id>, perSource=<n> (cap per publisher, for short lists), limit=<n>.
const intParam = (v, max) => { const n = Number.parseInt(String(v ?? ''), 10); return Number.isInteger(n) && n > 0 ? Math.min(n, max) : undefined }

app.get('/api/news', async (req, res) => {
  const source = typeof req.query.source === 'string' ? req.query.source : undefined
  const category = typeof req.query.category === 'string' ? req.query.category : undefined
  // Fetch flagged state from DB regardless of cache
  const { rows: flaggedRows } = await pool.query('SELECT link FROM news_saved WHERE flagged = true').catch(() => ({ rows: [] }))
  const flaggedSet = new Set(flaggedRows.map(r => r.link))
  try {
    const { items, loaded } = await getNews({ source, category, perSource: intParam(req.query.perSource, 100), limit: intParam(req.query.limit, 500) })
    if (!loaded) return res.status(502).json({ error: 'feed unavailable' })
    res.json(items.map(item => ({ ...item, flagged: flaggedSet.has(item.link) })))
  } catch (e) {
    console.error('news:', e.message)
    res.status(502).json({ error: 'feed unavailable' })
  }
})

// The summary of the last day's news (made in the background, server/news-digest.js); null until the first one exists.
app.get('/api/news/digest', auth, async (req, res) => {
  try {
    res.json(await latestDigest(pool))
  } catch (e) {
    console.error('news digest read:', e.message)
    res.status(500).json({ error: 'digest unavailable' })
  }
})

app.get('/api/news/sources', (req, res) => {
  res.json({ categories: NEWS_CATEGORIES, sources: newsSources() })
})

// ── Assistant (operator "personal" profile) ─────────────────────────────
// Same trust boundary as Assets and Health: the assistant reads both, so every
// route needs the passkey step-up token (and a STEP_UP_USERS account). The
// operator trusts this service via PERSONAL_TOKEN and is told who is asking
// in X-User; it keeps the conversations under "personal:<user>".
async function operatorFetch(req, path, init = {}, signal) {
  return fetch(`${OPERATOR_URL}/personal${path}`, {
    ...init,
    signal,
    headers: { Authorization: `Bearer ${PERSONAL_TOKEN}`, 'X-User': req.user.username, 'X-Profile': assistantProfile(req), 'Content-Type': 'application/json', ...(req.browserSession ? { 'X-Browser-Session': req.browserSession } : {}), ...init.headers },
  })
}

// The browser routes name a tab with ?session= (browser-session.js).
function withBrowserSession(req, res, next) {
  const { session, error } = browserSession(req.query)
  if (error) return res.status(400).json({ error })
  req.browserSession = session
  next()
}
const inTab = (req) => (req.browserSession ? `:${req.browserSession}` : '') // for the audit line

// One Assistant tab, two agents per conversation: "assistant" (does things, reads mail, browses) and "personal"
// (finance, health, notes). A new chat may name one in the body ("assistant" | "personal"); otherwise ("auto") the
// operator routes by the question. Conversations opened by id are found by the operator, whichever agent holds them.
const assistantProfile = req => (['assistant', 'personal'].includes(req.body?.profile) ? req.body.profile : 'auto')

async function assistantJson(req, res, path, init = {}) {
  if (!PERSONAL_TOKEN) return res.status(503).json({ error: 'Assistant not configured' })
  try {
    const r = await operatorFetch(req, path, init)
    res.status(r.status)
    if (r.status === 204) return res.end()
    res.json(await r.json().catch(() => ({})))
  } catch {
    res.status(503).json({ error: 'assistant unavailable' })
  }
}

// POST {conversation_id?, question} → text/event-stream, passed through.
// If the browser leaves, only the stream is dropped: the operator keeps the turn
// running and saved, so the conversation shows the answer when you come back.
app.post('/api/assistant/chat', stepUpAuth, async (req, res) => {
  if (!PERSONAL_TOKEN) return res.status(503).json({ error: 'Assistant not configured' })
  const abort = new AbortController()
  res.on('close', () => abort.abort())
  try {
    const body = { conversation_id: req.body?.conversation_id, question: req.body?.question }
    const r = await operatorFetch(req, '/chat', { method: 'POST', body: JSON.stringify(body) }, abort.signal)
    if (!r.ok || !String(r.headers.get('content-type')).includes('text/event-stream')) {
      return res.status(r.status).json(await r.json().catch(() => ({ error: 'assistant error' })))
    }
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-store', 'X-Accel-Buffering': 'no' })
    res.flushHeaders()
    r.body.on('error', () => res.end())
    r.body.pipe(res)
  } catch {
    if (!res.headersSent) res.status(503).json({ error: 'assistant unavailable' })
    else res.end()
  }
})
app.post('/api/assistant/chat/stop', stepUpAuth, (req, res) =>
  assistantJson(req, res, '/chat/stop', { method: 'POST', body: JSON.stringify({ turn_id: req.body?.turn_id }) }))
// Voice: the owner's utterances go to the mic service (speech to text and the dictation keywords) and its actions come
// back. Same passkey boundary as the chat; nothing about what was said is logged or audited (server/voice.js).
const voiceRoute = async (kind, req, res) => {
  try {
    const { status, json } = await forwardVoice(kind, { user: req.user.username, body: req.body, headers: req.headers, url: MIC_URL, token: MIC_TOKEN })
    const event = auditName(kind, req.user.username)
    if (event) await audit(event, req)
    res.status(status).json(json)
  } catch (e) {
    if (e instanceof VoiceError) return res.status(e.status).json({ error: e.message })
    res.status(503).json({ error: UNAVAILABLE })
  }
}
app.post('/api/assistant/mic/utterance', stepUpAuth, express.raw({ type: () => true, limit: MAX_AUDIO_BYTES }), (req, res) => voiceRoute('utterance', req, res))
app.post('/api/assistant/mic/:kind(session|tick|control)', stepUpAuth, (req, res) => voiceRoute(req.params.kind, req, res))
app.get('/api/assistant/conversations', stepUpAuth, (req, res) => assistantJson(req, res, '/conversations'))
app.get('/api/assistant/conversations/:id', stepUpAuth, (req, res) =>
  assistantJson(req, res, `/conversations/${encodeURIComponent(req.params.id)}`))
app.patch('/api/assistant/conversations/:id', stepUpAuth, (req, res) =>
  assistantJson(req, res, `/conversations/${encodeURIComponent(req.params.id)}`, { method: 'PATCH', body: JSON.stringify({ title: req.body?.title, folder: req.body?.folder, profile: req.body?.profile }) }))
app.delete('/api/assistant/conversations/:id', stepUpAuth, (req, res) =>
  assistantJson(req, res, `/conversations/${encodeURIComponent(req.params.id)}`, { method: 'DELETE' }))

// Approvals and the live browser of the assistant profile (docs/apps/browser-agent.md). Same passkey boundary as chats.
app.get('/api/assistant/approval', stepUpAuth, withBrowserSession, (req, res) => assistantJson(req, res, '/approval'))
app.post('/api/assistant/approval', stepUpAuth, async (req, res) => {
  const decision = req.body?.decision === 'approve' ? 'approve' : 'deny'
  await audit(`assistant_approval_${decision}`, req)
  return assistantJson(req, res, '/approval', { method: 'POST', body: JSON.stringify({ id: req.body?.id, decision }) })
})
// The open tabs (one per chat, reservation run and coding agent), and closing one.
app.get('/api/assistant/browser/sessions', stepUpAuth, (req, res) => assistantJson(req, res, '/browser/sessions'))
app.post('/api/assistant/browser/close', stepUpAuth, withBrowserSession, async (req, res) => {
  await audit(`assistant_browser_close${inTab(req)}`, req)
  return assistantJson(req, res, '/browser/close', { method: 'POST', body: '{}' })
})
app.get('/api/assistant/browser/state', stepUpAuth, withBrowserSession, (req, res) => assistantJson(req, res, '/browser/state'))
app.get('/api/assistant/browser/screenshot', stepUpAuth, withBrowserSession, async (req, res) => {
  if (!PERSONAL_TOKEN) return res.status(503).json({ error: 'Assistant not configured' })
  try {
    const r = await operatorFetch(req, '/browser/screenshot')
    if (!r.ok) return res.status(r.status).json(await r.json().catch(() => ({ error: 'browser error' })))
    res.set({ 'Content-Type': r.headers.get('content-type') || 'image/jpeg', 'Cache-Control': 'no-store' })
    res.send(Buffer.from(await r.arrayBuffer()))
  } catch {
    res.status(503).json({ error: 'browser unavailable' })
  }
})
let lastBrowserTextAudit = 0
// The live view of the assistant's browser: a server-sent stream passed through from the operator (which passes it through
// from the worker). The token is checked when it opens; the stream ends after 10 minutes and the panel reconnects with a fresh one.
app.get('/api/assistant/browser/stream', stepUpAuth, withBrowserSession, async (req, res) => {
  if (!PERSONAL_TOKEN) return res.status(503).json({ error: 'Assistant not configured' })
  const abort = new AbortController()
  res.on('close', () => abort.abort())
  const cap = setTimeout(() => abort.abort(), 10 * 60_000)
  try {
    const r = await operatorFetch(req, '/browser/stream', {}, abort.signal)
    if (!r.ok || !String(r.headers.get('content-type')).includes('text/event-stream')) {
      clearTimeout(cap)
      return res.status(r.status).json(await r.json().catch(() => ({ error: 'browser unavailable' })))
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    r.body.on('end', () => { clearTimeout(cap); res.end() })
    r.body.on('error', () => { clearTimeout(cap); res.end() })
    r.body.pipe(res)
  } catch {
    clearTimeout(cap)
    if (!res.headersSent) res.status(503).json({ error: 'browser unavailable' })
    else res.end()
  }
})
app.post('/api/assistant/browser/input', stepUpAuth, withBrowserSession, async (req, res) => {
  const b = req.body ?? {}
  // One audit line per meaningful action. Mouse moves, button presses, wheel and single keys come many times a second
  // while the owner uses the page like a browser: only navigation, a click (button release), a paste and typed text are kept,
  // and typed text at most once per 30 s so a sign-in does not write a line per character.
  const kind = String(b.type || '').slice(0, 12)
  if (['open', 'back', 'forward', 'reload', 'paste', 'click'].includes(kind) || (kind === 'mouse' && b.action === 'up')) await audit(`assistant_browser_input_${kind}${inTab(req)}`, req)
  else if (kind === 'text' && Date.now() - lastBrowserTextAudit > 30_000) { lastBrowserTextAudit = Date.now(); await audit(`assistant_browser_input_text${inTab(req)}`, req) }
  return assistantJson(req, res, '/browser/input', { method: 'POST', body: JSON.stringify({ type: b.type, action: b.action, button: b.button, clicks: b.clicks, fx: b.fx, fy: b.fy, text: b.text, key: b.key, dx: b.dx, dy: b.dy, url: b.url }) })
})

// What the assistant profile may change in the Task app: called by the operator (bearer PERSONAL_TOKEN, in-cluster,
// not routed by Envoy). Additions and edits only, never a delete; each call leaves an audit line with the new id.
// The owner's Undo button uses the normal DELETE routes.
function operatorAuth(req, res, next) {
  const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, ''))
  const want = Buffer.from(PERSONAL_TOKEN)
  if (!PERSONAL_TOKEN || got.length !== want.length || !timingSafeEqual(got, want)) return res.status(401).json({ error: 'Unauthorized' })
  next()
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

app.post('/internal/assistant/events', operatorAuth, async (req, res) => {
  const { title, start_date, end_date, time, details } = req.body ?? {}
  if (!title?.trim() || !DATE_RE.test(start_date ?? '') || !DATE_RE.test(end_date ?? '')) return res.status(400).json({ error: 'title, start_date and end_date (YYYY-MM-DD) are required' })
  if (end_date < start_date) return res.status(400).json({ error: 'end_date before start_date' })
  if (time && !TIME_RE.test(time)) return res.status(400).json({ error: 'time must be HH:MM' })
  if (badDetails(details)) return res.status(400).json({ error: badDetails(details) })
  const id = randomUUID()
  const now = Date.now()
  await pool.query('INSERT INTO events (id, title, start_date, end_date, time, recurrence, details, created_at) VALUES ($1,$2,$3,$4,$5,NULL,$6,$7)', [id, title.trim().slice(0, 200), start_date, end_date, time || null, details ?? '', now])
  await audit(`assistant_event_add:${id}`, req)
  res.json({ id, title: title.trim().slice(0, 200), start_date, end_date, time: time || null })
})

app.put('/internal/assistant/events/:id', operatorAuth, async (req, res) => {
  const { title, start_date, end_date, time, details } = req.body ?? {}
  if (!title?.trim() || !DATE_RE.test(start_date ?? '') || !DATE_RE.test(end_date ?? '')) return res.status(400).json({ error: 'title, start_date and end_date (YYYY-MM-DD) are required' })
  if (end_date < start_date) return res.status(400).json({ error: 'end_date before start_date' })
  if (time && !TIME_RE.test(time)) return res.status(400).json({ error: 'time must be HH:MM' })
  if (badDetails(details)) return res.status(400).json({ error: badDetails(details) })
  // recurrence is left as it is: the assistant does not edit repeating rules.
  const { rows } = await pool.query('UPDATE events SET title=$1, start_date=$2, end_date=$3, time=$4, details=COALESCE($5, details) WHERE id=$6 RETURNING id, title, start_date, end_date, time, recurrence', [title.trim().slice(0, 200), start_date, end_date, time || null, details ?? null, req.params.id])
  if (!rows.length) return res.status(404).json({ error: 'event not found' })
  await audit(`assistant_event_update:${req.params.id}`, req)
  res.json(rows[0])
})

app.post('/internal/assistant/todos', operatorAuth, async (req, res) => {
  const { text, due_date } = req.body ?? {}
  if (!text?.trim()) return res.status(400).json({ error: 'text required' })
  if (due_date && !DATE_RE.test(due_date)) return res.status(400).json({ error: 'due_date must be YYYY-MM-DD' })
  const id = randomUUID()
  const { rows } = await pool.query('INSERT INTO todos (id, text, due_date) VALUES ($1, $2, $3) RETURNING *', [id, text.trim().slice(0, 300), due_date ?? null])
  await audit(`assistant_todo_add:${id}`, req)
  res.json(rows[0])
})

app.patch('/internal/assistant/todos/:id', operatorAuth, async (req, res) => {
  if (typeof req.body?.completed !== 'boolean') return res.status(400).json({ error: 'completed (boolean) required' })
  const { rows } = await pool.query('UPDATE todos SET completed = $1 WHERE id = $2 RETURNING *', [req.body.completed, req.params.id])
  if (!rows.length) return res.status(404).json({ error: 'todo not found' })
  await audit(`assistant_todo_update:${req.params.id}`, req)
  res.json(rows[0])
})

app.post('/internal/assistant/additions', operatorAuth, async (req, res) => {
  const { slotDate, text } = req.body ?? {}
  if (!DATE_RE.test(slotDate ?? '') || !text?.trim()) return res.status(400).json({ error: 'slotDate (YYYY-MM-DD) and text required' })
  const id = randomUUID()
  const now = Date.now()
  await pool.query('INSERT INTO daily_additions VALUES ($1, $2, $3, false, $4)', [id, slotDate, text.trim().slice(0, 300), now])
  await audit(`assistant_task_add:${id}`, req)
  res.json({ id, slot_date: slotDate, text: text.trim().slice(0, 300), completed: false })
})

// ── Sites of the assistant's browser ────────────────────────────────────────────────────────────
// The owner manages the list in the Browser panel (passkey step-up). Every change is pushed as the full allowed-domain list
// to the browser worker (task-api -> operator -> worker); the operator also pulls it at start and every few minutes.
// The assistant can only propose a site (a card the owner applies) and report whether a site is signed in.
const SITE_COLUMNS = ['label', 'url', 'domains', 'login_domains', 'note', 'quick_link', 'enabled', 'login_status', 'login_note']
const siteView = r => ({ id: r.id, label: r.label, url: r.url, domains: r.domains, login_domains: r.login_domains, quick_link: r.quick_link, enabled: r.enabled, note: r.note, login_status: r.login_status, login_checked_at: r.login_checked_at, login_note: r.login_note, created_by: r.created_by })
const listSites = async () => (await pool.query('SELECT * FROM browser_sites ORDER BY created_at, label')).rows

// True when the worker took the list. False means the list is saved but the browser keeps the old one until the next pull.
// Pushes run one after another and each reads the table when it runs, so two quick changes cannot arrive out of order.
let pushChain = Promise.resolve(false)
function pushBrowserConfig() {
  pushChain = pushChain.then(sendBrowserConfig, sendBrowserConfig)
  return pushChain
}
async function sendBrowserConfig() {
  if (!PERSONAL_TOKEN) return false
  try {
    const r = await fetch(`${OPERATOR_URL}/personal/browser/config`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${PERSONAL_TOKEN}`, 'X-User': 'task-api', 'Content-Type': 'application/json' },
      body: JSON.stringify({ domains: allowedDomains(await listSites()) }),
      signal: AbortSignal.timeout(8000),
    })
    return r.ok
  } catch (err) {
    console.error(`browser config push failed: ${err.message}`)
    return false
  }
}

const badSite = (res, err) => res.status(400).json({ error: err instanceof Error ? err.message : String(err) })

app.get('/api/assistant/browser/sites', stepUpAuth, async (_req, res) => res.json({ sites: (await listSites()).map(siteView) }))

app.post('/api/assistant/browser/sites', stepUpAuth, async (req, res) => {
  let s
  try { s = siteFromInput(req.body) } catch (err) { return badSite(res, err) }
  const rows = await listSites()
  if (rows.length >= 100) return res.status(400).json({ error: 'at most 100 sites' })
  const dup = duplicateOf(rows, s)
  if (dup) return res.status(409).json({ error: `already in the list as "${dup.label}"` })
  if (tooManyDomains(rows, s)) return res.status(400).json({ error: 'too many allowed domains in all (at most 200)' })
  const id = randomUUID()
  await pool.query('INSERT INTO browser_sites (id, label, url, domains, login_domains, note, quick_link, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, s.label, s.url, s.domains, s.login_domains, s.note, s.quick_link, req.body?.created_by === 'assistant' ? 'assistant' : 'owner'])
  await audit(`assistant_site_add:${id}`, req)
  const row = (await pool.query('SELECT * FROM browser_sites WHERE id = $1', [id])).rows[0]
  res.status(201).json({ site: siteView(row), synced: await pushBrowserConfig() })
})

app.patch('/api/assistant/browser/sites/:id', stepUpAuth, async (req, res) => {
  const cur = (await pool.query('SELECT * FROM browser_sites WHERE id = $1', [req.params.id])).rows[0]
  if (!cur) return res.status(404).json({ error: 'not found' })
  let ch
  try { ch = siteChanges(req.body, cur) } catch (err) { return badSite(res, err) }
  if ((ch.domains || ch.login_domains || ch.enabled === true) && tooManyDomains(await listSites(), { ...cur, ...ch })) return res.status(400).json({ error: 'too many allowed domains in all (at most 200)' })
  // The owner's own sign-in answer (the Integrations tab) leaves a note: the assistant still checks the page before it relies on it.
  if (ch.login_status) ch.login_note = ch.login_status === 'signed_in' ? 'confirmed by you' : ch.login_status === 'needs_login' ? 'marked signed out by you' : ''
  const keys = Object.keys(ch).filter(k => SITE_COLUMNS.includes(k))
  if (!keys.length) return res.status(400).json({ error: 'nothing to change' })
  const sets = keys.map((k, i) => `${k} = $${i + 2}`)
  if (ch.login_status) sets.push('login_checked_at = NOW()')
  await pool.query(`UPDATE browser_sites SET ${sets.join(', ')} WHERE id = $1`, [req.params.id, ...keys.map(k => ch[k])])
  await audit(`assistant_site_edit:${req.params.id}`, req)
  const row = (await pool.query('SELECT * FROM browser_sites WHERE id = $1', [req.params.id])).rows[0]
  res.json({ site: siteView(row), synced: await pushBrowserConfig() })
})

// "Set up sign-in": the operator watches the page and marks the site signed in once it shows the owner's account (body { stop: true } ends it).
app.post('/api/assistant/browser/sites/:id/signin-watch', stepUpAuth, withBrowserSession, async (req, res) => {
  const stop = !!req.body?.stop
  if (!/^[0-9a-f-]{36}$/.test(req.params.id)) return res.status(400).json({ error: 'bad site id' })
  if (!stop && !(await pool.query('SELECT 1 FROM browser_sites WHERE id = $1 AND enabled', [req.params.id])).rowCount) return res.status(404).json({ error: 'no such site' })
  await audit(`assistant_site_signin_${stop ? 'stop' : 'watch'}:${req.params.id}`, req)
  return assistantJson(req, res, '/browser/signin-watch', { method: 'POST', body: JSON.stringify(stop ? { stop: true } : { site_id: req.params.id }) })
})

// "Check sign-in": the operator opens the site's account page and records a clear answer (signed in, signed out, or nothing).
app.post('/api/assistant/browser/sites/:id/signin-check', stepUpAuth, async (req, res) => {
  if (!/^[0-9a-f-]{36}$/.test(req.params.id)) return res.status(400).json({ error: 'bad site id' })
  await audit(`assistant_site_signin_check:${req.params.id}`, req)
  return assistantJson(req, res, '/browser/signin-check', { method: 'POST', body: JSON.stringify({ site_id: req.params.id }) })
})

app.delete('/api/assistant/browser/sites/:id', stepUpAuth, async (req, res) => {
  const { rowCount } = await pool.query('DELETE FROM browser_sites WHERE id = $1', [req.params.id])
  if (!rowCount) return res.status(404).json({ error: 'not found' })
  await audit(`assistant_site_remove:${req.params.id}`, req)
  res.json({ ok: true, synced: await pushBrowserConfig() })
})

// For the operator: the list with the domain union the worker should allow, and the assistant's sign-in report.
app.get('/internal/assistant/browser-sites', operatorAuth, async (_req, res) => {
  const rows = await listSites()
  res.json({ sites: rows.map(siteView), domains: allowedDomains(rows) })
})

// The assistant opened an address that is not on the list (docs/apps/browser-agent.md, "Sites", first visit). Without `add` this only says
// what would happen (listed / disabled / new, with the domain that would be allowed). With `add` it lists the site for good: the operator
// sends that only after the owner pressed Allow (the answer goes through the passkey session and its audit line), never on its own.
app.post('/internal/assistant/browser-sites/first-visit', operatorAuth, async (req, res) => {
  const rows = await listSites()
  let v
  try { v = firstVisit(rows, req.body?.url) } catch (err) { return badSite(res, err) }
  if (v.status !== 'new') return res.json(v)
  const s = v.site
  if (!req.body?.add) return res.json({ status: 'new', label: s.label, domains: s.domains, url: s.url })
  if (rows.length >= 100) return res.status(400).json({ error: 'at most 100 sites' })
  if (duplicateOf(rows, s)) return res.status(409).json({ error: `already in the list as "${duplicateOf(rows, s).label}"` })
  if (tooManyDomains(rows, s)) return res.status(400).json({ error: 'too many allowed domains in all (at most 200)' })
  const id = randomUUID()
  await pool.query('INSERT INTO browser_sites (id, label, url, domains, login_domains, note, quick_link, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, s.label, s.url, s.domains, s.login_domains, s.note, s.quick_link, 'consent'])
  await audit(`assistant_site_consent:${id}:${s.domains.join(',')}`, req)
  res.status(201).json({ status: 'added', label: s.label, domains: s.domains, synced: await pushBrowserConfig() })
})

app.post('/internal/assistant/browser-sites/:id/login-status', operatorAuth, async (req, res) => {
  const { status, note } = req.body ?? {}
  if (!AGENT_LOGIN_STATUSES.includes(status)) return res.status(400).json({ error: 'status must be signed_in or needs_login' })
  const { rowCount } = await pool.query('UPDATE browser_sites SET login_status = $2, login_checked_at = NOW(), login_note = $3 WHERE id = $1', [req.params.id, status, String(note ?? '').trim().slice(0, 200)])
  if (!rowCount) return res.status(404).json({ error: 'not found' })
  await audit(`assistant_site_login:${req.params.id}:${status}`, req)
  res.json({ id: req.params.id, login_status: status })
})

// ── Scheduled reservations ───────────────────────────────────────────────
// The owner's approval is the passkey session that creates the job (the card in the Assistant tab). The job may only confirm a
// reservation that costs nothing, on Catch Table, for the shop, day, party and slots written here (reservations.js, and the
// operator's reservation_confirm checks the page against them). Cancel ends it at once.
const jobView = r => ({ series_id: r.series_id ?? null, id: r.id, shop_name: r.shop_name, shop_url: r.shop_url, party: r.party, slots: r.slots, open_time: r.open_time, date: r.date, mode: r.mode, options: r.options ?? {}, fire_at: r.fire_at, state: r.state, result: r.result, attempts: r.attempts, created_by: r.created_by, created_at: r.created_at })

app.get('/api/assistant/reservations', stepUpAuth, async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM reservation_jobs ORDER BY fire_at DESC LIMIT 30')
  res.json({ reservations: rows.map(jobView) })
})

app.get('/api/assistant/reservation-series', stepUpAuth, async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM reservation_series ORDER BY created_at DESC LIMIT 10')
  res.json({ series: rows })
})

app.delete('/api/assistant/reservation-series/:id', stepUpAuth, async (req, res) => {
  const { rowCount } = await pool.query("UPDATE reservation_series SET state = 'cancelled', note = 'cancelled by the owner' WHERE id = $1 AND state IN ('active','paused')", [req.params.id])
  if (!rowCount) return res.status(404).json({ error: 'no such running series' })
  await audit(`reservation_series_cancel:${req.params.id}`, req)
  res.json({ ok: true })
})

// ── Reservation watches (2026-12-20; reservations.js "A reservation watch") ──────────────────────────────────────────────
const watchView = r => ({ id: r.id, shop_name: r.shop_name, shop_url: r.shop_url, party: r.party, dates: r.dates, from_time: r.from_time, to_time: r.to_time, mode: r.mode, state: r.state, expires_on: r.expires_on, last_checked_at: r.last_checked_at, last_note: r.last_note, hits: r.hits, created_by: r.created_by, created_at: r.created_at })

app.get('/api/assistant/reservation-watches', stepUpAuth, async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM reservation_watches ORDER BY created_at DESC LIMIT 10')
  res.json({ watches: rows.map(watchView) })
})

app.post('/api/assistant/reservation-watches', stepUpAuth, async (req, res) => {
  let w
  try { w = watchFromInput(req.body, allowedDomains((await listSites()).filter(s => s.enabled))) } catch (err) { return badSite(res, err) }
  const act = (await pool.query("SELECT shop_url FROM reservation_watches WHERE state = 'active'")).rows
  if (act.length >= WATCH_MAX_ACTIVE) return res.status(400).json({ error: `at most ${WATCH_MAX_ACTIVE} watches at once` })
  if (act.some(a => a.shop_url === w.shop_url)) return res.status(409).json({ error: 'that shop is already watched' })
  const id = randomUUID()
  await pool.query('INSERT INTO reservation_watches (id, shop_name, shop_url, party, dates, from_time, to_time, mode, expires_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, w.shop_name, w.shop_url, w.party, w.dates, w.from_time, w.to_time, w.mode, w.expires_on, req.user.username])
  await audit(`reservation_watch_add:${id}`, req)
  res.status(201).json({ watch: watchView((await pool.query('SELECT * FROM reservation_watches WHERE id = $1', [id])).rows[0]) })
})

app.delete('/api/assistant/reservation-watches/:id', stepUpAuth, async (req, res) => {
  const { rowCount } = await pool.query("UPDATE reservation_watches SET state = 'cancelled', last_note = 'cancelled by the owner' WHERE id = $1 AND state = 'active'", [String(req.params.id).slice(0, 40)])
  if (!rowCount) return res.status(404).json({ error: 'no such active watch' })
  await audit(`reservation_watch_cancel:${req.params.id}`, req)
  res.json({ ok: true })
})

// The owner's tap on a held form: only this lets the gate open for the final click (operator reservation-plan.js, checkConfirm).
app.post('/api/assistant/reservations/:id/confirm', stepUpAuth, async (req, res) => {
  const id = String(req.params.id).slice(0, 40)
  const upd = (await pool.query(
    `UPDATE reservation_jobs SET result = result || jsonb_build_object('owner_confirmed_at', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
     WHERE id = $1 AND state = 'running' AND options @> '{"hold":true}'::jsonb AND result ? 'holding_until' AND NOT (result ? 'owner_confirmed_at')
       AND (result->>'holding_until')::timestamptz > NOW() RETURNING id`, [id],
  )).rows[0]
  if (!upd) return res.status(409).json({ error: 'nothing is held for you to confirm (it ran out, was confirmed, or was cancelled)' })
  await audit(`reservation_hold_confirm:${id}`, req)
  res.json({ ok: true })
})

app.post('/api/assistant/reservations', stepUpAuth, async (req, res) => {
  let j
  try { j = jobFromInput(req.body, allowedDomains((await listSites()).filter(s => s.enabled))) } catch (err) { return badSite(res, err) }
  const act = (await pool.query('SELECT shop_url, date FROM reservation_jobs WHERE state = ANY($1)', [RESERVATION_ACTIVE])).rows
  if (act.length >= 5) return res.status(400).json({ error: 'at most 5 reservations waiting at once' })
  if (act.some(a => sameBooking(a, j))) return res.status(409).json({ error: 'that shop is already scheduled (Naver: one waiting job per shop)' })
  const id = randomUUID()
  await pool.query('INSERT INTO reservation_jobs (id, shop_name, shop_url, party, slots, open_time, date, fire_at, mode, created_by, options) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, j.shop_name, j.shop_url, j.party, j.slots, j.open_time, j.date, j.fire_at, j.mode, req.user.username, JSON.stringify(j.options ?? {})])
  await audit(`assistant_reservation_add:${id}`, req)
  res.status(201).json({ reservation: jobView((await pool.query('SELECT * FROM reservation_jobs WHERE id = $1', [id])).rows[0]) })
})

app.delete('/api/assistant/reservations/:id', stepUpAuth, async (req, res) => {
  // One statement: a Naver run that has recorded its booking click may have paid, so it is never shown as cancelled.
  const pressed = `(options ? 'max_amount_krw' AND attempts @> '[{"kind":"gate"}]'::jsonb)`
  const row = (await pool.query(
    `UPDATE reservation_jobs SET state = CASE WHEN ${pressed} THEN 'needs_owner' ELSE 'cancelled' END,
       result = result || jsonb_build_object('detail', CASE WHEN ${pressed} THEN $3::text ELSE 'cancelled by the owner' END)
     WHERE id = $1 AND state = ANY($2) RETURNING *`,
    [req.params.id, RESERVATION_ACTIVE, PRESSED_ON_CANCEL],
  )).rows[0]
  if (!row) return res.status(409).json({ error: 'not found or already finished' })
  await audit(`assistant_reservation_cancel:${req.params.id}`, req)
  if (row.state === 'needs_owner') sendPushToAll({ ...pushFor(row, 'needs_owner'), tag: 'reservation', url: '/#/assistant' }).catch(err => console.error(`reservation push: ${err.message}`))
  res.json({ ok: true, state: row.state })
})

// For the operator: the active watches (a watch past its last day ends here), what it saw, and a hit, which makes the hold job.
app.get('/internal/assistant/reservation-watches', operatorAuth, async (_req, res) => {
  await pool.query("UPDATE reservation_watches SET state = 'expired', last_note = 'its last day has passed' WHERE state = 'active' AND expires_on < $1", [kstDate()])
  const { rows } = await pool.query("SELECT * FROM reservation_watches WHERE state = 'active' ORDER BY created_at")
  res.json({ watches: rows.map(r => ({ ...watchView(r), notified: r.notified })) })
})

app.post('/internal/assistant/reservation-watches/:id/checked', operatorAuth, async (req, res) => {
  const note = String(req.body?.note ?? '').slice(0, 200)
  const { rowCount } = await pool.query("UPDATE reservation_watches SET last_checked_at = NOW(), last_note = $2 WHERE id = $1 AND state = 'active'", [String(req.params.id).slice(0, 40), note])
  // A heads-up for the owner (the watch cannot hold a table while Catch Table is signed out); one tag, so a repeat replaces the earlier one.
  if (rowCount && typeof req.body?.notify === 'string' && req.body.notify) sendPushToAll({ title: '예약 감시에 확인이 필요합니다', body: req.body.notify.slice(0, 200), tag: 'reservation-watch', url: '/#/assistant' }).catch(err => console.error(`watch push: ${err.message}`))
  res.status(rowCount ? 200 : 404).json({ ok: !!rowCount })
})

app.post('/internal/assistant/reservation-watches/:id/hit', operatorAuth, async (req, res) => {
  const id = String(req.params.id).slice(0, 40)
  const { date, time } = req.body ?? {}
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const w = (await client.query("SELECT * FROM reservation_watches WHERE id = $1 AND state = 'active' FOR UPDATE", [id])).rows[0]
    if (!w) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'no such active watch' }) }
    if (!w.dates.includes(String(date)) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(time)) || time < w.from_time || time > w.to_time) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'that day and time are not in the watch' }) }
    if (!mayOffer(w.notified, date, time)) { await client.query('ROLLBACK'); return res.json({ skipped: 'cooldown' }) }
    if (!urlOnDomains(w.shop_url, allowedDomains((await listSites()).filter(s => s.enabled)))) { await client.query('ROLLBACK'); return res.json({ skipped: 'site is off' }) }
    // One browser: while any job is waiting or running the hold waits for the next look.
    const busy = (await client.query('SELECT 1 FROM reservation_jobs WHERE state = ANY($1) LIMIT 1', [RESERVATION_ACTIVE])).rowCount
    if (busy) { await client.query('ROLLBACK'); return res.json({ skipped: 'busy' }) }
    const j = holdJobFrom(w, String(date), String(time))
    const jobId = randomUUID()
    await client.query('INSERT INTO reservation_jobs (id, shop_name, shop_url, party, slots, open_time, date, fire_at, mode, created_by, options) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [jobId, j.shop_name, j.shop_url, j.party, j.slots, j.open_time, j.date, j.fire_at, j.mode, w.created_by, JSON.stringify(j.options)])
    await client.query("UPDATE reservation_watches SET hits = hits + 1, notified = notified || jsonb_build_object($2::text, to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')) WHERE id = $1", [id, `${date} ${time}`])
    await client.query('COMMIT')
    await audit(`reservation_watch_hit:${id}:${jobId}`, req)
    res.status(201).json({ job_id: jobId })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    console.error(`reservation watch hit: ${err.message}`)
    res.status(500).json({ error: 'could not make the hold' })
  } finally {
    client.release()
  }
})

// The operator holds a form open and asks the owner (a push); the tap is POST /api/assistant/reservations/:id/confirm.
app.post('/internal/assistant/reservations/:id/hold', operatorAuth, async (req, res) => {
  const until = Number(req.body?.until)
  if (!Number.isFinite(until) || until < Date.now() || until > Date.now() + 15 * 60_000) return res.status(400).json({ error: 'until: a time within 15 minutes' })
  const row = (await pool.query(
    `UPDATE reservation_jobs SET result = result || jsonb_build_object('holding_until', $2::text) WHERE id = $1 AND state = 'running' AND options @> '{"hold":true}'::jsonb RETURNING *`,
    [String(req.params.id).slice(0, 40), new Date(until).toISOString()],
  )).rows[0]
  if (!row) return res.status(409).json({ error: 'not a running hold' })
  await audit(`reservation_hold:${row.id}`, req)
  if (row.options?.watch_id) await pool.query('UPDATE reservation_watches SET failures = 0 WHERE id = $1', [row.options.watch_id]).catch(() => {}) // the watch works: an earlier miss no longer counts
  sendPushToAll({ ...holdPush(row, until), tag: 'reservation-hold', url: '/#/assistant' }).catch(err => console.error(`hold push: ${err.message}`))
  res.json({ ok: true })
})

// For the operator: the jobs still to run, one job, and the state changes it reports (task-api sends the owner's push when one ends).
app.get('/internal/assistant/reservations', operatorAuth, async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM reservation_jobs WHERE state = ANY($1) ORDER BY fire_at', [RESERVATION_ACTIVE])
  res.json({ reservations: rows.map(jobView) })
})

app.get('/internal/assistant/reservations/:id', operatorAuth, async (req, res) => {
  const row = (await pool.query('SELECT * FROM reservation_jobs WHERE id = $1', [String(req.params.id).slice(0, 40)])).rows[0]
  if (!row) return res.status(404).json({ error: 'not found' })
  res.json({ reservation: jobView(row) })
})

app.post('/internal/assistant/reservations/:id/state', operatorAuth, async (req, res) => {
  const { state, result, attempt } = req.body ?? {}
  const cur = (await pool.query('SELECT * FROM reservation_jobs WHERE id = $1', [String(req.params.id).slice(0, 40)])).rows[0]
  if (!cur) return res.status(404).json({ error: 'not found' })
  if (!RESERVATION_STATES.includes(state)) return res.status(400).json({ error: 'unknown state' })
  if (state !== cur.state && !canMove(cur.state, state)) return res.status(409).json({ error: `cannot go from ${cur.state} to ${state}`, state: cur.state })
  const patch = result && typeof result === 'object' && JSON.stringify(result).length < 4000 ? result : {}
  const row = attempt && typeof attempt === 'object' && JSON.stringify(attempt).length < 2000 ? { at: new Date().toISOString(), ...attempt } : null
  const upd = (await pool.query(
    // Only from the state just read: a cancel that arrived in between must not be written over by a heartbeat.
    `UPDATE reservation_jobs SET state = $2, result = result || $3::jsonb, attempts = CASE WHEN $4::jsonb IS NULL THEN attempts ELSE (attempts || $4::jsonb) END WHERE id = $1 AND state = $5 RETURNING *`,
    [cur.id, state, JSON.stringify(patch), row ? JSON.stringify([row]) : null, cur.state],
  )).rows[0]
  if (!upd) return res.status(409).json({ error: 'the job changed in between: read it again' })
  await audit(`assistant_reservation_${state}:${cur.id}`, req)
  // A reservation was made, or the final click may have been (needs_owner): the watch ends, it must not offer the same table again.
  if ((state === 'succeeded' || state === 'needs_owner') && state !== cur.state && upd.options?.watch_id) await pool.query("UPDATE reservation_watches SET state = 'done', last_note = $2 WHERE id = $1 AND state = 'active'", [upd.options.watch_id, state === 'succeeded' ? 'a reservation was made' : 'check Catch Table: the booking may have been made']).catch(() => {})
  // A hold job that never got the table (someone else was faster: common for a cancellation) is not news: no push, and the watch may offer
  // that day and time again at its next look. Once the table WAS held, the owner was told, so a lapse is reported like any other end.
  const heldBefore = (upd.attempts ?? []).some(a => a.kind === 'hold')
  const lostRace = state === 'failed' && state !== cur.state && upd.options?.hold && !heldBefore
  if (lostRace && upd.options?.watch_id) {
    if (lostRaceDetail(upd.result?.detail)) {
      await pool.query('UPDATE reservation_watches SET notified = notified - $2::text WHERE id = $1', [upd.options.watch_id, `${upd.date} ${upd.slots?.[0]}`]).catch(() => {})
    } else {
      // Not a lost race (signed out, the page changed, no reserve button): offering the same table again every 5 minutes would only lock the
      // browser. Two in a row stop the watch, and the owner is told why.
      const w = (await pool.query("UPDATE reservation_watches SET failures = failures + 1, state = CASE WHEN failures + 1 >= $2 THEN 'stopped' ELSE state END, last_note = CASE WHEN failures + 1 >= $2 THEN $3 ELSE last_note END WHERE id = $1 AND state = 'active' RETURNING shop_name, state", [upd.options.watch_id, WATCH_MAX_FAILURES, String(upd.result?.detail ?? '').slice(0, 200)]).catch(() => ({ rows: [] }))).rows[0]
      if (w?.state === 'stopped') sendPushToAll({ title: `예약 감시를 멈췄습니다: ${w.shop_name}`, body: String(upd.result?.detail ?? 'The table could not be held twice in a row.').slice(0, 200), tag: 'reservation-watch', url: '/#/assistant' }).catch(err => console.error(`watch push: ${err.message}`))
    }
  }
  if (state !== cur.state && RESERVATION_FINISHED.includes(state) && !lostRace) {
    const msg = pushFor(upd, state)
    if (msg) sendPushToAll({ ...msg, tag: 'reservation', url: upd.result?.conversation_id ? `/#/assistant/${upd.result.conversation_id}` : '/#/assistant' }).catch(err => console.error(`reservation push: ${err.message}`))
  }
  // A heads-up the operator wants the owner to see before the run (Catch Table signed out, the browser not reachable).
  if (row?.notify && typeof row.notify === 'string') sendPushToAll({ title: '예약 준비가 필요합니다', body: row.notify.slice(0, 200), tag: 'reservation', url: '/#/assistant' }).catch(err => console.error(`reservation push: ${err.message}`))
  res.json({ id: upd.id, state: upd.state })
})

// The owner's notes: written in the Note tab, searched and read by the assistant (notes_search / note_get),
// changed by the assistant only through a proposal the owner applies here.
// Two tiers (notes-access.js): the owner's plain session sees the notes that are not hidden; the passkey
// step-up token also sees the hidden ones. A hidden note asked for without the passkey answers 404, like a
// note that does not exist. Setting `hidden` needs the passkey.
const NOTE_KEY = /^[a-z][a-z0-9_-]{0,59}$/
const noteTitle = v => (typeof v === 'string' ? v.trim().slice(0, 80) : '')
const noteBodyOk = v => typeof v === 'string' && v.trim() && v.length <= 100_000

async function notesAuth(req, res, next) {
  res.set('Cache-Control', 'no-store')
  const access = noteAccess(await verifyToken(req), STEP_UP_USERS)
  if (access.level === 'none') return res.status(401).json({ error: 'Unauthorized' })
  if (access.level === 'forbidden') {
    await audit('notes_denied', req)
    return res.status(403).json({ error: 'Forbidden' })
  }
  req.user = { username: access.username, sub: access.sub }
  req.notesUnlocked = access.level === 'all'
  next()
}

// Autosave saves a note every pause in typing: keep one note_edit line per note per window.
async function auditNoteEdit(key, req) {
  const event = `note_edit:${key}`
  const { rowCount } = await pool.query(
    `SELECT 1 FROM audit_log WHERE event = $1 AND created_at > NOW() - make_interval(mins => $2) LIMIT 1`,
    [event, NOTE_EDIT_AUDIT_WINDOW_MINUTES]
  )
  if (!rowCount) await audit(event, req)
}

app.get('/api/notes', notesAuth, async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : ''
  if (!q) {
    const { rows } = await pool.query(
      `SELECT key, coalesce(title, key) AS title, hidden, created_at, updated_at, length(body) AS chars, left(regexp_replace(body, '\\s+', ' ', 'g'), 140) AS snippet
         FROM notes WHERE ($1 OR NOT hidden) ORDER BY updated_at DESC LIMIT 500`,
      [req.notesUnlocked]
    )
    return res.json(rows)
  }
  // Full text ('simple' config, no stemming) OR substring: Korean has no word boundaries to match on.
  const like = `%${q.replace(/[\\%_]/g, m => `\\${m}`)}%`
  const { rows } = await pool.query(
    `SELECT key, coalesce(title, key) AS title, hidden, created_at, updated_at, length(body) AS chars,
            left(regexp_replace(CASE WHEN position(lower($2) in lower(body)) > 0 THEN substr(body, greatest(position(lower($2) in lower(body)) - 40, 1)) ELSE body END, '\\s+', ' ', 'g'), 140) AS snippet
       FROM notes
      WHERE (fts @@ plainto_tsquery('simple', $1) OR coalesce(title, '') ILIKE $3 OR body ILIKE $3) AND ($4 OR NOT hidden)
      ORDER BY (coalesce(title, '') ILIKE $3) DESC, ts_rank(fts, plainto_tsquery('simple', $1)) DESC, updated_at DESC LIMIT 100`,
    [q, q, like, req.notesUnlocked]
  )
  res.json(rows)
})
app.get('/api/notes/:key', notesAuth, async (req, res) => {
  if (!NOTE_KEY.test(req.params.key)) return res.status(400).json({ error: 'bad key' })
  const { rows } = await pool.query(
    'SELECT key, coalesce(title, key) AS title, body, hidden, created_at, updated_at FROM notes WHERE key = $1 AND ($2 OR NOT hidden)',
    [req.params.key, req.notesUnlocked]
  )
  if (!rows[0]) return res.status(404).json({ error: 'not found' })
  res.json(rows[0])
})
app.post('/api/notes', notesAuth, async (req, res) => {
  const title = noteTitle(req.body?.title)
  if (!title || !noteBodyOk(req.body?.body)) return res.status(400).json({ error: 'title 1-80 chars, body 1-100000 chars' })
  if (req.body?.hidden !== undefined && typeof req.body.hidden !== 'boolean') return res.status(400).json({ error: 'hidden must be true or false' })
  const hidden = req.body?.hidden === true
  if (hidden && !req.notesUnlocked) return res.status(401).json({ error: 'Passkey needed to hide a note' })
  const key = `n-${randomBytes(4).toString('hex')}`
  const { rows } = await pool.query(
    'INSERT INTO notes (key, title, body, hidden) VALUES ($1, $2, $3, $4) RETURNING key, title, hidden, updated_at',
    [key, title, req.body.body, hidden]
  )
  await audit(`note_create:${key}`, req)
  res.status(201).json(rows[0])
})
app.put('/api/notes/:key', notesAuth, async (req, res) => {
  const { body, base_updated_at: base } = req.body || {}
  const title = req.body?.title === undefined ? null : noteTitle(req.body.title)
  const hidden = req.body?.hidden ?? null
  if (!NOTE_KEY.test(req.params.key) || !noteBodyOk(body) || title === '' || (base != null && Number.isNaN(Date.parse(base))) || (hidden !== null && typeof hidden !== 'boolean')) {
    return res.status(400).json({ error: 'key a-z0-9_-, title 1-80 chars, body 1-100000 chars, hidden true or false' })
  }
  // The passkey is needed to change `hidden`, not to repeat the value it already has.
  // base_updated_at: a proposal or an open editor is only applied to the version it was made from.
  const { rows } = await pool.query(
    `UPDATE notes n SET body = $2, title = coalesce($3, n.title), hidden = coalesce($5::boolean, n.hidden), updated_at = NOW()
       FROM (SELECT key, hidden AS was_hidden FROM notes WHERE key = $1) o
      WHERE n.key = o.key AND ($6 OR NOT n.hidden) AND ($5::boolean IS NULL OR $5::boolean = n.hidden OR $6)
        AND ($4::timestamptz IS NULL OR date_trunc('milliseconds', n.updated_at) = date_trunc('milliseconds', $4::timestamptz))
      RETURNING n.key, n.title, n.hidden, n.updated_at, o.was_hidden`,
    [req.params.key, body, title, base ?? null, hidden, req.notesUnlocked]
  )
  if (!rows[0]) {
    const exists = await pool.query('SELECT 1 FROM notes WHERE key = $1 AND ($2 OR NOT hidden)', [req.params.key, req.notesUnlocked])
    if (!exists.rowCount) return res.status(404).json({ error: 'not found' })
    if (hidden !== null && !req.notesUnlocked) return res.status(401).json({ error: 'Passkey needed to hide or show a note' })
    return res.status(409).json({ error: 'The note changed since this version was made' })
  }
  const { was_hidden: was, ...out } = rows[0]
  if (out.hidden !== was) await audit(`${out.hidden ? 'note_hide' : 'note_unhide'}:${req.params.key}`, req)
  await auditNoteEdit(req.params.key, req)
  res.json(out)
})
app.delete('/api/notes/:key', notesAuth, async (req, res) => {
  if (!NOTE_KEY.test(req.params.key)) return res.status(400).json({ error: 'bad key' })
  const { rowCount } = await pool.query('DELETE FROM notes WHERE key = $1 AND ($2 OR NOT hidden)', [req.params.key, req.notesUnlocked])
  if (!rowCount) return res.status(404).json({ error: 'not found' })
  await audit(`note_delete:${req.params.key}`, req)
  res.status(204).end()
})

// ops asks for a push when a scheduled report (market note) is
// ready. In-cluster only (not routed by Envoy); bearer INTERNAL_PUSH_TOKEN.
app.post('/internal/push', async (req, res) => {
  const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, ''))
  const want = Buffer.from(INTERNAL_PUSH_TOKEN)
  if (!INTERNAL_PUSH_TOKEN || got.length !== want.length || !timingSafeEqual(got, want)) return res.status(401).json({ error: 'unauthorized' })
  const { title, body, url } = req.body || {}
  if (typeof title !== 'string' || !title || typeof url !== 'string' || !url.startsWith('/')) return res.status(400).json({ error: 'title and a relative url are required' })
  const sent = await sendPushToAll({ title: title.slice(0, 120), body: String(body || '').slice(0, 300), tag: 'assistant', url })
  res.json({ sent })
})

initDb().then(async () => {
  await keepJwksWarm()
  // Open the connections of a first screen (8 reads at once) before the first request arrives.
  await Promise.all([warmPool(pool, 6), healthPool ? warmPool(healthPool, 1) : 0])
  startMetricsServer()
  app.listen(PORT, () => console.log(`task-api :${PORT}`))
  warmNews()
  startDigestScheduler(pool)
}).catch(err => {
  console.error('DB init failed:', err)
  process.exit(1)
})
