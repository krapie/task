// Where a drawn page enters an answer: the renderer is a lazy chunk, so this holds the Suspense (loading) and the error boundary
// (the chunk failed to load: offline, or a deploy replaced its hashed file). A failed load shows the page's code and a Reload;
// it never takes the rest of the chat with it. The only retry that works is a reload: the browser remembers a failed dynamic
// import of the same address for the life of the page (checked), and React caches a rejected lazy() as well.
import { Component, Suspense, lazy, type ReactNode } from 'react'
import type { UiSpec } from '../lib/openui/uiSpec'

const ChatUi = lazy(() => import('./ChatUi'))

class LoadBoundary extends Component<{ code: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="cu">
        <p className="as-meta">The page could not be loaded (offline, or the app was updated). The chat is unchanged.</p>
        <button className="as-suggestion" onClick={() => window.location.reload()}>Reload</button>
        <details className="cu-fallback"><summary className="as-meta">Show what it was written as</summary><pre>{this.props.code}</pre></details>
      </div>
    )
  }
}

export default function ChatUiLoader({ spec }: { spec: UiSpec }) {
  return (
    <LoadBoundary code={spec.code}>
      <Suspense fallback={<p className="as-meta">Drawing the page…</p>}>
        <ChatUi spec={spec} />
      </Suspense>
    </LoadBoundary>
  )
}
