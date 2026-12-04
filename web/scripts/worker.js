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

// A hard reload bypasses the worker for that document, and activation does not run again.
// The window asks the already active worker to claim it, so playback recovers without a reload.
self.addEventListener('message', event => {
  if (event.data?.kind !== 'daymote-claim' || event.source?.type !== 'window') return
  event.waitUntil(self.clients.claim().catch(() => undefined))
})

// Native players cannot attach the required CSRF header. Ask the exact requesting
// window to authorize each range. Credentials exist only for this fetch.
const originalPath = /^\/api\/v1\/memories\/[0-9a-f-]{36}\/assets\/[0-9a-f-]{36}\/content$/

function playerGrant(client, path) {
  return new Promise(resolve => {
    const channel = new MessageChannel()
    const finish = data => {
      clearTimeout(timer)
      channel.port1.close()
      resolve(data)
    }
    const timer = setTimeout(() => finish(null), 2000)
    channel.port1.onmessage = event => finish(event.data)
    try { client.postMessage({ kind: 'daymote-player-grant', path }, [channel.port2]) }
    catch { finish(null) }
  })
}

async function playerResponse(event, url) {
  const denied = () => new Response(null, { status: 403, headers: { 'Cache-Control': 'no-store' } })
  const client = event.clientId && await self.clients.get(event.clientId)
  if (!client || client.type !== 'window') return denied()
  const grant = await playerGrant(client, url.pathname)
  if (!grant || typeof grant.csrf !== 'string' || !/^[0-9a-f]{64}$/.test(grant.csrf)
    || typeof grant.generation !== 'string' || event.request.signal.aborted) return denied()
  const headers = new Headers({ 'X-CSRF-Token': grant.csrf })
  for (const name of ['Range', 'If-Range']) {
    const value = event.request.headers.get(name)
    if (value) headers.set(name, value)
  }
  const response = await fetch(url, { method: event.request.method, headers, credentials: 'same-origin',
    cache: 'no-store', redirect: 'error', signal: event.request.signal })
  if (response.status === 401 || response.status === 403) {
    client.postMessage({ kind: 'daymote-player-auth-failed', path: url.pathname, generation: grant.generation })
  }
  return response
}

self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (url.origin === self.location.origin && !url.search && originalPath.test(url.pathname)
    && ['GET', 'HEAD'].includes(request.method) && ['audio', 'video'].includes(request.destination)) {
    event.respondWith(playerResponse(event, url))
    return
  }
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search) return
  const path = request.mode === 'navigate' && url.pathname === '/' ? '/index.html' : url.pathname
  if (!SHELL.includes(path)) return
  event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(path)) ?? fetch(request)))
})
