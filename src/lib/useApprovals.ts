import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { api, STEP_UP_EVENT } from './api'
import type { AssistantApproval } from '../types'

// The questions waiting for the owner (each chat has a browser tab of its own, so several can wait at once), looked up
// every `everyMs` while the screen is visible. `forget` drops an answered one at once.
// Whether the passkey step-up is open now (approvals, the browser and Personal need it; Assistant chats do not).
const subscribeStepUp = (l: () => void) => { window.addEventListener(STEP_UP_EVENT, l); return () => window.removeEventListener(STEP_UP_EVENT, l) }
export const useUnlocked = () => useSyncExternalStore(subscribeStepUp, api.assets.hasToken)

// Approvals need the passkey: while locked nothing is asked and the list is empty.
export function useApprovals(everyMs: number, on = true) {
  const [list, setList] = useState<AssistantApproval[]>([])
  const unlocked = useUnlocked()
  on = on && unlocked
  useEffect(() => {
    if (!on) { setList([]); return }
    let stop = false
    const tick = () => { if (!document.hidden) api.assistant.approvals().then(l => { if (!stop) setList(l) }, () => {}) }
    tick()
    const t = setInterval(tick, everyMs)
    return () => { stop = true; clearInterval(t) }
  }, [everyMs, on])
  const forget = useCallback((id: string) => setList(l => l.filter(a => a.id !== id)), [])
  return { approvals: list, forget }
}

// A card or a panel answers only the question of ITS chat or tab, never another's. (An older operator knows one
// question and names neither.)
export const approvalForChat = (list: AssistantApproval[], conversationId: string | null) =>
  list.find(a => (a.session === undefined ? true : conversationId != null && a.conversation_id === conversationId)) ?? null
export const approvalForTab = (list: AssistantApproval[], session: string) =>
  list.find(a => a.session === undefined || a.session === session) ?? null
