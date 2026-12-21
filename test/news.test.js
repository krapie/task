import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getNews, repeatsTitle, parseFeed, sanitizeHtml, plainText, decodeEntities, FEEDS, SOURCES, CATEGORIES } from '../server/news.js'

test('parses an Atom entry with single-quoted attributes (the GeekNews shape)', () => {
  const xml = `<feed><entry><title>Show GN: a &amp; b</title><link rel='alternate' href='https://news.hada.io/topic?id=1'/>
    <published>2026-12-21T01:00:00+09:00</published><author><name>xguru</name></author>
    <content type='html'><![CDATA[<ul><li>one</li></ul>]]></content></entry></feed>`
  const [it] = parseFeed(xml)
  assert.equal(it.title, 'Show GN: a & b')
  assert.equal(it.link, 'https://news.hada.io/topic?id=1')
  assert.equal(it.published, '2026-12-20T16:00:00.000Z')
  assert.equal(it.author, 'xguru')
  assert.equal(it.html, '<ul><li>one</li></ul>')
})

test('parses an RSS item with CDATA, dc:creator and content:encoded', () => {
  const xml = `<rss><channel><title>x</title><item><title><![CDATA[‘집 팔아 ETF’ 금감원장]]></title>
    <link>https://www.chosun.com/economy/a/</link><dc:creator><![CDATA[이준우 기자]]></dc:creator><description></description>
    <pubDate>Mon, 21 Dec 2026 08:19:21 +0000</pubDate><content:encoded><![CDATA[<img src="x.jpg"/><p>본문</p>]]></content:encoded></item></channel></rss>`
  const [it] = parseFeed(xml)
  assert.equal(it.title, '‘집 팔아 ETF’ 금감원장')
  assert.equal(it.link, 'https://www.chosun.com/economy/a/')
  assert.equal(it.author, '이준우 기자')
  assert.equal(it.published, '2026-12-21T08:19:21.000Z')
  assert.equal(it.html, '<img src="x.jpg"/><p>본문</p>')
})

test('an entity-encoded description counts as markup, and the channel title is not an item', () => {
  const xml = `<rss><channel><title>Channel</title><item><title>T</title><link>https://e.test/1</link>
    <description>&lt;p&gt;Hi &amp;amp; bye&lt;/p&gt;</description></item></channel></rss>`
  const items = parseFeed(xml)
  assert.equal(items.length, 1)
  assert.equal(items[0].html, '<p>Hi &amp; bye</p>')
})

test('items without a title or an http(s) link are dropped', () => {
  const xml = `<rss><channel><item><title>No link</title></item><item><title>Bad</title><link>javascript:alert(1)</link></item>
    <item><title></title><link>https://e.test/2</link></item></channel></rss>`
  assert.deepEqual(parseFeed(xml), [])
})

test('an unparseable date becomes an empty string, not Invalid Date', () => {
  const [it] = parseFeed('<rss><item><title>T</title><link>https://e.test/1</link><pubDate>soon</pubDate></item></rss>')
  assert.equal(it.published, '')
})

test('sanitizeHtml keeps the allowlist and drops everything that can run', () => {
  const dirty = '<p onclick="x()">a<script>alert(1)</script><b>b</b></p><img src=x onerror=alert(1)><iframe src="//e"></iframe>' +
    '<a href="javascript:alert(1)">bad</a><a href="https://ok.test/?a=1&amp;b=2" onmouseover="x()">good</a><!-- c --><style>p{}</style>'
  const out = sanitizeHtml(dirty)
  assert.equal(out, '<p>a<b>b</b></p><a>bad</a><a href="https://ok.test/?a=1&b=2" target="_blank" rel="noopener noreferrer">good</a>')
  assert.ok(!/script|onerror|onclick|javascript|iframe|style/i.test(out))
})

test('sanitizeHtml escapes a stray angle bracket instead of opening a tag', () => {
  assert.equal(sanitizeHtml('1 < 2 and <3'), '1 &lt; 2 and &lt;3')
  // A tag split around another tag must not be reassembled into a script tag.
  const split = sanitizeHtml('<scr<script>ipt>alert(1)</scr</script>ipt>')
  assert.ok(!split.includes('<'), split)
})

test('plainText strips markup, folds whitespace and cuts long text', () => {
  assert.equal(plainText('<p>Hello&nbsp;<b>world</b></p>\n\n<img src=x> done'), 'Hello world done')
  const long = plainText('<p>' + 'word '.repeat(200) + '</p>', 50)
  assert.ok(long.length <= 51 && long.endsWith('…'))
})

test('decodeEntities handles numeric forms and does not double-decode', () => {
  assert.equal(decodeEntities('&#x1F600; &#39;a&#39; &amp;lt;'), '😀 \'a\' &lt;')
  assert.equal(decodeEntities('&#99999999999;'), '')
})

test('the registry is consistent: every feed names a known source and category', () => {
  const sources = new Set(SOURCES.map((s) => s.id))
  const cats = new Set(CATEGORIES.map((c) => c.id))
  for (const f of FEEDS) {
    assert.ok(sources.has(f.source), f.url)
    assert.ok(cats.has(f.category), f.url)
  }
  assert.equal(new Set(FEEDS.map((f) => f.url)).size, FEEDS.length)
  for (const s of SOURCES) assert.ok(FEEDS.some((f) => f.source === s.id), s.id)
})

test('a preview that only repeats the headline and the publisher is dropped', () => {
  const cnn = { name: 'CNN' }
  assert.equal(repeatsTitle('Pope Leo makes a call CNN', 'Pope Leo makes a call', cnn), true)
  assert.equal(repeatsTitle('Pope Leo makes a call. He said more.', 'Pope Leo makes a call', cnn), false)
})

test('a story in two feeds has one category, whatever the filter (fake fetch)', async () => {
  const rss = (...links) => `<rss><channel>${links.map((l, i) => `<item><title>Story ${l}</title><link>https://e.test/${l}</link><pubDate>Mon, 21 Dec 2026 0${i}:00:00 +0000</pubDate></item>`).join('')}</channel></rss>`
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).includes('mk.co.kr/rss/50200011')) return new Response(rss('both', 'fin-only'))
    if (String(url).includes('mk.co.kr/rss/40300001')) return new Response(rss('both', 'kor-only'))
    return new Response('no', { status: 404 })
  }
  try {
    const all = (await getNews({ source: 'mk' })).items
    assert.equal(all.find((i) => i.link.endsWith('/both')).category, 'finance')
    const korea = (await getNews({ category: 'korea' })).items.map((i) => i.link.split('/').pop())
    assert.deepEqual(korea, ['kor-only'])
    const finance = (await getNews({ category: 'finance' })).items.map((i) => i.link.split('/').pop()).sort()
    assert.deepEqual(finance, ['both', 'fin-only'])
  } finally {
    globalThis.fetch = realFetch
  }
})
