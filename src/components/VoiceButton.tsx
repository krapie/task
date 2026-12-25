import { Icon } from './Icons'
import type { MicState } from '@krapie/mic-client'

// The microphone button next to the composer: off, listening (idle), hearing, transcribing, muted. `failed` (the mic or
// the service could not be used) only changes how it looks: a click still starts or stops.
const TITLE: Record<MicState, string> = {
  off: 'Talk to the assistant (say "Hey Claude", then your request)',
  idle: 'Listening. Say "Hey Claude, ..." (click to stop)',
  hearing: 'Hearing you',
  transcribing: 'Understanding',
  muted: 'Muted (click to listen again)',
}

// The line under the composer: what the microphone is doing while you talk, or why it is not. Only a message is announced
// to a screen reader; the state changes with every sentence.
const STATUS: Record<MicState, string> = { off: '', idle: 'Listening. Say "Hey Claude, ..."', hearing: 'Hearing you', transcribing: 'Understanding', muted: 'Muted' }
export function VoiceStatus({ state, message }: { state: MicState; message: string | null }) {
  if (message) return <p className="as-voice-note" role="status">{message}</p>
  return state === 'off' ? null : <p className="as-voice-note">{STATUS[state]}</p>
}

// buttonRef: the hook writes the loudness (--as-level) straight to the button.
export function VoiceButton({ state, failed, buttonRef, onStart, onStop, onUnmute }: { state: MicState; failed: boolean; buttonRef: React.Ref<HTMLButtonElement>; onStart: () => void; onStop: () => void; onUnmute: () => void }) {
  const click = state === 'off' ? onStart : state === 'muted' ? onUnmute : onStop
  return (
    <button ref={buttonRef} type="button" className="as-mic" data-state={failed ? 'unavailable' : state} onClick={click} aria-label={state === 'off' ? 'Start voice' : state === 'muted' ? 'Unmute voice' : 'Stop voice'} aria-pressed={state !== 'off'} title={failed ? `Voice is unavailable (click to ${state === 'off' ? 'try again' : 'stop'})` : TITLE[state]}>
      <Icon name="mic" size={16} />
    </button>
  )
}
