import { useCallback, useEffect, useState } from 'react'
import { api } from './api'
import type { AssistantApproval } from '../types'

// The questions waiting for the owner (each chat has a browser tab of its own, so several can wait at once), looked up
// every `everyMs` while the screen is visible. `forget` drops an answered one at once.
export function useApprovals(everyMs: number, on = true) {
  const [list, setList] = useState<AssistantApproval[]>([])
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
