const CACHE = 'task-v3'
const PRECACHE = ['/', '/index.html']

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  )
})

self.addEventListener('push', e => {
  let data = { title: 'Task', body: '' }
  try { data = e.data?.json() ?? data } catch {}
  e.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icon-192.png',
      badge: '/apple-touch-icon.png',
      tag: data.tag ?? 'task',
      data: { url: data.url ?? '/' },
    })
  )
})

self.addEventListener('notificationclick', e => {
  e.notification.close()
  const target = e.notification.data?.url ?? '/'
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      const existing = list.find(c => c.url.includes(self.location.origin))
      if (existing) return existing.focus().then(c => c.navigate(target))
      return clients.openWindow(target)
    })
  )
})

// Same-origin GETs only. Hashed /assets/* never change: cache-first. Page loads: stale-while-revalidate (the cached
// shell at once, refreshed in the background); with no cached shell yet, network first and after 3 s the fallback.
const NAV_TIMEOUT_MS = 3000
let lastReload = 0

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))])
}

self.addEventListener('fetch', e => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return

  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        if (res.ok) {
          const clone = res.clone()
          caches.open(CACHE).then(c => c.put(req, clone))
        } else if (e.clientId && Date.now() - lastReload > 10000) {
          // A stale shell asked for a chunk that a newer deploy removed. The background refresh has stored the
          // new shell by now, so one reload brings the page and its assets back in step.
          lastReload = Date.now()
          self.clients.get(e.clientId).then(c => c && c.navigate(c.url)).catch(() => {})
        }
        return res
      }))
    )
    return
  }

  if (req.mode === 'navigate') {
    // Stale-while-revalidate: the shell is a 1.6 KB file that points at hashed assets, so a cached copy is
    // shown at once and refreshed in the background (a new deploy appears on the next visit). Waiting for the
    // network first cost a full round trip to a far Cloudflare colo on every open (0.6-0.9 s on a phone).
    // Only a real HTML page is stored as the shell; the put is part of the promise so waitUntil covers it.
    const network = fetch(req).then(res => {
      if (res.ok && !res.redirected && (res.headers.get('content-type') || '').includes('text/html')) {
        const clone = res.clone()
        return caches.open(CACHE).then(c => c.put('/index.html', clone)).then(() => res)
      }
      return res
    })
    e.respondWith(
      caches.match('/index.html').then(hit => {
        if (hit) {
          e.waitUntil(network.catch(() => {}))
          return hit
        }
        // Nothing cached yet (first visit): network, falling back after 3 s as before.
        return withTimeout(network, NAV_TIMEOUT_MS).catch(() => network)
      })
    )
  }
})
