import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browserSession } from '../server/browser-session.js'

test('a tab is named by a session id; none is the main tab', () => {
  for (const session of ['main', 'check', 'conv:11111111-1111-4111-8111-111111111111', 'job:abc', 'agent:0a1b2c']) assert.deepEqual(browserSession({ session }), { session })
  assert.deepEqual(browserSession({}), { session: null })
  assert.deepEqual(browserSession({ session: '' }), { session: null })
})

test('anything else is refused, never taken as the main tab', () => {
  for (const session of ['conv:', 'conv:a/b', 'x:1', 'main\r\nX-Evil: 1', ['main', 'job:1'], { a: 1 }, `conv:${'a'.repeat(65)}`]) assert.ok(browserSession({ session }).error, String(session))
})
