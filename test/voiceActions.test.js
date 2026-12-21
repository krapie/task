// What each action of the voice service does in the Assistant tab (src/lib/voiceActions.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
const { applyVoiceActions: apply, newDictation, refuseDecision, VOICE_CAPABILITIES, vocabFromTitles } = await import('../src/lib/voiceActions.ts')

// One dictation per context, like one Start in the app.
const applyVoiceActions = (actions, c) => apply(actions, c, (c.d ??= newDictation()))

function ctx(over = {}) {
  const log = []
  let input = ''
  const c = {
    getInput: () => input,
    setInput: (v) => { input = v; log.push(['input', v]) },
    ask: (t) => log.push(['ask', t]),
    stopAnswer: () => log.push(['stop']),
    decide: (d) => { log.push(['decide', d]); return Promise.resolve() },
    chat: () => 1,
    go: (to) => { log.push(['go', to]); return true },
    mute: () => log.push(['mute']),
    say: (m) => log.push(['say', m]),
    ...over,
  }
  return { c, log, input: () => input }
}
const act = (kind, text = '') => ({ kind, text })

test('typed text builds up in the composer and submit sends it once', () => {
  const t = ctx()
  applyVoiceActions([act('type', 'fix the login'), act('type', ' bug'), act('submit', 'auto')], t.c)
  assert.deepEqual(t.log, [['input', 'fix the login'], ['input', 'fix the login bug'], ['input', ''], ['ask', 'fix the login bug']])
  assert.equal(t.input(), '')
})

test('submit with an empty composer does nothing', () => {
  const t = ctx()
  applyVoiceActions([act('submit')], t.c)
  assert.deepEqual(t.log, [])
})

test('text typed by hand stays and speech is added after it', () => {
  const t = ctx()
  t.c.setInput('Please ')
  t.log.length = 0
  applyVoiceActions([act('type', 'check my mail')], t.c)
  assert.equal(t.input(), 'Please check my mail')
})

test('undo and clear remove what was dictated, never what was typed by hand', () => {
  const t = ctx()
  t.c.setInput('For the trip:')
  applyVoiceActions([act('type', 'book a table'), act('type', ' for six')], t.c)
  assert.equal(t.input(), 'For the trip: book a table for six')
  applyVoiceActions([act('undo', 'book a table')], t.c)
  assert.equal(t.input(), 'For the trip: book a table')
  applyVoiceActions([act('type', ' for two'), act('clear')], t.c)
  assert.equal(t.input(), 'For the trip:')
  applyVoiceActions([act('type', 'a taxi')], t.c)
  t.c.setInput('For the trip: a train')
  applyVoiceActions([act('undo', ''), act('clear')], t.c)
  assert.equal(t.input(), 'For the trip: a train')
  assert.equal(t.log.at(-1)[0], 'say')
})

test('the send after a pause takes only untouched dictation of the same chat', () => {
  let chat = 1
  const t = ctx({ chat: () => chat })
  const asked = () => t.log.filter((l) => l[0] === 'ask').map((l) => l[1])
  applyVoiceActions([act('type', 'check my mail')], t.c)
  t.c.setInput('') // sent by hand, and the next prompt is being typed
  t.c.setInput('and th')
  applyVoiceActions([act('submit', 'auto')], t.c)
  assert.deepEqual(asked(), [])
  t.c.setInput('')
  applyVoiceActions([act('type', 'for chat one')], t.c)
  chat = 2
  applyVoiceActions([act('submit', 'auto')], t.c)
  assert.deepEqual(asked(), [])
  applyVoiceActions([act('submit')], t.c) // "send" is an order
  assert.deepEqual(asked(), ['for chat one'])
})

test('a spoken answer only goes to a question that was there when the owner began to speak', () => {
  assert.equal(refuseDecision({ id: 'a', kind: 'pay' }, 'a', 'approve'), null)
  assert.match(refuseDecision({ id: 'b' }, 'a', 'approve'), /Read it/)
  assert.match(refuseDecision({ id: 'b' }, null, 'deny'), /Read it/)
  assert.match(refuseDecision(null, 'a', 'approve'), /Nothing is waiting/)
  assert.match(refuseDecision({ id: 'a', kind: 'login' }, 'a', 'approve'), /sign-in/)
  assert.equal(refuseDecision({ id: 'a', kind: 'login' }, 'a', 'deny'), null)
})

test('an answer that did not reach the server is reported', async () => {
  const t = ctx({ decide: () => Promise.reject(new Error('offline')) })
  applyVoiceActions([act('approval', 'deny')], t.c)
  await new Promise((r) => setImmediate(r))
  assert.match(t.log.at(-1)[1], /did not go through/)
})

test('interrupt stops the running answer', () => {
  const t = ctx()
  applyVoiceActions([act('interrupt')], t.c)
  assert.deepEqual(t.log, [['stop']])
})

test('approve and deny answer the waiting question, always allow is refused with a notice', () => {
  const t = ctx()
  applyVoiceActions([act('approval', 'approve'), act('approval', 'deny'), act('approval', 'always')], t.c)
  assert.deepEqual(t.log.slice(0, 2), [['decide', 'approve'], ['decide', 'deny']])
  assert.equal(t.log[2][0], 'say')
  assert.match(t.log[2][1], /approve/)
  const none = ctx({ decide: () => 'Nothing is waiting for approval.' })
  applyVoiceActions([act('approval', 'approve')], none.c)
  assert.deepEqual(none.log.at(-1), ['say', 'Nothing is waiting for approval.'])
})

test('session commands move through the recent chats', () => {
  const t = ctx()
  applyVoiceActions([act('command', 'next_session'), act('command', 'previous_session'), act('command', 'new_session'), act('command', 'goto_session:2')], t.c)
  assert.deepEqual(t.log, [['go', 'next'], ['go', 'previous'], ['go', 'new'], ['go', 2]])
  const none = ctx({ go: () => false })
  applyVoiceActions([act('command', 'goto_session:9'), act('command', 'next_session')], none.c)
  assert.deepEqual(none.log, [['say', 'There is no chat number 9.'], ['say', 'No other chat to go to.']])
})

test('unknown and informational actions are ignored', () => {
  const t = ctx()
  applyVoiceActions([act('wake'), act('unmute'), act('command', 'next_window'), act('something_new', 'x')], t.c)
  assert.deepEqual(t.log, [])
})

test('"mute" stops listening', () => {
  const t = ctx()
  applyVoiceActions([act('mute')], t.c)
  assert.deepEqual(t.log, [['mute']])
})

test('the client only claims what it can do', () => {
  assert.ok(VOICE_CAPABILITIES.includes('approval'))
  assert.ok(!VOICE_CAPABILITIES.includes('next_window'))
  assert.ok(!VOICE_CAPABILITIES.includes('next_mode'))
})

test('vocabulary comes from recent chat titles: single words, no duplicates, no filler', () => {
  const v = vocabFromTitles(['Book a table at Catch Table', 'Naver reservation check', '카페 예약 확인', 'catch the new bus'])
  assert.deepEqual(v, ['Book', 'table', 'Catch', 'Naver', 'reservation', '카페', '예약', '확인'])
  assert.equal(vocabFromTitles(['alpha beta gamma delta'], 2).length, 2)
  assert.deepEqual(vocabFromTitles([]), [])
})
