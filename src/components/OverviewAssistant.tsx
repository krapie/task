import { useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { ask, assistantStore, isRemoteStreaming, queuedFor, startNew, stop } from '../lib/assistantStore'
import { useEscToStop } from '../lib/useEscToStop'
import { useStickToBottom } from '../lib/useStickToBottom'
import { useStepUp } from '../lib/useStepUp'
import { PendingApproval } from './AssistantCards'
import { ProfileBadge, QueuedPrompts, TurnView } from './AssistantView'
import { Icon } from './Icons'

// A floating one-line Assistant at the bottom of the Overview (owner only): ask, read the answer in a panel that opens
// above the line, answer an approval. It floats over the page, so it takes no room from the panels behind it.
// It follows the same rule as the Assistant tab: a new chat is routed to the right agent by the question (Auto), a
// running chat keeps its agent, and a badge says which one answers.
// Same passkey step-up and the same conversation state as the Assistant tab: "Open in Assistant" continues the chat there.

// Module state, not only component state: the Overview unmounts when another tab opens, and a hidden answer must stay hidden.
let answerHidden = false

export default function OverviewAssistant({ isAuth, onOpenAssistant }: { isAuth: boolean; onOpenAssistant: () => void }) {
  const [input, setInput] = useState('')
  const [open, setOpenState] = useState(!answerHidden)
  const setOpen = (next: boolean) => {
    answerHidden = !next
    setOpenState(next)
  }
  const s = useSyncExternalStore(assistantStore.subscribe, assistantStore.get)
  const { unlocked, busy: unlocking, error, unlock } = useStepUp('overview', isAuth, () => setInput(''))
  const { chat, live, submitted } = s
  const queued = queuedFor(s)
  const last = chat.turns[chat.turns.length - 1]
  const busy = live != null || isRemoteStreaming(s)
  const root = useRef<HTMLElement>(null)
  useEscToStop(unlocked && busy, stop, root)
  const thread = useStickToBottom(`${chat.id}:${submitted}`, last)
  const asking = last?.parts.some(p => p.kind === 'tool' && /(^|__)request_approval$/.test(p.name) && !p.result)

  const send = (e: FormEvent) => {
    e.preventDefault()
    const q = input.trim()
    if (!q) return
    setInput('')
    setOpen(true)
    void ask(q)
  }

  return (
    <section className="ov-asst" aria-label="Assistant" ref={root}>
      {error && <p className="as-error ov-asst-note">{error}</p>}
      {unlocked && (
        <>
          <div className="ov-asst-approval"><PendingApproval hide={!!asking} /></div>
          {(last || queued.length > 0) && (
            <div className="ov-asst-out">
              <div className="ov-asst-actions">
                <ProfileBadge profile={chat.profile} />
                <button type="button" className="ov-asst-ctl" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? 'Hide answer' : 'Show answer'} title={open ? 'Hide answer' : 'Show answer'}><Icon name={open ? 'collapse' : 'chevronUp'} size={16} /></button>
                <button type="button" className="ov-asst-ctl" onClick={onOpenAssistant} aria-label="Open in Assistant" title="Open in Assistant"><Icon name="expand" size={16} /></button>
                {!busy && <button type="button" className="ov-asst-ctl" onClick={startNew} aria-label="New chat" title="New chat"><Icon name="plus" size={16} /></button>}
              </div>
              {open && (
                <ol className="as-thread ov-asst-thread" ref={thread}>
                  {last && <TurnView turn={last} onOpenBrowser={onOpenAssistant} />}
                  <QueuedPrompts items={queued} />
                </ol>
              )}
            </div>
          )}
        </>
      )}
      <form className="ov-asst-bar" onSubmit={send}>
        <Icon name="assistant" size={16} className="ov-asst-icon" />
        {unlocked ? (
          <>
            <input
              value={input}
              onChange={e => setInput(e.target.value)}
              placeholder="Ask the assistant: add an event, check mail, how much did I spend"
              aria-label="Ask the assistant"
              autoComplete="off"
              enterKeyHint="send"
            />
            {busy && <button type="button" className="as-send" onClick={stop} aria-label="Stop" title="Stop (Esc)"><Icon name="stop" /></button>}
            {(!busy || input.trim()) && <button type="submit" className="as-send" disabled={!input.trim()} aria-label={busy ? 'Queue' : 'Send'} title={busy ? 'Send after this answer' : 'Send'}><Icon name="send" /></button>}
          </>
        ) : (
          <>
            <span className="ov-asst-locked">Assistant is locked</span>
            <button type="button" className="btn-primary btn-sm" onClick={() => void unlock()} disabled={unlocking}>Show with passkey</button>
          </>
        )}
      </form>
    </section>
  )
}
