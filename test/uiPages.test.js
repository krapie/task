// The mock pages of the staging build are valid show_ui calls: the operator's validator (the one the model's calls go through) accepts them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

const validator = new URL('../../operator/src/ui-tool.js', import.meta.url)
test('mock show_ui pages pass the operator validator', { skip: !existsSync(validator) && 'operator checkout not beside this one' }, async () => {
  process.env.BROWSER_TOKEN ??= 'x'
  const { checkUi } = await import(validator.href)
  const { UI_MOCKS } = await import('../src/mocks/uiPages.ts')
  for (const [name, page] of Object.entries(UI_MOCKS)) assert.ok(checkUi(page.code) > 3, name)
})
