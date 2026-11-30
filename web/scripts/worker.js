/* CACHE and SHELL are inserted by the production build. */
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL.map(path =>
    new Request(path, { cache: 'reload', credentials: 'omit' })
  ))))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('daymote-shell-') && key !== CACHE) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search) return
  const path = request.mode === 'navigate' && url.pathname === '/' ? '/index.html' : url.pathname
  if (!SHELL.includes(path)) return
  event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(path)) ?? fetch(request)))
})
