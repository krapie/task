import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// The MSW worker script ships only with the staging build (docs/staging.md).
function mockWorker(): Plugin {
  const file = () => readFileSync('public-staging/mockServiceWorker.js', 'utf8')
  return {
    name: 'mock-worker',
    configureServer(server) {
      server.middlewares.use('/mockServiceWorker.js', (_req, res) => {
        res.setHeader('Content-Type', 'text/javascript')
        res.end(file())
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'mockServiceWorker.js', source: file() })
    },
  }
}

// The page renderer (OpenUI, src/components/ChatUi.tsx) imports a syntax highlighter for a CodeBlock the library does not have:
// the stubs keep ~1.2 MB of grammars out of its chunk.
const stubs = (name: string) => fileURLToPath(new URL(`src/lib/openui/stubs/${name}`, import.meta.url))

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'staging' ? [mockWorker()] : [])],
  resolve: {
    alias: [
      { find: /^react-syntax-highlighter\/dist\/cjs\/styles\/prism(\/index\.js)?$/, replacement: stubs('highlighter-styles.ts') },
      { find: /^react-syntax-highlighter$/, replacement: stubs('highlighter.tsx') },
    ],
  },
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
}))
