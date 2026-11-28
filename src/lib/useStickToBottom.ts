import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

// This close to the end, scrolling down counts as being back at the bottom.
const NEAR_BOTTOM = 40

// Keeps a scrolling chat at its newest line. It follows until the owner scrolls up or opens a folded block (their place
// is then kept), and follows again once they scroll back to the bottom, send a prompt, open another chat or the
// scroller is shown again. Returns the ref for the scrolling element; its children are the content that grows.
//   turnKey: changes when the owner sends a prompt or another chat opens
//   content: changes whenever the shown answer does
export function useStickToBottom(turnKey: string, content: unknown) {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const follow = useRef(true)
  const seenKey = useRef(turnKey)
  const ref = useCallback((node: HTMLElement | null) => {
    follow.current = true
    setEl(node)
  }, [])

  // Before paint, so a new line never shows below the fold first.
  useLayoutEffect(() => {
    if (seenKey.current !== turnKey) {
      seenKey.current = turnKey
      follow.current = true
    }
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }, [el, turnKey, content])

  useEffect(() => {
    if (!el) return
    // The direction decides, not the distance alone: a long new block must not count as the owner scrolling away.
    let top = el.scrollTop
    const below = () => el.scrollHeight - el.scrollTop - el.clientHeight
    const onScroll = () => {
      const gap = below()
      if (gap < 2 || (el.scrollTop > top && gap < NEAR_BOTTOM)) follow.current = true
      else if (el.scrollTop < top) follow.current = false
      top = el.scrollTop
    }
    const onClick = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('summary')) follow.current = false
    }
    // A fold that left nothing below (a short chat, or one closed again at the end) keeps following: no scroll event
    // would say so. "toggle" does not bubble, hence the capture.
    const onToggle = () => { if (below() < 2) follow.current = true }
    // Height changes without new data: a card that loaded, the composer growing, a resized window. Children come and go
    // (a queued prompt becomes a turn), so they are watched again when the list changes.
    const sizes = new ResizeObserver(() => { if (follow.current) el.scrollTop = el.scrollHeight })
    const watch = () => {
      sizes.disconnect()
      sizes.observe(el)
      for (const child of el.children) sizes.observe(child)
    }
    watch()
    const rows = new MutationObserver(watch)
    rows.observe(el, { childList: true })
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('click', onClick)
    el.addEventListener('toggle', onToggle, true)
    return () => {
      sizes.disconnect()
      rows.disconnect()
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('click', onClick)
      el.removeEventListener('toggle', onToggle, true)
    }
  }, [el])

  return ref
}
