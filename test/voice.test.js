// Voice proxy (server/voice.js): what is forwarded to the mic service, what is refused, and what is never kept.
import { test } from 'node:test'
import assert from 'node:assert/strict'
process.env.VOICE_RATE_PER_MIN = '5'
const { forwardVoice, VoiceError, sessionName, checkRate, auditName, MAX_AUDIO_BYTES } = await import('../server/voice.js')

const pcm = (n = 400) => Buffer.alloc(n)
const cfg = { url: 'http://mic:8765', token: 'tok' }
function fakeFetch(reply = { actions: [] }, status = 200) {
  const calls = []
  const fn = async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify(reply), { status })
  }
  return { fn, calls }
}
const fails = async (p, status, re) => assert.rejects(p, (e) => e instanceof VoiceError && e.status === status && re.test(e.message))

test('session names are per account and contain only safe characters', () => {
  assert.equal(sessionName('kevin', 'task web'), 'kevin-taskweb')
  assert.equal(sessionName('kevin', '../../x'), 'kevin-....x')
  assert.throws(() => sessionName('kevin', ''), VoiceError)
  assert.throws(() => sessionName('', 'web'), VoiceError)
})

test('an utterance is forwarded as audio with the service token and its own session name', async () => {
  const f = fakeFetch({ actions: [{ kind: 'type', text: 'hi' }] })
  const r = await forwardVoice('utterance', { user: 'u1', body: pcm(), headers: { 'x-mic-session': 'web', 'x-mic-duration-ms': '1200', 'x-mic-ended-ago-ms': '700', authorization: 'Bearer step-up' }, ...cfg, fetchImpl: f.fn })
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.actions, [{ kind: 'type', text: 'hi' }])
  const { url, init } = f.calls[0]
  assert.equal(url, 'http://mic:8765/v1/utterance')
  assert.equal(init.headers.Authorization, 'Bearer tok') // the browser's token is not passed on
  assert.equal(init.headers['X-Mic-Session'], 'u1-web')
  assert.equal(init.headers['X-Mic-Duration-Ms'], '1200')
  assert.equal(init.headers['Content-Type'], 'application/octet-stream')
  assert.equal(init.body.length, 400)
})

test('bad audio is refused before it is sent', async () => {
  const f = fakeFetch()
  await fails(forwardVoice('utterance', { user: 'u2', body: Buffer.alloc(3), headers: { 'x-mic-session': 'w' }, ...cfg, fetchImpl: f.fn }), 400, /PCM/)
  await fails(forwardVoice('utterance', { user: 'u2', body: Buffer.alloc(MAX_AUDIO_BYTES + 2), headers: { 'x-mic-session': 'w' }, ...cfg, fetchImpl: f.fn }), 413, /too long/)
  await fails(forwardVoice('utterance', { user: 'u2', body: pcm(), headers: { 'x-mic-session': 'w', 'x-mic-duration-ms': 'drop table' }, ...cfg, fetchImpl: f.fn }), 400, /x-mic-duration-ms/)
  await fails(forwardVoice('utterance', { user: 'u2', body: {}, headers: { 'x-mic-session': 'w' }, ...cfg, fetchImpl: f.fn }), 400, /PCM/)
  assert.equal(f.calls.length, 0)
})

test('session, tick and control forward only the fields they define', async () => {
  const f = fakeFetch({ ok: 1 })
  await forwardVoice('session', { user: 'u3', body: { session: 'web', capabilities: ['approval', 5], vocab: ['billing', {}], evil: 'x' }, ...cfg, fetchImpl: f.fn })
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { session: 'u3-web', capabilities: ['approval'], vocab: ['billing'] })
  await forwardVoice('tick', { user: 'u3', body: { session: 'web', command: 'send' }, ...cfg, fetchImpl: f.fn })
  assert.deepEqual(JSON.parse(f.calls[1].init.body), { session: 'u3-web' })
  await forwardVoice('control', { user: 'u3', body: { session: 'web', command: 'cancel' }, ...cfg, fetchImpl: f.fn })
  assert.deepEqual(JSON.parse(f.calls[2].init.body), { session: 'u3-web', command: 'cancel' })
  assert.equal(f.calls[2].url, 'http://mic:8765/v1/control')
})

test('not configured, unknown path, and an unreachable service', async () => {
  await fails(forwardVoice('tick', { user: 'u4', body: { session: 'w' }, url: '', token: '' }), 503, /not configured/)
  await fails(forwardVoice('nope', { user: 'u4', body: {}, ...cfg }), 404, /not found/)
  const down = async () => { throw new Error('ECONNREFUSED') }
  await fails(forwardVoice('tick', { user: 'u4', body: { session: 'w' }, ...cfg, fetchImpl: down }), 503, /unavailable/)
})

test("the service's own refusals pass through, its auth failure does not", async () => {
  const r = await forwardVoice('tick', { user: 'u5', body: { session: 'w' }, ...cfg, fetchImpl: fakeFetch({ error: 'unknown session' }, 404).fn })
  assert.equal(r.status, 404)
  assert.equal(r.json.error, 'unknown session')
  await fails(forwardVoice('tick', { user: 'u5', body: { session: 'w' }, ...cfg, fetchImpl: fakeFetch({ error: 'unauthorized' }, 401).fn }), 503, /unavailable/)
})

test('rate limit per user per minute', () => {
  const t = 1_000_000
  for (let i = 0; i < 5; i++) checkRate('rl', t + i)
  assert.throws(() => checkRate('rl', t + 10), (e) => e.status === 429)
  checkRate('someone-else', t + 10)
  checkRate('rl', t + 61_000) // a minute later
})

test('audit: one line per kind per ten minutes, no content, only for session and utterance', () => {
  const t = 5_000_000
  assert.equal(auditName('session', 'a', t), 'assistant_voice_start')
  assert.equal(auditName('session', 'a', t + 1000), null)
  assert.equal(auditName('utterance', 'a', t), 'assistant_voice_use')
  assert.equal(auditName('utterance', 'a', t + 11 * 60_000), 'assistant_voice_use')
  assert.equal(auditName('tick', 'a', t), null)
})

test('a failing, slow or garbled service is 503, never its own error', async () => {
  for (const status of [500, 502, 503]) {
    await fails(forwardVoice('tick', { user: `s${status}`, body: { session: 'w' }, ...cfg, fetchImpl: fakeFetch({ error: 'internal error' }, status).fn }), 503, /unavailable/)
  }
  await fails(forwardVoice('tick', { user: 'u6', body: { session: 'w' }, ...cfg, fetchImpl: async () => new Response('<html>', { status: 200 }) }), 503, /unavailable/)
  // Real sockets: one server that never answers, one that stops halfway through the body, one closed port.
  const http = await import('node:http')
  for (const [name, handler] of [['silent', () => {}], ['halfway', (_q, r) => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.write('{"actions":') }]]) {
    const srv = http.createServer(handler)
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    const url = `http://127.0.0.1:${srv.address().port}`
    await fails(forwardVoice('tick', { user: name, body: { session: 'w' }, url, token: 't', timeoutMs: 100 }), 503, /unavailable/)
    srv.closeAllConnections()
    await new Promise((r) => srv.close(r))
    await fails(forwardVoice('tick', { user: `${name}-closed`, body: { session: 'w' }, url, token: 't', timeoutMs: 1000 }), 503, /unavailable/)
  }
})
