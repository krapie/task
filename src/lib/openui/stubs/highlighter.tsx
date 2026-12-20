// Stands in for react-syntax-highlighter (and refractor, ~1.2 MB of language grammars) in the page renderer: the library has no
// CodeBlock, and the one place markdown can still show code (TextContent) gets a plain preformatted block. See vite.config.ts.
import type { ReactNode } from 'react'

export function Prism({ children }: { children?: ReactNode }) {
  return <pre><code>{children}</code></pre>
}
export default { Prism }
