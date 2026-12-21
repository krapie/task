import type { Action } from '@krapie/mic-client'

// What the mic service asks for, done in the Assistant tab. The service decides what was meant (a sentence, "send",
// "undo that", "approve", "session 2"); this file only turns each answer into a call on the chat. It has no React or
// network in it, so a test can drive it with plain functions.

export interface VoiceCtx {
  getInput: () => string
  setInput: (v: string) => void
  /** Send a prompt (queued by the store when an answer is running). */
  ask: (text: string) => void
  /** Stop the answer that is running in the open chat. */
  stopAnswer: () => void
  /** Answer the question the open chat is waiting on: the request, or why it was not sent. */
  decide: (decision: 'approve' | 'deny') => Promise<unknown> | string
  /** Which chat is open: changes when another one is opened. */
  chat: () => unknown
  /** Move through the recent chats: 'next', 'previous', 'new' or the number of a recent chat (1 = newest). */
  go: (to: 'next' | 'previous' | 'new' | number) => boolean
  /** "Mute" was said: stop listening until the owner presses the button. */
  mute: () => void
  /** A short notice for the owner (shown by the button, not spoken). */
  say: (message: string) => void
}

/** What dictation put in the composer, so that it never sends or removes what was typed by hand. */
export interface Dictation {
  /** The composer as dictation left it. Anything else in there means it was edited, sent or replaced by hand. */
  text: string | null
  chat: unknown
  /** The composer before each dictated sentence. */
  before: string[]
}
export const newDictation = (): Dictation => ({ text: null, chat: null, before: [] })

/**
 * Why a spoken answer must not go out, or null when it may. `heard` is the question that waited when the owner began
 * to speak: one that came up since then was not read yet.
 */
export function refuseDecision(waiting: { id: string; kind?: string } | null, heard: string | null, decision: 'approve' | 'deny'): string | null {
  if (!waiting) return 'Nothing is waiting for approval.'
  if (waiting.id !== heard) return 'The question just came up. Read it, then say it again.'
  if (waiting.kind === 'login' && decision === 'approve') return 'Nothing to approve: finish the sign-in in the Browser panel.'
  return null
}

const COMMON = new Set(['this', 'that', 'with', 'from', 'what', 'about', 'please', 'check', 'chat', 'new'])

/** Words of your recent chat titles, so names you use often are heard right. Single words, no duplicates. */
export function vocabFromTitles(titles: string[], limit = 30): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const title of titles) {
    for (const w of title.match(/[A-Za-z][A-Za-z0-9-]{3,}|[가-힣]{2,}/g) ?? []) {
      const key = w.toLowerCase()
      if (seen.has(key) || COMMON.has(key)) continue
      seen.add(key)
      out.push(w)
      if (out.length >= limit) return out
    }
  }
  return out
}

/** The commands this client can do. Phrases for the rest ("next window", "next mode") stay plain text. */
export const VOICE_CAPABILITIES = ['interrupt', 'undo', 'approval', 'goto_session', 'next_session', 'previous_session', 'new_session'] as const

export function applyVoiceActions(actions: Action[], ctx: VoiceCtx, d: Dictation): void {
  const untouched = () => d.text !== null && ctx.getInput() === d.text
  const put = (text: string) => {
    ctx.setInput(text)
    d.text = text
  }
  for (const a of actions) {
    switch (a.kind) {
      case 'type':
        {
          const now = ctx.getInput()
          if (!untouched()) d.before = []
          d.before.push(now)
          d.chat = ctx.chat()
          put(now + (now && !/\s$/.test(now) && !/^\s/.test(a.text) ? ' ' : '') + a.text)
        }
        break
      case 'undo':
      case 'clear':
        if (untouched() && d.before.length) {
          const back = a.kind === 'undo' ? d.before.pop()! : d.before[0]!
          if (a.kind === 'clear') d.before = []
          put(back)
        } else if (ctx.getInput()) ctx.say('The text was edited by hand, so it was left as it is.')
        break
      case 'submit': {
        // The send after a pause is only for what was dictated here; "send" sends whatever the composer holds.
        if (a.text === 'auto' && !(untouched() && d.chat === ctx.chat())) break
        const text = ctx.getInput().trim()
        if (!text) break
        ctx.setInput('')
        Object.assign(d, newDictation())
        ctx.ask(text)
        break
      }
      case 'interrupt':
        ctx.stopAnswer()
        break
      case 'approval':
        if (a.text === 'always') ctx.say('"Always allow" is not available here. Say "approve" or "deny".')
        else {
          const sent = ctx.decide(a.text === 'deny' ? 'deny' : 'approve')
          if (typeof sent === 'string') ctx.say(sent)
          else sent.catch(() => ctx.say('Your answer did not go through. Use the buttons on the card.'))
        }
        break
      case 'command': {
        const n = /^goto_session:(\d+)$/.exec(a.text)
        const to = n ? Number(n[1]) : a.text === 'next_session' ? 'next' : a.text === 'previous_session' ? 'previous' : a.text === 'new_session' ? 'new' : null
        if (to !== null && !ctx.go(to)) ctx.say(typeof to === 'number' ? `There is no chat number ${to}.` : 'No other chat to go to.')
        break
      }
      case 'mute':
        ctx.mute()
        break
      default:
        break // wake, unmute and anything newer: nothing to do here
    }
  }
}
