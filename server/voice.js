// Voice for the Assistant tab: the owner's microphone audio goes to a `mic serve` service (github.com/krapie/mic)
// that runs in the cluster, and what comes back is a list of actions (type, submit, ...), never audio.
//
// This file is the proxy in front of it. The browser talks to /api/assistant/mic/* behind the same passkey step-up as the
// rest of the Assistant tab; the mic service trusts this service through MIC_TOKEN and never faces the network.
// Audio is held in memory for one request: not written, not logged, and the audit line carries no content.

export const MAX_AUDIO_BYTES = Number(process.env.VOICE_MAX_AUDIO_BYTES || 1_000_000) // about 30 s of 16 kHz audio
const RATE_PER_MIN = Number(process.env.VOICE_RATE_PER_MIN || 90)
const AUDIT_EVERY_MS = 10 * 60_000
// Connect, answer and body together. A sentence takes about 0.6 s; past this the service counts as down.
const TIMEOUT_MS = Number(process.env.VOICE_TIMEOUT_MS || 2_000)
export const UNAVAILABLE = 'Voice is unavailable right now'

const PATHS = { session: '/v1/session', utterance: '/v1/utterance', tick: '/v1/tick', control: '/v1/control' }
const FORWARD_HEADERS = { 'x-mic-duration-ms': 'X-Mic-Duration-Ms', 'x-mic-ended-ago-ms': 'X-Mic-Ended-Ago-Ms' }

export class VoiceError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

// The service keeps one session per name, so each account gets its own. Only letters, digits and - _ . survive.
export function sessionName(user, client) {
  const clean = (s) => String(s ?? '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40)
  const name = `${clean(user)}-${clean(client)}`
  if (!clean(user) || !clean(client)) throw new VoiceError('session id is required')
  return name
}

const recent = new Map()
// At most RATE_PER_MIN requests per user per minute (a tick every few seconds plus a few utterances is far below it).
export function checkRate(user, now = Date.now()) {
  const list = (recent.get(user) || []).filter((t) => now - t < 60_000)
  if (list.length >= RATE_PER_MIN) {
    recent.set(user, list)
    throw new VoiceError('too many voice requests, wait a moment', 429)
  }
  list.push(now)
  recent.set(user, list)
}

const lastAudit = new Map()
// One audit event per kind per user per 10 minutes: that someone used voice, never what was said.
export function auditName(kind, user, now = Date.now()) {
  if (kind !== 'session' && kind !== 'utterance') return null
  const key = `${kind}:${user}`
  if (now - (lastAudit.get(key) || 0) < AUDIT_EVERY_MS) return null
  lastAudit.set(key, now)
  return kind === 'session' ? 'assistant_voice_start' : 'assistant_voice_use'
}

// kind: session | utterance | tick | control. body: parsed JSON (session, tick, control) or the raw audio Buffer (utterance).
export async function forwardVoice(kind, { user, body, headers = {}, url, token, fetchImpl = fetch, timeoutMs = TIMEOUT_MS }) {
  const path = PATHS[kind]
  if (!path) throw new VoiceError('not found', 404)
  if (!url || !token) throw new VoiceError('Voice is not configured', 503)
  checkRate(user)
  const init = { method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) }
  if (kind === 'utterance') {
    if (!Buffer.isBuffer(body) || body.length < 2 || body.length % 2) throw new VoiceError('audio must be 16-bit PCM')
    if (body.length > MAX_AUDIO_BYTES) throw new VoiceError('audio too long', 413)
    init.headers['Content-Type'] = 'application/octet-stream'
    init.headers['X-Mic-Session'] = sessionName(user, headers['x-mic-session'])
    for (const [h, name] of Object.entries(FORWARD_HEADERS)) {
      const v = headers[h]
      if (v === undefined) continue
      if (!/^\d{1,9}(\.\d+)?$/.test(String(v))) throw new VoiceError(`bad ${h}`)
      init.headers[name] = String(v)
    }
    init.body = body
  } else {
    const b = body && typeof body === 'object' ? body : {}
    const out = { session: sessionName(user, b.session) }
    if (kind === 'session') {
      if (Array.isArray(b.capabilities)) out.capabilities = b.capabilities.filter((c) => typeof c === 'string').slice(0, 20)
      if (Array.isArray(b.vocab)) out.vocab = b.vocab.filter((v) => typeof v === 'string').slice(0, 60)
    }
    if (kind === 'control') out.command = String(b.command ?? '')
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(out)
  }
  // Refused, too slow (also halfway through the answer) or not JSON: all the same to the browser.
  let res, json
  try {
    res = await fetchImpl(`${url}${path}`, init)
    json = await res.json()
  } catch {
    throw new VoiceError(UNAVAILABLE, 503)
  }
  // The mic service's own refusals (bad audio, unknown session) are passed on; a failure of it, or of our token, is 503.
  if (res.status >= 500 || res.status === 401) throw new VoiceError(UNAVAILABLE, 503)
  return { status: res.status, json }
}
