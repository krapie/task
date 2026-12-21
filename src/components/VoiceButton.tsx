import { Icon } from './Icons'
import type { MicState } from '@krapie/mic-client'

// The microphone button next to the composer: off, listening (idle), hearing, transcribing, muted.
const TITLE: Record<MicState, string> = {
  off: 'Talk to the assistant (say "Hey Claude", then your request)',
  idle: 'Listening. Say "Hey Claude, ..." (click to stop)',
  hearing: 'Hearing you',
  transcribing: 'Understanding',
  muted: 'Muted (click to listen again)',
}

// buttonRef: the hook writes the loudness (--as-level) straight to the button.
export function VoiceButton({ state, buttonRef, onStart, onStop, onUnmute }: { state: MicState; buttonRef: React.Ref<HTMLButtonElement>; onStart: () => void; onStop: () => void; onUnmute: () => void }) {
  const click = state === 'off' ? onStart : state === 'muted' ? onUnmute : onStop
  return (
    <button ref={buttonRef} type="button" className="as-mic" data-state={state} onClick={click} aria-label={state === 'off' ? 'Start voice' : state === 'muted' ? 'Unmute voice' : 'Stop voice'} aria-pressed={state !== 'off'} title={TITLE[state]}>
      <Icon name="mic" size={16} />
    </button>
  )
}
