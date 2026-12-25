import { useCallback, useEffect, useRef, useState } from 'react'
import { MicHttpError, MicPipeline, type MicState } from '@krapie/mic-client'
import { api } from './api'
import { VOICE_CAPABILITIES, applyVoiceActions, newDictation, type VoiceCtx } from './voiceActions'

// The microphone for the Assistant tab: audio goes to the mic service through task-api (server/voice.js), and what
// comes back is applied to the chat by applyVoiceActions. Audio is only captured between Start and Stop, and Stop
// also happens when the tab is locked or hidden, or the composer (with the button) goes away.

const DEVICE_KEY = 'kp-voice-device'
// One id per browser, so the pause timing the service learns is kept for this device.
function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY)
    if (!id) {
      id = crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      localStorage.setItem(DEVICE_KEY, id)
    }
    return id
  } catch {
    return 'device'
  }
}

function messageOf(e: unknown): string {
  if (e instanceof MicHttpError && e.status === 404) return 'Voice restarted. Say it again, or send by hand.'
  const m = e instanceof Error ? e.message : String(e)
  return m === 'ASSET_SESSION_EXPIRED' ? 'Unlock with your passkey to use voice.' : m
}

export const voiceSupported = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== 'undefined'

export type VoicePage = Omit<VoiceCtx, 'mute' | 'say' | 'decide'> & {
  /** The id of the question the open chat waits on. */
  waiting: () => string | null
  /** heard: the question that waited when the owner began to speak. */
  decide: (decision: 'approve' | 'deny', heard: string | null) => ReturnType<VoiceCtx['decide']>
}

// From one Start to the next. accept: after Stop the sentence still being read may only add its text; after Lock or
// leaving, nothing of it is used.
interface Run { pipe: MicPipeline; on: boolean; accept: 'all' | 'text' | 'none'; state: MicState; heard: string | null }

// page: read fresh on every action (the chat changes while you talk). vocab: words of this page for the recognizer.
export function useAssistantVoice(page: VoicePage, vocab: () => string[], enabled: boolean) {
  const [state, setState] = useState<MicState>('off')
  const [notice, setNotice] = useState<string | null>(null)
  const [failed, setFailed] = useState(false) // the notice is about a sentence that could not be sent or read
  const [error, setError] = useState<string | null>(null) // the microphone did not start
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const button = useRef<HTMLButtonElement>(null)
  const run = useRef<Run | null>(null)
  const pageRef = useRef(page)
  pageRef.current = page

  const say = (m: string, failure = false) => {
    setNotice(m)
    setFailed(failure)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { setNotice(null); setFailed(false) }, 5000)
  }

  const end = useCallback((accept: 'text' | 'none') => {
    const r = run.current
    if (!r) return
    if (r.accept !== 'none') r.accept = accept
    if (!r.on) return
    r.on = false
    r.pipe.stop()
    setState('off')
  }, [])

  const start = async () => {
    if (run.current?.on) return
    if (run.current) run.current.accept = 'none'
    setError(null)
    setNotice(null)
    setFailed(false)
    const dictation = newDictation()
    const pipe = new MicPipeline({
      baseUrl: '/api/assistant/mic',
      session: deviceId(),
      capabilities: [...VOICE_CAPABILITIES],
      headers: () => api.assistant.voiceHeaders(),
      vocab,
      onState: s => {
        if (!r.on) return
        if (s === 'hearing') {
          const now = pageRef.current.waiting()
          // A sentence before this one is still being read: its answer may only go to a question both of them saw.
          r.heard = r.state === 'transcribing' && r.heard !== now ? null : now
          setNotice(null) // you are talking again: show that, not the last sentence's trouble
          setFailed(false)
        }
        r.state = s
        setState(s)
      },
      // Straight to the button: 30 times a second is too often to render the chat.
      onLevel: l => button.current?.style.setProperty('--as-level', l.toFixed(2)),
      onActions: actions => {
        const list = r.accept === 'all' ? actions : r.accept === 'text' ? actions.filter(a => a.kind === 'type') : []
        applyVoiceActions(list, { ...pageRef.current, decide: d => pageRef.current.decide(d, r.heard), mute: () => pipe.mute(), say: m => say(m) }, dictation)
      },
      onError: e => { if (r.accept !== 'none') say(messageOf(e), true) },
    })
    const r: Run = { pipe, on: true, accept: 'all', state: 'off', heard: null }
    run.current = r
    try {
      await pipe.start()
    } catch (e) {
      if (!r.on) return
      end('none')
      setError(messageOf(e))
    }
  }

  // Locked, signed out or left: release the microphone at once.
  useEffect(() => { if (!enabled) { end('none'); setError(null) } }, [enabled, end])
  useEffect(() => {
    const onHide = () => { if (document.hidden) end('none') }
    document.addEventListener('visibilitychange', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      clearTimeout(timer.current)
      end('none')
    }
  }, [end])

  return { state, failed: failed || error !== null, button, start, stop: () => end('text'), unmute: () => run.current?.pipe.unmute(), message: notice ?? error }
}
