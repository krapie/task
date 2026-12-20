// Writes the serialized OpenUI library (src/lib/openui/library.ts) for the operator: `node scripts/openui-spec.mjs ../operator/src/openui-spec.json`.
// The operator builds the show_ui prompt from it and parses every call against it (apps/operator src/ui-tool.js).
import { writeFileSync } from 'node:fs'
import { kpLibrary } from '../src/lib/openui/library.ts'

const out = process.argv[2]
if (!out) throw new Error('usage: node scripts/openui-spec.mjs <out.json>')
writeFileSync(out, JSON.stringify(kpLibrary.toSpec()) + '\n')
console.log(`wrote ${out}: ${Object.keys(kpLibrary.components).length} components`)
