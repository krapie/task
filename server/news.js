// News — several RSS/Atom sources behind one cached, merged list.
//
// Every feed has its own cache entry, retry pause and in-flight fetch, so one slow or dead publisher never
// delays or breaks the others. A cached feed is always served at once; an expired one refreshes in the
// background (stale-while-revalidate). Only the very first request for a feed waits for it.

const UA = 'Mozilla/5.0 (compatible; task-app/1.0)'
const TTL_MS = 5 * 60 * 1000
const RETRY_MS = 60 * 1000
const TIMEOUT_MS = 5000
const MAX_PER_FEED = 30
const MAX_PER_SOURCE = 40
const PREVIEW_TEXT_CHARS = 300

export const CATEGORIES = [
  { id: 'korea', name: 'Korea' },
  { id: 'finance', name: 'Finance' },
  { id: 'tech', name: 'Tech' },
  { id: 'world', name: 'World' },
]

// Add a publisher here and nowhere else. `rich` keeps the feed's own HTML (a small allowlist of tags);
// every other source is reduced to plain text, because its markup is not ours to trust.
export const SOURCES = [
  { id: 'geeknews', name: 'GeekNews', rich: true },
  { id: 'mk', name: '매일경제' },
  { id: 'chosun', name: '조선일보' },
  { id: 'bloomberg', name: 'Bloomberg' },
  { id: 'cnn', name: 'CNN' },
  { id: 'cnbc', name: 'CNBC' },
  { id: 'techcrunch', name: 'TechCrunch' },
]

const CHOSUN = (c) => `https://www.chosun.com/arc/outboundfeeds/rss/category/${c}/?outputType=xml`
// Listed in priority order: when one article is in two feeds, the first feed's category wins.
export const FEEDS = [
  { source: 'geeknews', category: 'tech', url: 'https://feeds.feedburner.com/geeknews-feed' }, // news.hada.io/rss/news answers 302 to this
  { source: 'mk', category: 'finance', url: 'https://www.mk.co.kr/rss/50200011/' }, // 증권
  { source: 'mk', category: 'finance', url: 'https://www.mk.co.kr/rss/30100041/' }, // 경제
  { source: 'mk', category: 'korea', url: 'https://www.mk.co.kr/rss/40300001/' }, // 전체뉴스
  { source: 'chosun', category: 'finance', url: CHOSUN('economy') },
  { source: 'chosun', category: 'korea', url: CHOSUN('politics') },
  { source: 'chosun', category: 'korea', url: CHOSUN('national') },
  { source: 'chosun', category: 'world', url: CHOSUN('international') },
  { source: 'bloomberg', category: 'finance', url: 'https://feeds.bloomberg.com/markets/news.rss' },
  { source: 'bloomberg', category: 'finance', url: 'https://feeds.bloomberg.com/business/news.rss' },
  { source: 'bloomberg', category: 'tech', url: 'https://feeds.bloomberg.com/technology/news.rss' },
  { source: 'cnbc', category: 'finance', url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html' }, // Top news (markets, economy)
  { source: 'techcrunch', category: 'tech', url: 'https://techcrunch.com/feed/' },
  // CNN's own RSS stopped in 2023 (its newest entry is April 2023), so CNN comes through Google News.
  { source: 'cnn', category: 'world', url: 'https://news.google.com/rss/search?q=site:cnn.com+when:1d&hl=en-US&gl=US&ceid=US:en' },
]

const sourceById = new Map(SOURCES.map((s) => [s.id, s]))

// ── Parsing ────────────────────────────────────────────────────────────────

export function decodeEntities(s) {
  return s
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => safeCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => safeCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
}

function safeCodePoint(n) {
  try { return String.fromCodePoint(n) } catch { return '' }
}

function unwrap(s) {
  const t = s.trim()
  const m = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(t)
  return m ? m[1] : t
}

// The text of the first <name>…</name> in a block. A CDATA body is returned as is; a plain body is
// returned still entity-encoded, so the caller decides whether it is text or markup.
function inner(block, name) {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block)
  return m ? { raw: m[1], cdata: /^\s*<!\[CDATA\[/.test(m[1]) } : null
}

function textOf(block, name) {
  const f = inner(block, name)
  if (!f) return ''
  const v = unwrap(f.raw)
  return (f.cdata ? v : decodeEntities(v)).trim()
}

// A body that is HTML: CDATA already holds markup, a plain body holds entity-encoded markup.
function htmlOf(block, name) {
  const f = inner(block, name)
  if (!f) return ''
  const v = unwrap(f.raw)
  return (f.cdata ? v : decodeEntities(v)).trim()
}

function linkOf(block) {
  // Atom: <link rel="alternate" href="…"/> (either quote style); RSS: <link>…</link>.
  let atomAny = ''
  for (const m of block.matchAll(/<link\b([^>]*?)\/?>/gi)) {
    const href = /href\s*=\s*["']([^"']*)["']/i.exec(m[1])?.[1]
    if (!href) continue
    const rel = /rel\s*=\s*["']([^"']*)["']/i.exec(m[1])?.[1]
    if (!rel || rel === 'alternate') return decodeEntities(href)
    atomAny ||= decodeEntities(href)
  }
  return textOf(block, 'link') || atomAny || textOf(block, 'guid')
}

function dateOf(block) {
  const raw = textOf(block, 'pubDate') || textOf(block, 'published') || textOf(block, 'updated') || textOf(block, 'dc:date')
  const t = raw ? new Date(raw).getTime() : NaN
  return Number.isNaN(t) ? '' : new Date(t).toISOString()
}

function authorOf(block) {
  const a = textOf(block, 'dc:creator')
  if (a) return a
  const atom = inner(block, 'author')
  return atom ? (textOf(atom.raw, 'name') || decodeEntities(unwrap(atom.raw)).trim()) : ''
}

// Atom and RSS 2.0 into one shape. `html` is the raw body markup; the caller sanitizes it.
export function parseFeed(xml) {
  const items = []
  for (const m of xml.matchAll(/<(entry|item)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)) {
    const b = m[2]
    const title = textOf(b, 'title')
    const link = linkOf(b)
    if (!title || !/^https?:\/\//i.test(link)) continue
    const html = htmlOf(b, 'content:encoded') || htmlOf(b, 'content') || htmlOf(b, 'description') || htmlOf(b, 'summary')
    items.push({ title, link, published: dateOf(b), author: authorOf(b), html })
  }
  return items
}

// ── Sanitizing ─────────────────────────────────────────────────────────────

const ALLOWED_TAGS = new Set(['p', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'code', 'pre', 'br', 'blockquote', 'h3', 'h4', 'a'])
const escapeText = (s) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAll = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// Rebuild markup from a small allowlist: no attributes except an http(s) href on <a>, no script or style
// content, no comments. Text segments keep their entities and have any stray angle bracket escaped.
export function sanitizeHtml(html) {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|object|embed|svg|noscript)\b[\s\S]*?<\/\1\s*>/gi, '')
  let out = ''
  let last = 0
  for (const m of cleaned.matchAll(/<(\/?)([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
    out += escapeText(cleaned.slice(last, m.index))
    last = m.index + m[0].length
    const name = m[2].toLowerCase()
    if (!ALLOWED_TAGS.has(name)) continue
    if (m[1]) { out += `</${name}>`; continue }
    if (name === 'a') {
      const href = /href\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[3])
      const url = decodeEntities(href?.[1] ?? href?.[2] ?? '')
      out += /^https?:\/\//i.test(url) ? `<a href="${url.replace(/"/g, '&quot;')}" target="_blank" rel="noopener noreferrer">` : '<a>'
    } else {
      out += `<${name}>`
    }
  }
  out += escapeText(cleaned.slice(last))
  return out.trim()
}

// Tags gone, entities decoded, whitespace folded, then cut at a word boundary where there is one.
export function plainText(html, max = PREVIEW_TEXT_CHARS) {
  const text = decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<[^>]*>/g, ' '),
  ).replace(/\s+/g, ' ').trim()
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const sp = cut.lastIndexOf(' ')
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}…`
}

// Google News appends " - CNN" to every headline.
function cleanTitle(title, source) {
  const suffix = ` - ${source.name}`
  return title.endsWith(suffix) ? title.slice(0, -suffix.length) : title
}

// Google News describes a story with its own headline and the publisher's name: nothing worth a preview.
export function repeatsTitle(text, title, source) {
  return text.replace(title, '').replace(source.name, '').trim() === ''
}

function normalize(feed, raw) {
  const source = sourceById.get(feed.source)
  // Previews are rendered as HTML by the client, so plain text is escaped back into valid markup.
  const title = cleanTitle(raw.title, source)
  const text = source.rich ? '' : plainText(raw.html)
  const preview = source.rich ? sanitizeHtml(raw.html) : (repeatsTitle(text, title, source) ? '' : escapeAll(text))
  return {
    title,
    link: raw.link,
    published: raw.published,
    author: raw.author || source.name,
    source: source.name,
    source_id: source.id,
    category: feed.category,
    preview: preview || null,
  }
}

// ── Cache ──────────────────────────────────────────────────────────────────

// url → { items, at, retryAt, inflight, error }
const state = new Map(FEEDS.map((f) => [f.url, { items: null, at: 0, retryAt: 0, inflight: null, error: null }]))

function refresh(feed) {
  const st = state.get(feed.url)
  st.inflight ??= (async () => {
    try {
      const r = await fetch(feed.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!r.ok) throw new Error(`status ${r.status}`)
      const items = parseFeed(await r.text()).slice(0, MAX_PER_FEED).map((it) => normalize(feed, it))
      if (items.length === 0) throw new Error('no entries')
      st.items = items
      st.at = Date.now()
      st.error = null
    } catch (e) {
      st.retryAt = Date.now() + RETRY_MS
      st.error = e.message
      throw e
    }
  })().finally(() => { st.inflight = null })
  return st.inflight
}

function selected({ source, category } = {}) {
  return FEEDS.filter((f) => (!source || f.source === source) && (!category || f.category === category))
}

// Serve what is cached, refresh what is expired, and wait only for feeds that have never loaded.
async function ensure(feeds) {
  const now = Date.now()
  const cold = []
  for (const f of feeds) {
    const st = state.get(f.url)
    if (st.items) {
      if (now - st.at >= TTL_MS && now >= st.retryAt) refresh(f).catch((e) => console.error(`news refresh ${f.url}: ${e.message}`))
    } else if (now >= st.retryAt || st.inflight) {
      cold.push(refresh(f))
    }
  }
  if (cold.length) await Promise.allSettled(cold)
}

export function warmNews() {
  for (const f of FEEDS) refresh(f).catch((e) => console.error(`news warm ${f.url}: ${e.message}`))
}

// Merged, de-duplicated by link, newest first. A story that is in several feeds belongs to the first feed in
// FEEDS order, and that is decided over all feeds, not only the selected ones: so `category=korea` never lists
// a story that the unfiltered list files under finance, and the counts of the News tab and the Overview agree.
// perSource caps each publisher before the merge, so one busy source cannot fill a short list.
export async function getNews({ source, category, perSource, limit } = {}) {
  const feeds = selected({ source, category })
  await ensure(feeds)
  const wanted = new Set(feeds.map((f) => f.url))
  const seen = new Set()
  const bySource = new Map()
  for (const f of FEEDS) {
    for (const it of state.get(f.url).items ?? []) {
      if (seen.has(it.link)) continue
      seen.add(it.link)
      if (!wanted.has(f.url)) continue
      if (!bySource.has(f.source)) bySource.set(f.source, [])
      bySource.get(f.source).push(it)
    }
  }
  const time = (it) => (it.published ? new Date(it.published).getTime() : 0)
  const cap = perSource ?? MAX_PER_SOURCE
  let all = []
  for (const list of bySource.values()) all.push(...list.sort((a, b) => time(b) - time(a)).slice(0, cap))
  all.sort((a, b) => time(b) - time(a))
  if (limit) all = all.slice(0, limit)
  return { items: all, loaded: feeds.some((f) => state.get(f.url).items) }
}

export function newsSources() {
  return SOURCES.map((s) => {
    const feeds = FEEDS.filter((f) => f.source === s.id)
    const sts = feeds.map((f) => state.get(f.url))
    return {
      id: s.id,
      name: s.name,
      categories: [...new Set(feeds.map((f) => f.category))],
      ok: sts.some((st) => st.items),
      error: sts.every((st) => !st.items) ? (sts.find((st) => st.error)?.error ?? null) : null,
    }
  })
}
