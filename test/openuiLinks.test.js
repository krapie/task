// What a click on a drawn page may do: open a map or this site over https only, and tell the assistant what the owner set.
import { test } from 'node:test'
import assert from 'node:assert/strict'
const { allowedLink, clickMessage, formValues } = await import('../src/lib/openui/links.ts')

test('only https links to a map or this site are opened', () => {
  assert.ok(allowedLink('https://maps.app.goo.gl/x'))
  assert.ok(allowedLink('https://www.google.com/maps/search/cafe'))
  assert.ok(allowedLink('https://task.kevinprk.com/'))
  assert.ok(allowedLink('https://maps.google.com/?q=Cafe'))
  for (const u of ['https://naver.me/abc', 'https://goo.gl/x', 'https://paste.kevinprk.com/x', 'https://maps.app.goo.gl@evil.example/', 'http://maps.app.goo.gl/x', 'https://www.google.com/search?q=a', 'javascript:alert(1)', 'https://evil.example/', 'https://maps.app.goo.gl.evil.example/', 42, null, '']) assert.equal(allowedLink(u), null, String(u))
})

test('form state becomes plain { field: value } lines for the assistant', () => {
  const state = { pick: { party: { value: '3', componentType: 'Chips' }, slots: { value: { s1900: true }, componentType: 'CheckBoxGroup' } } }
  assert.deepEqual(formValues(state), { party: '3', slots: { s1900: true } })
  assert.equal(clickMessage('Go', undefined, state), 'Go\nForm values: {"party":"3","slots":{"s1900":true}}')
  assert.equal(clickMessage('Go', { trip: 'a' }, {}), 'Go\nContext: {"trip":"a"}')
  assert.equal(clickMessage('Go', undefined, undefined), 'Go')
  assert.ok(clickMessage('x'.repeat(9000), undefined, undefined).length <= 4000)
})
