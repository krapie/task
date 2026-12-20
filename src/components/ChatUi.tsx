// A page the model drew with show_ui (OpenUI Lang), inside an assistant answer. Loaded on demand: the renderer and its component
// library are a large chunk, and most answers have none. The library is src/lib/openui/library.ts, the look is the kp tokens
// (src/lib/openui/theme.ts); a page that cannot be drawn falls back to its code, never to a blank card.
import '@openuidev/react-ui/index.css'
import './ChatUi.css'
import { Component, useEffect, useState, type ReactNode } from 'react'
import { Renderer, type ActionEvent } from '@openuidev/react-lang'
import { ThemeProvider } from '@openuidev/react-components/theme'
import { ask } from '../lib/assistantStore'
import { kpLibrary } from '../lib/openui/library'
import { allowedLink, clickMessage } from '../lib/openui/links'
import { DARK_THEME, LIGHT_THEME } from '../lib/openui/theme'
import type { UiSpec } from '../lib/openui/uiSpec'

function useMode(): 'light' | 'dark' {
  const read = (): 'light' | 'dark' => {
    const t = document.documentElement.getAttribute('data-theme')
    return t === 'dark' || t === 'light' ? t : window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  const [mode, setMode] = useState(read)
  useEffect(() => {
    const mo = new MutationObserver(() => setMode(read()))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onMq = () => setMode(read())
    mq.addEventListener('change', onMq)
    return () => { mo.disconnect(); mq.removeEventListener('change', onMq) }
  }, [])
  return mode
}

class Fallback extends Component<{ code: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="cu-fallback">
        <p className="as-meta">This page could not be drawn. The code it was written in:</p>
        <pre>{this.props.code}</pre>
      </div>
    )
  }
}

function onAction(e: ActionEvent) {
  if (e.type === 'continue_conversation') {
    const text = clickMessage(e.humanFriendlyMessage ?? '', e.params?.context, e.formState)
    if (text) void ask(text)
  } else if (e.type === 'open_url') {
    const u = allowedLink(e.params?.url)
    if (u) window.open(u.href, '_blank', 'noopener,noreferrer')
  }
}

export default function ChatUi({ spec }: { spec: UiSpec }) {
  const mode = useMode()
  // The parser can finish with no root (a page the operator's copy of the library accepted and this one does not): say so and show the code.
  const [empty, setEmpty] = useState(false)
  return (
    <section className="cu" aria-label={spec.title}>
      <ThemeProvider mode={mode} lightTheme={LIGHT_THEME} darkTheme={DARK_THEME} cssSelector=".cu">
        <Fallback key={spec.code} code={spec.code}>
          <Renderer library={kpLibrary} response={spec.code} isStreaming={false} onAction={onAction} onParseResult={r => setEmpty(!r?.root)} />
          {empty && <p className="as-meta">This page could not be drawn. The code it was written in:</p>}
          {empty && <pre className="cu-fallback">{spec.code}</pre>}
        </Fallback>
      </ThemeProvider>
    </section>
  )
}
