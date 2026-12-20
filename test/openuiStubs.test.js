// The build swaps the syntax highlighter for stubs (vite.config.ts) so ~1.2 MB of grammars stay out of the page-renderer chunk.
// The swap is tied to the exact import paths and names react-ui uses: when an update changes them the alias would silently stop
// matching (the grammars come back) or the stub would lack a name (the page crashes). This fails first.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('../node_modules/@openuidev/react-ui/dist', import.meta.url).pathname
function* files(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) yield* files(p)
    else if (/\.(mjs|js)$/.test(f) && !/\.map$/.test(f)) yield p
  }
}

test('every import of the highlighter in react-ui is one the stubs and the alias cover', async () => {
  const found = new Map() // specifier -> names
  for (const f of files(root)) {
    const src = readFileSync(f, 'utf8')
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'](react-syntax-highlighter[^"']*)["']/g)) {
      const names = m[1].split(',').map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean)
      found.set(m[2], [...(found.get(m[2]) ?? []), ...names])
    }
  }
  const cfg = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8')
  const stubs = {
    'react-syntax-highlighter': await import('../src/lib/openui/stubs/highlighter.tsx').catch(() => null),
    styles: await import('../src/lib/openui/stubs/highlighter-styles.ts'),
  }
  assert.ok(found.size > 0, 'react-ui no longer imports the highlighter: drop the alias and the stubs')
  for (const [spec, names] of found) {
    if (spec === 'react-syntax-highlighter') {
      assert.ok(cfg.includes('react-syntax-highlighter$'), 'vite.config.ts has no alias for the package root')
      for (const n of names) assert.ok(n === 'Prism', `highlighter stub lacks ${n}`)
    } else if (/react-syntax-highlighter\/dist\/cjs\/styles\/prism(\/index\.js)?$/.test(spec)) {
      for (const n of names) assert.ok(n in stubs.styles, `style stub lacks ${n}`)
    } else {
      assert.fail(`react-ui imports ${spec}: the alias in vite.config.ts does not cover it, the grammars would be bundled`)
    }
  }
})
