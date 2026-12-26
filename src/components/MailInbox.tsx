import { useState, useEffect, useCallback, useRef } from 'react'
import { api } from '../lib/api'
import type { MailAccount, MailCategory, MailFolder, MailItem, MailRecipient, MailRule, MailRuleKind, MailThread, MailUnreadCounts } from '../types'
import { notifyError } from '../lib/notify'
import { Empty, Loading } from './Ui'
import { Icon } from './Icons'
import { useSidebarOpen } from '../lib/useSidebarOpen'

type Panel = 'inbox' | 'rules' | 'accounts'

const BUILTIN_LABEL: Record<string, string> = { general: 'Inbox', others: 'Others' }
const RULE_KIND_LABEL: Record<MailRuleKind, string> = { list: 'List', subject: 'Subject', sender: 'Sender' }
const RULE_KIND_HINT: Record<MailRuleKind, string> = {
  list: 'List-ID, e.g. open-telemetry.github.com',
  subject: 'Subject starts with, e.g. [open-telemetry/',
  sender: 'Sender address, e.g. bills@bank.com',
}
// Whether the Folders group in the sidebar is unfolded, per browser.
const FOLDERS_OPEN_KEY = 'kp-mail-folders-open'

// The id inside "<...>" of a List-ID, lower-cased (mail-bridge normListId).
const normListId = (raw?: string | null) => {
  const s = (raw ?? '').trim()
  return (s.match(/<([^>]*)>/)?.[1] ?? s).trim().toLowerCase()
}
// The list rule that files this List-ID (longest pattern wins, as in mail-bridge), if any.
const listRuleFor = (rules: MailRule[], listId: string) =>
  listId ? rules
    .filter(r => r.kind === 'list' && (listId === r.pattern || listId.endsWith('.' + r.pattern)))
    .sort((a, b) => b.pattern.length - a.pattern.length)[0] : undefined

// "Move to…" button with a menu of Inbox, Others and the user folders.
function MoveMenu({ current, folders, onPick, iconSize, className }: {
  current?: MailCategory
  folders: MailFolder[]
  onPick: (to: MailCategory) => void
  iconSize: number
  className: string
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])
  const here = current ?? 'general'
  const targets = [{ id: 'general', name: 'Inbox' }, { id: 'others', name: 'Others' }, ...folders].filter(t => t.id !== here)
  return (
    // Clicks and keys stay here so the row under the menu does not open.
    <div className="mail-move" ref={ref} onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
      <button className={className} onClick={() => setOpen(o => !o)} aria-label="Move to…" title="Move to…" aria-haspopup="menu" aria-expanded={open}>
        <Icon name="archive" size={iconSize} />
      </button>
      {open && (
        <div className="mail-move-menu" role="menu">
          <div className="mail-move-menu-title">Move to</div>
          {targets.map(t => (
            <button key={t.id} role="menuitem" className="mail-move-menu-item" onClick={() => { setOpen(false); onPick(t.id) }}>
              <Icon name={t.id === 'general' ? 'inboxIn' : 'folder'} size={13} />
              <span>{t.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function LanguageIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path strokeLinecap="round" strokeLinejoin="round" d="m10.5 21 5.25-11.25L21 21m-9-3h7.5M3 5.621a48.474 48.474 0 0 1 6-.371m0 0c1.12 0 2.233.038 3.334.114M9 5.25V3m3.334 2.364C11.176 10.658 7.69 15.08 3 17.502m9.334-12.138c.896.061 1.785.147 2.666.257m-4.589 8.495a18.023 18.023 0 0 1-3.827-5.802" />
    </svg>
  )
}

const threadKey = (t: Pick<MailThread, 'account_id' | 'thread_id'>) => `${t.account_id}|${t.thread_id}`

// A thread with new activity moves to the top, so fresh rows lead and any
// older, already-paged-in rows follow.
function mergeThreads(existing: MailThread[], fresh: MailThread[]): MailThread[] {
  const freshKeys = new Set(fresh.map(threadKey))
  return [...fresh, ...existing.filter(t => !freshKeys.has(threadKey(t)))]
}

function threadFromItem(item: MailItem): MailThread {
  return {
    id: item.id,
    account_id: item.account_id,
    thread_id: item.thread_id ?? item.message_id,
    subject: item.subject,
    from_address: item.from_address,
    from_name: item.from_name,
    received_at: item.received_at,
    snippet: item.snippet,
    count: 1,
    unread_count: item.read ? 0 : 1,
    flagged: item.flagged,
    participants: [item.from_name || item.from_address],
  }
}

const formatAddress = (name: string | null | undefined, address: string) => (name ? `${name} <${address}>` : address)
const recipientsOf = (list: MailRecipient[] | null | undefined, kind: MailRecipient['kind']) =>
  (list ?? []).filter(r => r.kind === kind).map(r => formatAddress(r.name, r.address))

function formatDate(iso: string) {
  const d = new Date(iso)
  const now = new Date()
  const diff = now.getTime() - d.getTime()
  if (diff < 24 * 60 * 60 * 1000) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

function buildSrcdoc(html: string, isDark: boolean): string {
  // App dark bg is #0a0a0a. invert(#0a0a0a) = #f5f5f5, so use that as
  // the pre-inversion background so post-inversion matches the app exactly.
  const bg = isDark ? '#f5f5f5' : '#ffffff'
  const darkCss = isDark ? `
  html {
    filter: invert(100%) hue-rotate(180deg);
    background: ${bg};
  }
  img, video, iframe, svg {
    filter: invert(100%) hue-rotate(180deg);
  }` : ''

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<base target="_blank">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' *; img-src https: data: cid:; font-src *;">
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 16px;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    font-size: 14px; line-height: 1.6;
    color: #1a1a1a; background: ${bg};
    word-break: break-word; overflow-wrap: break-word;
  }
  a { color: #0066cc; }
  img { max-width: 100%; height: auto; }
  table { max-width: 100%; }
  pre, code { white-space: pre-wrap; word-break: break-all; }
  ${darkCss}
</style>
</head>
<body>${html}</body>
</html>`
}

// Auto-resize iframe to its content height. The native iframe `load` event
// only fires once EVERY sub-resource is done — including every remote image
// — so for image-heavy marketing emails it can be seconds to minutes before
// a `load`-gated resize handler runs at all, leaving the iframe looking
// truncated (with its own nested scrollbar) the whole time. Instead, start
// tracking as soon as the srcdoc document itself has parsed (independent of
// its images), then keep the height in sync via ResizeObserver plus a
// per-image 'load' listener so each image expands the box the instant it
// resolves, not just whenever the next resize tick happens to notice.
function AutoIframe({ srcdoc }: { srcdoc: string }) {
  const ref = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    const iframe = ref.current
    if (!iframe) return

    let stopped = false
    let timerId: number | undefined
    let observer: ResizeObserver | null = null

    const attach = () => {
      if (stopped) return
      const win = iframe.contentWindow
      const doc = iframe.contentDocument
      // Freshly created/reused iframes start on a placeholder about:blank
      // document before the srcdoc navigation commits — wait for the real
      // one so we don't latch onto (and stop polling for) the wrong doc.
      if (!win || !doc || win.location.href !== 'about:srcdoc' || !doc.body) {
        timerId = window.setTimeout(attach, 50)
        return
      }

      const resize = () => {
        const height = doc.documentElement.scrollHeight
        if (height) iframe.style.height = `${height}px`
      }
      resize()

      observer = new ResizeObserver(resize)
      observer.observe(doc.body)

      for (const img of Array.from(doc.images)) {
        if (!img.complete) {
          img.addEventListener('load', resize, { once: true })
          img.addEventListener('error', resize, { once: true })
        }
      }
    }

    attach()
    return () => {
      stopped = true
      if (timerId) window.clearTimeout(timerId)
      observer?.disconnect()
    }
  }, [srcdoc])

  return (
    <iframe
      ref={ref}
      srcDoc={srcdoc}
      sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin"
      title="Email content"
      style={{ width: '100%', minHeight: '200px', border: 'none', display: 'block' }}
    />
  )
}

interface MailMessageProps {
  msg: MailItem
  isDark: boolean
  expanded: boolean
  onToggle: () => void
  onFlag: (msg: MailItem) => void
  onPatch: (id: string, patch: Partial<MailItem>) => void
}

// One message of a conversation: collapsed to a one-line header, or expanded
// with its body and its own translate controls.
function MailMessage({ msg, isDark, expanded, onToggle, onFlag, onPatch }: MailMessageProps) {
  const [translating, setTranslating] = useState(false)
  const [showTranslated, setShowTranslated] = useState(false)
  const [target, setTarget] = useState<'ko' | 'en'>('ko')
  const [error, setError] = useState<string | null>(null)

  async function handleTranslate(next: 'ko' | 'en') {
    setTarget(next)
    setError(null)
    // Already translated to this language (cached on the message) — just show it.
    if (msg.translated_lang === next && (msg.translated_html || msg.translated_body)) {
      setShowTranslated(true)
      return
    }
    setTranslating(true)
    try {
      const { translated, html, lang } = await api.mail.translate(msg.id, next)
      onPatch(msg.id, { translated_body: translated, translated_html: html, translated_lang: lang })
      setShowTranslated(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Translation failed')
    } finally {
      setTranslating(false)
    }
  }

  const sender = msg.from_name || msg.from_address

  return (
    <div className="mail-thread-msg">
      <div className="mail-thread-msg-head" role="button" tabIndex={0} onClick={onToggle}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle() } }}>
        <span className="mail-thread-msg-from">{sender}</span>
        {!expanded && <span className="mail-thread-msg-snippet">{msg.snippet}</span>}
        {expanded && <span className="mail-thread-msg-snippet" />}
        <span className="mail-thread-msg-date">{expanded ? new Date(msg.received_at).toLocaleString() : formatDate(msg.received_at)}</span>
        <button
          className={`flag-btn${msg.flagged ? ' flag-btn-active' : ''}`}
          onClick={e => { e.stopPropagation(); onFlag(msg) }}
          aria-label={msg.flagged ? 'Unflag' : 'Flag'}
        ><Icon name="star" size={16} /></button>
      </div>
      {expanded && (
        <>
          <dl className="mail-thread-msg-meta">
            <dt>From</dt><dd>{formatAddress(msg.from_name, msg.from_address)}</dd>
            {recipientsOf(msg.to_addresses, 'to').length > 0 && <><dt>To</dt><dd>{recipientsOf(msg.to_addresses, 'to').join(', ')}</dd></>}
            {recipientsOf(msg.to_addresses, 'cc').length > 0 && <><dt>Cc</dt><dd>{recipientsOf(msg.to_addresses, 'cc').join(', ')}</dd></>}
          </dl>
          <div className="mail-thread-msg-actions">
            {showTranslated ? (
              <>
                <button className="translate-btn" onClick={() => handleTranslate(target === 'ko' ? 'en' : 'ko')} disabled={translating}>
                  {translating ? '번역 중…' : target === 'ko' ? 'English로' : '한국어로'}
                </button>
                <button className="translate-btn" onClick={() => setShowTranslated(false)}>원문 보기</button>
              </>
            ) : (
              <button
                className="translate-btn icon-btn"
                onClick={() => handleTranslate(target)}
                disabled={translating || !msg.body}
                aria-label="Translate"
                title="번역"
              >
                <LanguageIcon />
                {translating && '…'}
              </button>
            )}
          </div>
          {error && <div className="mail-translate-error">{error}</div>}
          {showTranslated && msg.translated_html ? (
            <AutoIframe key={`${msg.id}-translated`} srcdoc={buildSrcdoc(msg.translated_html, isDark)} />
          ) : showTranslated && msg.translated_body ? (
            <pre className="mail-detail-plain mail-detail-translated">{msg.translated_body}</pre>
          ) : msg.html_body ? (
            <AutoIframe key={`${msg.id}-original`} srcdoc={buildSrcdoc(msg.html_body, isDark)} />
          ) : msg.body ? (
            <pre className="mail-detail-plain">{msg.body}</pre>
          ) : (
            <div className="mail-empty">(no content)</div>
          )}
        </>
      )}
    </div>
  )
}

interface AddAccountFormProps {
  onAdd: (account: MailAccount) => void
  onCancel: () => void
}

function AddAccountForm({ onAdd, onCancel }: AddAccountFormProps) {
  const [label, setLabel] = useState('')
  const [email, setEmail] = useState('')
  const [host, setHost] = useState('')
  const [port, setPort] = useState('993')
  const [tls, setTls] = useState(true)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    try {
      const acct = await api.mail.addAccount({
        label: label.trim(),
        email: email.trim(),
        host: host.trim(),
        port: parseInt(port) || 993,
        tls,
        username: username.trim(),
        password,
      } as Omit<MailAccount, 'id' | 'last_synced'>)
      onAdd(acct)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <form className="mail-add-form" onSubmit={submit}>
      <h3 className="mail-form-title">Add mail account</h3>
      {error && <p className="mail-error">{error}</p>}
      <div className="mail-form-field">
        <label>Label</label>
        <input type="text" value={label} onChange={e => setLabel(e.target.value)} placeholder="Gmail" required />
      </div>
      <div className="mail-form-field">
        <label>Email address</label>
        <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@gmail.com" required />
      </div>
      <div className="mail-form-field">
        <label>IMAP host</label>
        <input type="text" value={host} onChange={e => setHost(e.target.value)} placeholder="imap.gmail.com" required />
      </div>
      <div className="mail-form-row">
        <div className="mail-form-field">
          <label>Port</label>
          <input type="number" value={port} onChange={e => setPort(e.target.value)} placeholder="993" />
        </div>
        <div className="mail-form-field">
          <label>TLS</label>
          <label className="mail-toggle">
            <input type="checkbox" checked={tls} onChange={e => setTls(e.target.checked)} />
            <span>Enabled</span>
          </label>
        </div>
      </div>
      <div className="mail-form-field">
        <label>Username</label>
        <input type="text" value={username} onChange={e => setUsername(e.target.value)} placeholder="you@gmail.com" required />
      </div>
      <div className="mail-form-field">
        <label>Password / App password</label>
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} required />
      </div>
      <div className="mail-form-actions">
        <button type="submit" className="btn-primary" disabled={loading}>
          {loading ? 'Adding…' : 'Add account'}
        </button>
        <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

interface MailInboxProps {
  isAuth: boolean
  isDark: boolean
  onUnreadCount?: (n: number) => void
  initialMailId?: string | null
}

export function MailInbox({ isAuth, isDark, onUnreadCount, initialMailId }: MailInboxProps) {
  const [panel, setPanel] = useState<Panel>('inbox')
  const [accounts, setAccounts] = useState<MailAccount[]>([])
  const [threads, setThreads] = useState<MailThread[]>([])
  const [loading, setLoading] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [showAddForm, setShowAddForm] = useState(false)
  const [activeAccount, setActiveAccount] = useState<string | null>(null)
  // 'inbox', 'others', 'flagged' or a folder id.
  const [view, setView] = useState<string>('inbox')
  const showFlagged = view === 'flagged'
  // Flagged spans every category; Inbox is general mail only.
  const category = view === 'flagged' ? undefined : view === 'inbox' ? 'general' : view
  const [counts, setCounts] = useState<MailUnreadCounts>({ general: 0, others: 0 })
  const [folders, setFolders] = useState<MailFolder[]>([])
  const [rules, setRules] = useState<MailRule[]>([])
  const [foldersOpen, setFoldersOpen] = useState(() => localStorage.getItem(FOLDERS_OPEN_KEY) !== '0')
  // Inline name editing in the sidebar: a folder being renamed, or a new one (null = not adding).
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [newFolderName, setNewFolderName] = useState<string | null>(null)
  // Both name inputs save on blur only (Enter blurs); Escape sets this first so the blur that follows cancels.
  const nameCancelled = useRef(false)
  // Shown after a move so the sender (or mailing list) can be filed there for good.
  const [moveNotice, setMoveNotice] = useState<{ thread: MailThread; to: MailCategory } | null>(null)
  const [selectedThread, setSelectedThread] = useState<MailThread | null>(null)
  const [messages, setMessages] = useState<MailItem[] | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [sidebarOpen, setSidebarOpen] = useSidebarOpen('task_mail_sidebar')
  const [searchQuery, setSearchQuery] = useState('')
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const loadingMoreRef = useRef(false)
  const threadsLengthRef = useRef(0)
  const sentinelRef = useRef<HTMLDivElement>(null)

  const loadAccounts = useCallback(async () => {
    const accts = await api.mail.getAccounts().catch(() => [])
    setAccounts(accts)
  }, [])

  const loadCounts = useCallback(async () => {
    const c = await api.mail.unreadCounts().catch(() => null)
    if (c) setCounts(c)
  }, [])

  const loadFolders = useCallback(async () => {
    const [f, r] = await Promise.all([api.mail.getFolders().catch(() => null), api.mail.getRules().catch(() => null)])
    if (f) setFolders(f)
    if (r) setRules(r)
  }, [])

  const labelOf = (c?: MailCategory) => BUILTIN_LABEL[c ?? 'general'] ?? folders.find(f => f.id === c)?.name ?? 'Folder'

  const loadThreads = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    loadCounts()
    const rows = await api.mail.getThreads({
      account_id: showFlagged ? undefined : (activeAccount ?? undefined),
      flagged: showFlagged ? true : undefined,
      category,
      limit: 100,
    }).catch(() => [])
    setHasMore(rows.length === 100)
    if (silent) {
      setThreads(prev => mergeThreads(prev, rows))
    } else {
      setThreads(rows)
      setLoading(false)
    }
  }, [activeAccount, showFlagged, category, loadCounts])

  useEffect(() => { threadsLengthRef.current = threads.length }, [threads])

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore) return
    loadingMoreRef.current = true
    setLoadingMore(true)
    const rows = await api.mail.getThreads({
      account_id: showFlagged ? undefined : (activeAccount ?? undefined),
      flagged: showFlagged ? true : undefined,
      category,
      limit: 50,
      offset: threadsLengthRef.current,
    }).catch(() => [])
    setThreads(prev => {
      const seen = new Set(prev.map(threadKey))
      return [...prev, ...rows.filter(t => !seen.has(threadKey(t)))]
    })
    setHasMore(rows.length === 50)
    setLoadingMore(false)
    loadingMoreRef.current = false
  }, [activeAccount, showFlagged, category, hasMore])

  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) loadMore()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [loadMore])

  // Initial load
  useEffect(() => {
    loadAccounts()
    loadThreads()
  }, [loadAccounts, loadThreads])
  useEffect(() => { loadFolders() }, [loadFolders])

  // Starts a background sync and waits for it (polling every 2s, at most
  // 2 min), then reloads. A sync already running is joined; without force,
  // mail-bridge skips it if the last one finished under a minute ago.
  const syncAndReload = useCallback(async (opts?: { account_id?: string; force?: boolean }) => {
    setSyncing(true)
    try {
      let status = await api.mail.sync(opts)
      for (const deadline = Date.now() + 120_000; status.running && Date.now() < deadline;) {
        await new Promise(r => setTimeout(r, 2000))
        status = await api.mail.syncStatus()
      }
    } catch (err) {
      console.error(err)
    }
    await loadThreads(true)
    await loadAccounts()
    setSyncing(false)
  }, [loadThreads, loadAccounts])

  // Auto-sync on tab open (MailInbox mounts each time mail tab is selected)
  useEffect(() => {
    syncAndReload()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Periodic refresh from DB every 3 minutes (picks up background poller results)
  useEffect(() => {
    const id = setInterval(async () => {
      await loadThreads(true)
      await loadAccounts()
    }, 3 * 60 * 1000)
    return () => clearInterval(id)
  }, [loadThreads, loadAccounts])

  const patchThread = useCallback((t: Pick<MailThread, 'account_id' | 'thread_id'>, patch: Partial<MailThread>) => {
    const k = threadKey(t)
    setThreads(prev => prev.map(x => threadKey(x) === k ? { ...x, ...patch } : x))
    setSelectedThread(prev => prev && threadKey(prev) === k ? { ...prev, ...patch } : prev)
  }, [])

  // Opens a conversation: loads every message, expands the newest plus any
  // unread (or the deep-linked one), then marks the whole thread read.
  const openThread = useCallback(async (thread: MailThread, focusId?: string) => {
    setSelectedThread(thread)
    setMessages(null)
    const msgs = await api.mail.getThreadItems(thread.account_id, thread.thread_id).catch(() => [] as MailItem[])
    const open = new Set<string>(msgs.filter(m => !m.read).map(m => m.id))
    const last = msgs[msgs.length - 1]
    if (last) open.add(last.id)
    if (focusId) open.add(focusId)
    setExpanded(open)
    setMessages(msgs.map(m => ({ ...m, read: true })))
    if (msgs.some(m => !m.read)) {
      api.mail.markThreadRead(thread.account_id, thread.thread_id).catch(notifyError)
    }
    patchThread(thread, { unread_count: 0, count: msgs.length || thread.count })
  }, [patchThread])

  // Deep-link: open the conversation containing a specific email (e.g. from push notification)
  useEffect(() => {
    if (!initialMailId || !isAuth) return
    // Remove ?mail param from URL so re-focusing the tab doesn't reopen it
    const url = new URL(window.location.href)
    url.searchParams.delete('mail')
    window.history.replaceState(null, '', url.toString())
    api.mail.getItem(initialMailId).then(item => {
      if (!item) return
      setPanel('inbox')
      openThread(threadFromItem(item), item.id)
    }).catch(() => {})
  }, [initialMailId, isAuth]) // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSync() {
    await syncAndReload({ account_id: activeAccount ?? undefined, force: true })
  }

  async function handleMarkRead(thread: MailThread) {
    if (thread.unread_count === 0) return
    const ok = await api.mail.markThreadRead(thread.account_id, thread.thread_id).then(() => true, e => { notifyError(e); return false })
    if (ok) patchThread(thread, { unread_count: 0 })
  }

  async function handleMarkAllRead() {
    const unread = threads.filter(t => t.unread_count > 0)
    await Promise.all(unread.map(t => api.mail.markThreadRead(t.account_id, t.thread_id).catch(notifyError)))
    setThreads(prev => prev.map(t => ({ ...t, unread_count: 0 })))
  }

  // Moves a conversation to Inbox, Others or a folder; it leaves the current
  // list unless the view is Flagged, which shows all.
  async function handleMoveThread(thread: MailThread, to: MailCategory) {
    const ok = await api.mail.moveThread(thread.account_id, thread.thread_id, to).then(() => true, err => { notifyError(err); return false })
    if (!ok) return
    if (showFlagged) {
      patchThread(thread, { category: to })
    } else {
      const k = threadKey(thread)
      setThreads(prev => prev.filter(x => threadKey(x) !== k))
      setSelectedThread(prev => prev && threadKey(prev) === k ? null : prev)
    }
    loadCounts()
    setMoveNotice({ thread, to })
  }

  // "Always": store a rule (it also moves matching mail already synced), then reload.
  async function handleAddRule(kind: MailRuleKind, pattern: string, to: MailCategory) {
    setMoveNotice(null)
    const r = await api.mail.createRule({ kind, pattern, category: to }).catch(err => { notifyError(err); return null })
    if (!r) return false
    await Promise.all([loadFolders(), loadThreads()])
    return true
  }

  async function handleDeleteRule(id: string) {
    await api.mail.deleteRule(id).catch(notifyError)
    setRules(prev => prev.filter(r => r.id !== id))
  }

  function openView(v: string) {
    setPanel('inbox'); setView(v); setSelectedThread(null)
  }

  function toggleFolders() {
    setFoldersOpen(o => { localStorage.setItem(FOLDERS_OPEN_KEY, o ? '0' : '1'); return !o })
  }

  async function handleCreateFolder() {
    const name = (newFolderName ?? '').trim()
    setNewFolderName(null)
    if (!name) return
    const f = await api.mail.createFolder(name).catch(err => { notifyError(err); return null })
    if (!f) return
    setFolders(prev => [...prev, f])
    loadCounts()
    openView(f.id)
  }

  async function handleRenameFolder() {
    if (!renaming) return
    const { id, name } = renaming
    setRenaming(null)
    const old = folders.find(f => f.id === id)
    if (!name.trim() || name.trim() === old?.name) return
    const f = await api.mail.renameFolder(id, name.trim()).catch(err => { notifyError(err); return null })
    if (f) setFolders(prev => prev.map(x => x.id === id ? f : x))
  }

  async function handleDeleteFolder(f: MailFolder) {
    if (!window.confirm(`Delete the folder "${f.name}"? Its mail goes back to the Inbox and its rules are removed.`)) return
    const ok = await api.mail.deleteFolder(f.id).then(() => true, err => { notifyError(err); return false })
    if (!ok) return
    setFolders(prev => prev.filter(x => x.id !== f.id))
    setRules(prev => prev.filter(r => r.category !== f.id))
    if (view === f.id) openView('inbox')
    else loadThreads(true)
    loadCounts()
  }

  async function handleToggleThreadFlag(thread: MailThread, e?: React.MouseEvent) {
    e?.stopPropagation()
    const { flagged } = await api.mail.toggleThreadFlag(thread.account_id, thread.thread_id)
      .catch(err => { notifyError(err); return { flagged: thread.flagged } })
    patchThread(thread, { flagged })
    // Mirror the server rule: unflag clears every message, flag marks the latest.
    setMessages(prev => prev && selectedThread && threadKey(selectedThread) === threadKey(thread)
      ? prev.map((m, i) => ({ ...m, flagged: flagged && i === prev.length - 1 }))
      : prev)
  }

  async function handleToggleMessageFlag(msg: MailItem) {
    const { flagged } = await api.mail.toggleFlag(msg.id).catch(err => { notifyError(err); return { flagged: msg.flagged } })
    const next = (messages ?? []).map(m => m.id === msg.id ? { ...m, flagged } : m)
    setMessages(next)
    if (selectedThread) patchThread(selectedThread, { flagged: next.some(m => m.flagged) })
  }

  const patchMessage = useCallback((id: string, patch: Partial<MailItem>) => {
    setMessages(prev => prev && prev.map(m => m.id === id ? { ...m, ...patch } : m))
  }, [])

  async function handleDeleteAccount(id: string) {
    await api.mail.removeAccount(id).catch(notifyError)
    setAccounts(prev => prev.filter(a => a.id !== id))
    if (activeAccount === id) setActiveAccount(null)
  }

  function handleThreadClick(thread: MailThread) {
    openThread(thread)
  }

  function toggleExpanded(id: string) {
    setExpanded(prev => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  const unreadCount = threads.reduce((n, t) => n + t.unread_count, 0)

  // Server-side counts keep the sidebar badges right for the view not on screen;
  // refetch when reading changes the visible list. The tab badge counts Inbox only.
  useEffect(() => { loadCounts() }, [loadCounts, unreadCount])
  useEffect(() => {
    onUnreadCount?.(counts.general)
  }, [counts.general, onUnreadCount])

  useEffect(() => {
    if (panel === 'rules') loadFolders()
  }, [panel, loadFolders])

  const folderUnread = folders.reduce((n, f) => n + (counts[f.id] ?? 0), 0)

  useEffect(() => {
    if (!moveNotice) return
    const id = setTimeout(() => setMoveNotice(null), 8000)
    return () => clearTimeout(id)
  }, [moveNotice])

  // Reset search when switching views
  useEffect(() => { setSearchQuery('') }, [panel, view, activeAccount])
  useEffect(() => { setMoveNotice(null) }, [panel, view, activeAccount])

  const q = searchQuery.trim().toLowerCase()
  const displayedThreads = q
    ? threads.filter(t =>
        t.participants?.some(p => p.toLowerCase().includes(q)) ||
        t.from_name?.toLowerCase().includes(q) ||
        t.from_address?.toLowerCase().includes(q) ||
        t.subject?.toLowerCase().includes(q) ||
        t.snippet?.toLowerCase().includes(q)
      )
    : threads

  const showDetail = selectedThread !== null && panel === 'inbox'

  // Keyboard: j/k move the cursor, Enter opens, e marks read, s flags (list view only, not while typing).
  const [cursorKey, setCursorKey] = useState<string | null>(null)
  const keyCtx = useRef({ active: false, list: displayedThreads, cursor: cursorKey, open: handleThreadClick, read: handleMarkRead, flag: handleToggleThreadFlag })
  keyCtx.current = { active: isAuth && panel === 'inbox' && !showDetail, list: displayedThreads, cursor: cursorKey, open: handleThreadClick, read: handleMarkRead, flag: handleToggleThreadFlag }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const c = keyCtx.current
      if (!c.active || e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement | null
      if (t && (/^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(t.tagName) || t.isContentEditable)) return
      if (document.querySelector('.modal-overlay')) return
      const i = c.list.findIndex(m => threadKey(m) === c.cursor)
      const cur = i >= 0 ? c.list[i] : null
      if (e.key === 'j' || e.key === 'k') {
        e.preventDefault()
        const next = c.list[Math.max(0, Math.min(c.list.length - 1, i < 0 ? 0 : i + (e.key === 'j' ? 1 : -1)))]
        if (!next) return
        setCursorKey(threadKey(next))
        document.querySelector(`[data-mail-id="${CSS.escape(threadKey(next))}"]`)?.scrollIntoView({ block: 'nearest' })
      } else if (cur && e.key === 'Enter') { e.preventDefault(); c.open(cur) }
      else if (cur && e.key === 'e') { void c.read(cur) }
      else if (cur && e.key === 's') { void c.flag(cur) }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="split-view">
      {/* Backdrop for mobile sidebar overlay */}
      {sidebarOpen && <div className="sidebar-mobile-backdrop" onClick={() => setSidebarOpen(false)} />}

      {/* Sidebar — in-flow on desktop, overlay on mobile */}
      {sidebarOpen && (
        <div className="split-sidebar">
          <div className="split-sidebar-header">Mail</div>
          <div className="split-nav">
            <button
              className={`split-nav-item${panel === 'inbox' && view === 'inbox' ? ' split-nav-active' : ''}`}
              onClick={() => { setPanel('inbox'); setView('inbox'); setSelectedThread(null) }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859m-19.5.338V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 0 0-2.15-1.588H6.911a2.25 2.25 0 0 0-2.15 1.588L2.35 13.177a2.25 2.25 0 0 0-.1.661Z" />
              </svg>
              Inbox
              {counts.general > 0 && <span className="mail-badge">{counts.general}</span>}
            </button>
            <button
              className={`split-nav-item${panel === 'inbox' && view === 'others' ? ' split-nav-active' : ''}`}
              onClick={() => { setPanel('inbox'); setView('others'); setSelectedThread(null) }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 0 0 3 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 0 0 5.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 0 0 9.568 3Z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 6h.008v.008H6V6Z" />
              </svg>
              Others
              {counts.others > 0 && <span className="mail-badge">{counts.others}</span>}
            </button>
            <button className="split-nav-item" onClick={toggleFolders} aria-expanded={foldersOpen}>
              <Icon name={foldersOpen ? 'chevronDown' : 'chevronRight'} size={13} />
              Folders
              {!foldersOpen && folderUnread > 0 && <span className="mail-badge">{folderUnread}</span>}
            </button>
            {foldersOpen && (
              <div className="mail-folder-group" role="group" aria-label="Folders">
                {folders.map(f => (
                  renaming?.id === f.id ? (
                    <input
                      key={f.id}
                      className="mail-folder-input"
                      autoFocus
                      value={renaming.name}
                      maxLength={40}
                      aria-label="Folder name"
                      onChange={e => setRenaming({ id: f.id, name: e.target.value })}
                      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { nameCancelled.current = true; setRenaming(null) } }}
                      onFocus={() => { nameCancelled.current = false }}
                      onBlur={() => { if (nameCancelled.current) { nameCancelled.current = false; return } handleRenameFolder() }}
                    />
                  ) : (
                    <div key={f.id} className={`mail-folder${panel === 'inbox' && view === f.id ? ' mail-folder-active' : ''}`}>
                      <button
                        className={`split-nav-item mail-nav-sub${panel === 'inbox' && view === f.id ? ' split-nav-active' : ''}`}
                        onClick={() => openView(f.id)}
                      >
                        <Icon name="folder" size={13} />
                        <span className="mail-folder-name">{f.name}</span>
                        {(counts[f.id] ?? 0) > 0 && <span className="mail-badge">{counts[f.id]}</span>}
                      </button>
                      <div className="mail-folder-actions">
                        <button className="icon-btn" onClick={() => setRenaming({ id: f.id, name: f.name })} aria-label={`Rename ${f.name}`} title="Rename">
                          <Icon name="pencil" size={12} />
                        </button>
                        <button className="icon-btn" onClick={() => handleDeleteFolder(f)} aria-label={`Delete ${f.name}`} title="Delete">
                          <Icon name="trash" size={12} />
                        </button>
                      </div>
                    </div>
                  )
                ))}
                {newFolderName !== null ? (
                  <input
                    className="mail-folder-input"
                    autoFocus
                    placeholder="Folder name"
                    value={newFolderName}
                    maxLength={40}
                    aria-label="New folder name"
                    onChange={e => setNewFolderName(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { nameCancelled.current = true; setNewFolderName(null) } }}
                    onFocus={() => { nameCancelled.current = false }}
                    onBlur={() => { if (nameCancelled.current) { nameCancelled.current = false; return } handleCreateFolder() }}
                  />
                ) : (
                  <button className="split-nav-item mail-nav-sub mail-nav-new" onClick={() => setNewFolderName('')}>
                    <Icon name="plus" size={13} />
                    New folder
                  </button>
                )}
              </div>
            )}
            <button
              className={`split-nav-item${showFlagged ? ' split-nav-active' : ''}`}
              onClick={() => { setView('flagged'); setPanel('inbox'); setSelectedThread(null) }}
            >
              <Icon name="flag" size={16} />
              Flagged
            </button>
            <button
              className={`split-nav-item${panel === 'rules' ? ' split-nav-active' : ''}`}
              onClick={() => { setPanel('rules'); setSelectedThread(null) }}
            >
              <Icon name="funnel" size={13} />
              Rules
            </button>
            <button
              className={`split-nav-item${panel === 'accounts' ? ' split-nav-active' : ''}`}
              onClick={() => { setPanel('accounts'); setSelectedThread(null) }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 0 0 2.625.372 9.337 9.337 0 0 0 4.121-.952 4.125 4.125 0 0 0-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 0 1 8.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0 1 11.964-3.07M12 6.375a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0Zm8.25 2.25a2.625 2.625 0 1 1-5.25 0 2.625 2.625 0 0 1 5.25 0Z" />
              </svg>
              Accounts
            </button>
          </div>

          {panel === 'inbox' && accounts.length > 0 && (
            <div className="mail-sidebar-accounts">
              <div style={{ fontFamily: 'var(--kp-font-mono)', fontSize: '10px', color: 'var(--kp-fg-4)', padding: '4px 8px', marginBottom: '4px', letterSpacing: '0.04em', textTransform: 'uppercase' }}>Accounts</div>
              <button
                className={`mail-filter-btn${activeAccount === null ? ' mail-filter-active' : ''}`}
                onClick={() => setActiveAccount(null)}
              >All</button>
              {accounts.map(a => (
                <button
                  key={a.id}
                  className={`mail-filter-btn${activeAccount === a.id ? ' mail-filter-active' : ''}`}
                  onClick={() => setActiveAccount(a.id)}
                >{a.label}</button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* List pane — hidden when detail is open */}
      <div className={`split-main${showDetail ? ' mail-main-hidden' : ''}`}>
        {panel === 'inbox' ? (
          <>
            <div className="split-toolbar">
              <button className="icon-btn" onClick={() => setSidebarOpen(o => !o)} aria-label="Toggle sidebar">
                <Icon name="sidebar" size={16} />
              </button>
              <span className="split-toolbar-title">
                {showFlagged ? 'Flagged' : view !== 'inbox' ? labelOf(view) : activeAccount ? accounts.find(a => a.id === activeAccount)?.label : 'Inbox'}
              </span>
              {!showFlagged && unreadCount > 0 && (
                <span style={{ fontFamily: 'var(--kp-font-mono)', fontSize: '11px', color: 'var(--kp-fg-4)' }}>{unreadCount} unread</span>
              )}
              <div style={{ flex: 1 }} />
              {!showFlagged && unreadCount > 0 && (
                <button className="btn-ghost btn-sm" onClick={handleMarkAllRead} title="Mark all as read">
                  Mark all read
                </button>
              )}
              <button className="icon-btn" onClick={handleSync} disabled={syncing} aria-label="Sync">
                <Icon name="refresh" size={16} style={{ animation: syncing ? 'mail-spin 1s linear infinite' : undefined }} />
              </button>
            </div>

            {moveNotice && (
              <div className="mail-move-notice" role="status">
                <span>Moved to {labelOf(moveNotice.to)}.</span>
                {(() => {
                  const { thread, to } = moveNotice
                  const listId = normListId(thread.list_id)
                  // A list rule beats a sender rule, so the sender offer is left out when one files this list.
                  const listRuled = !!listRuleFor(rules, listId)
                  return (
                    <>
                      {listId && (
                        <button className="btn-ghost btn-sm" onClick={() => handleAddRule('list', listId, to)}>
                          Always move list {listId}
                        </button>
                      )}
                      {!listRuled && thread.from_address.includes('@') && (
                        <button className="btn-ghost btn-sm" onClick={() => handleAddRule('sender', thread.from_address, to)}>
                          Always move mail from {thread.from_address}
                        </button>
                      )}
                    </>
                  )
                })()}
                <div style={{ flex: 1 }} />
                <button className="icon-btn" onClick={() => setMoveNotice(null)} aria-label="Dismiss"><Icon name="close" size={14} /></button>
              </div>
            )}

            <div className="mail-search-bar">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" style={{ flexShrink: 0, color: 'var(--kp-fg-4)' }}>
                <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
              </svg>
              <input
                className="mail-search-input"
                type="search"
                placeholder="Search"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button className="mail-search-clear icon-btn" onClick={() => setSearchQuery('')} aria-label="Clear search">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>

            {loading ? (
              <div className="mail-empty"><Loading /></div>
            ) : threads.length === 0 ? (
              <div className="mail-empty">
                {accounts.length === 0 ? (
                  <Empty
                    icon="mail"
                    title="No mail accounts yet"
                    hint="Connect an IMAP account to read your mail here."
                    action={{ label: 'Add account', onClick: () => { setPanel('accounts'); setSelectedThread(null) } }}
                  />
                ) : (
                  <Empty
                    icon="mail"
                    title="Nothing here yet"
                    hint="New mail shows up after a sync."
                    action={{ label: syncing ? 'Syncing…' : 'Sync now', onClick: handleSync, disabled: syncing }}
                  />
                )}
              </div>
            ) : displayedThreads.length === 0 ? (
              <div className="mail-empty"><Empty compact icon="search" title={`No results for "${searchQuery}"`} /></div>
            ) : (
              <div className="mail-list">
                {displayedThreads.map(t => {
                  const k = threadKey(t)
                  const unread = t.unread_count > 0
                  return (
                  <div
                    key={k}
                    role="button"
                    tabIndex={0}
                    className={`mail-item${unread ? ' mail-item-unread' : ''}${selectedThread && threadKey(selectedThread) === k ? ' mail-item-selected' : ''}${cursorKey === k ? ' mail-item-cursor' : ''}`}
                    data-mail-id={k}
                    onClick={() => handleThreadClick(t)}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') handleThreadClick(t) }}
                  >
                    <div className="mail-item-header">
                      <span className="mail-item-from">{t.participants?.length ? t.participants.join(', ') : (t.from_name || t.from_address)}</span>
                      {t.count > 1 && <span className="mail-count">{t.count}</span>}
                      <span className="mail-item-date">{formatDate(t.received_at)}</span>
                      {unread && (
                        <button
                          className="mail-item-read-btn"
                          onClick={e => { e.stopPropagation(); handleMarkRead(t) }}
                          aria-label="Mark as read"
                          title="Mark as read"
                        >
                          <Icon name="check" size={14} />
                        </button>
                      )}
                      <MoveMenu
                        className="mail-item-read-btn"
                        current={t.category}
                        folders={folders}
                        iconSize={14}
                        onPick={to => handleMoveThread(t, to)}
                      />
                      <button
                        className={`flag-btn${t.flagged ? ' flag-btn-active' : ''}`}
                        onClick={e => handleToggleThreadFlag(t, e)}
                        aria-label={t.flagged ? 'Unflag' : 'Flag'}
                      ><Icon name="star" size={16} /></button>
                    </div>
                    <div className="mail-item-subject">{t.subject}</div>
                    {t.snippet && <div className="mail-item-snippet">{t.snippet}</div>}
                  </div>
                  )
                })}
                {!searchQuery && hasMore && <div ref={sentinelRef} style={{ height: 1 }} />}
                {loadingMore && <div className="mail-empty" style={{ padding: '12px', fontSize: 'var(--kp-text-xs)', color: 'var(--kp-fg-4)' }}>Loading more…</div>}
              </div>
            )}
          </>
        ) : panel === 'rules' ? (
          <div className="mail-accounts-panel">
            <div className="split-toolbar">
              <button className="icon-btn" onClick={() => setSidebarOpen(o => !o)} aria-label="Toggle sidebar">
                <Icon name="sidebar" size={16} />
              </button>
              <span className="split-toolbar-title">Rules</span>
            </div>
            <MailRules folders={folders} rules={rules} onAdd={handleAddRule} onDelete={handleDeleteRule} />
          </div>
        ) : (
          <div className="mail-accounts-panel">
            <div className="split-toolbar">
              <button className="icon-btn" onClick={() => setSidebarOpen(o => !o)} aria-label="Toggle sidebar">
                <Icon name="sidebar" size={16} />
              </button>
              <span className="split-toolbar-title">Mail accounts</span>
              <div style={{ flex: 1 }} />
              {!showAddForm && (
                <button className="btn-ghost btn-sm" onClick={() => setShowAddForm(true)}>
                  + Add account
                </button>
              )}
            </div>

            {showAddForm && (
              <AddAccountForm
                onAdd={acct => { setAccounts(prev => [...prev, acct]); setShowAddForm(false) }}
                onCancel={() => setShowAddForm(false)}
              />
            )}

            {accounts.length === 0 && !showAddForm ? (
              <div className="mail-empty">No accounts configured.</div>
            ) : (
              <div className="mail-account-list">
                {accounts.map(a => (
                  <div key={a.id} className="mail-account-row">
                    <div className="mail-account-info">
                      <span className="mail-account-label">{a.label}</span>
                      <span className="mail-account-email">{a.email}</span>
                      <span className="mail-account-meta">{a.host}:{a.port} · {a.tls ? 'TLS' : 'plain'}</span>
                      {a.last_synced && (
                        <span className="mail-account-meta">Last synced {formatDate(a.last_synced)}</span>
                      )}
                    </div>
                    <button
                      className="icon-btn mail-account-delete"
                      onClick={() => handleDeleteAccount(a.id)}
                      aria-label={`Remove ${a.label}`}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Full-width detail pane — replaces list when open */}
      {showDetail && selectedThread && (
        <div className="mail-detail">
          <div className="mail-detail-header">
            <button className="icon-btn" onClick={() => setSelectedThread(null)} aria-label="Back to inbox">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18" />
              </svg>
            </button>
            <h3 className="mail-detail-subject">{selectedThread.subject}</h3>
            {selectedThread.count > 1 && <span className="mail-count">{selectedThread.count}</span>}
            <MoveMenu
              className="icon-btn"
              current={selectedThread.category}
              folders={folders}
              iconSize={16}
              onPick={to => handleMoveThread(selectedThread, to)}
            />
            <button
              className={`flag-btn${selectedThread.flagged ? ' flag-btn-active' : ''}`}
              onClick={e => handleToggleThreadFlag(selectedThread, e)}
              aria-label={selectedThread.flagged ? 'Unflag' : 'Flag'}
            >★</button>
          </div>
          <div className="mail-detail-body">
            {messages === null ? (
              <div className="mail-empty"><Loading /></div>
            ) : messages.length === 0 ? (
              <div className="mail-empty">(no content)</div>
            ) : (
              messages.map(m => (
                <MailMessage
                  key={m.id}
                  msg={m}
                  isDark={isDark}
                  expanded={expanded.has(m.id)}
                  onToggle={() => toggleExpanded(m.id)}
                  onFlag={handleToggleMessageFlag}
                  onPatch={patchMessage}
                />
              ))
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// Rules panel: every rule grouped by where it files mail, and a form to add one.
function MailRules({ folders, rules, onAdd, onDelete }: {
  folders: MailFolder[]
  rules: MailRule[]
  onAdd: (kind: MailRuleKind, pattern: string, to: MailCategory) => Promise<boolean>
  onDelete: (id: string) => void
}) {
  const [kind, setKind] = useState<MailRuleKind>('list')
  const [pattern, setPattern] = useState('')
  const [to, setTo] = useState<MailCategory>('')
  const targets = [...folders, { id: 'others', name: 'Others' }, { id: 'general', name: 'Inbox' }]
  const target = to || targets[0].id
  const groups = targets
    .map(t => ({ ...t, rules: rules.filter(r => r.category === t.id) }))
    .filter(g => g.rules.length > 0)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!pattern.trim()) return
    if (await onAdd(kind, pattern.trim(), target)) setPattern('')
  }

  return (
    <div className="mail-rules">
      <form className="mail-rule-form" onSubmit={submit}>
        <select className="mail-rule-select" value={kind} onChange={e => setKind(e.target.value as MailRuleKind)} aria-label="Rule type">
          {(Object.keys(RULE_KIND_LABEL) as MailRuleKind[]).map(k => <option key={k} value={k}>{RULE_KIND_LABEL[k]}</option>)}
        </select>
        <input
          className="mail-rule-input"
          value={pattern}
          onChange={e => setPattern(e.target.value)}
          placeholder={RULE_KIND_HINT[kind]}
          aria-label="Pattern"
          maxLength={300}
        />
        <select className="mail-rule-select" value={target} onChange={e => setTo(e.target.value)} aria-label="Move to">
          {targets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <button type="submit" className="btn-ghost btn-sm" disabled={!pattern.trim()}>Add rule</button>
      </form>
      <div className="mail-rule-note">List and subject rules win over sender rules. A new rule also moves mail already here.</div>
      {groups.length === 0 ? (
        <div className="mail-empty">No rules yet.</div>
      ) : groups.map(g => (
        <div key={g.id} className="mail-rule-group">
          <div className="mail-rule-group-title">
            <Icon name={g.id === 'general' ? 'inboxIn' : 'folder'} size={12} />
            {g.name}
          </div>
          {g.rules.map(r => (
            <div key={r.id} className="mail-account-row">
              <div className="mail-account-info">
                <span className="mail-account-email">{r.pattern}</span>
                <span className="mail-account-meta">{RULE_KIND_LABEL[r.kind]}</span>
              </div>
              <button
                className="icon-btn mail-account-delete"
                onClick={() => onDelete(r.id)}
                aria-label={`Remove rule ${r.pattern}`}
              ><Icon name="close" size={14} /></button>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
