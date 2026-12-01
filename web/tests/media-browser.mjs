import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { build } from 'vite'

const harnessPath = '/__daymote_media_test'
const content = '**/api/v1/memories/*/assets/*/content'
const finalize = '**/api/v1/memories/*/finalize'
const declaration = '**/api/v1/memories'

export async function mediaHarness(root) {
  const result = await build({ configFile: false, logLevel: 'error', build: {
    write: false, lib: { entry: join(root, 'web/tests/mediaHarness.ts'), formats: ['es'] },
  } })
  const { code } = result[0].output.find(item => item.type === 'chunk')
  return {
    name: 'daymote-test-media-harness',
    configurePreviewServer({ middlewares }) {
      middlewares.use((request, response, next) => {
        if (request.url === harnessPath) {
          response.setHeader('Content-Type', 'text/html')
          response.setHeader('Content-Security-Policy', "connect-src 'self'")
          response.end('<!doctype html><title>Daymote media test</title>')
        } else if (request.url === harnessPath + '.js') {
          response.setHeader('Content-Type', 'text/javascript')
          response.end(code)
        } else next()
      })
    },
  }
}

export async function verifyMedia(context, origin, credential) {
  const url = origin + harnessPath
  let page
  async function open() {
    page = await context.newPage()
    await page.goto(url)
    await page.evaluate(async ({ credential, harnessPath }) => {
      const api = await import(harnessPath + '.js')
      const login = await api.login(credential)
      const session = api.openSession(login)
      const errors = []
      window.mediaTest = { ...api, login, session, errors, transport: new api.MediaTransfer(session, error => errors.push(error.status ?? error.name), () => {}) }
    }, { credential, harnessPath })
  }
  const at = '2026-11-29T09:35:00.123456Z'
  async function stage(count = 1, length = 64 * 1024) {
    return page.evaluate(({ at, count, length }) => {
      const id = crypto.randomUUID()
      const inputs = Array.from({ length: count }, (_, index) => {
        const bytes = new Uint8Array(length)
        bytes.set([137, 80, 78, 71, 13, 10, 26, 10])
        bytes.fill(index + 1, 8)
        return { id: crypto.randomUUID(), kind: 'image', filename: 'fixture.png', mime: 'image/png', blob: new Blob([bytes]) }
      })
      return mediaTest.transport.stage({ id, captured_at: at, capture_method: 'media_import' }, inputs)
    }, { at, count, length })
  }
  async function state(id, status, assetStates, reason) {
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      const snapshot = await rows()
      const item = snapshot.jobs.find(job => job.id === id) ?? (snapshot.lastSynced?.id === id ? snapshot.lastSynced : undefined)
      if (item?.state === status && (!reason || item.reason === reason)
        && (!assetStates || item.assets.map(asset => asset.state).join(',') === assetStates)) return
      await wait(50)
    }
    assert.fail('Media job did not reach ' + [status, assetStates, reason].filter(Boolean).join(' / '))
  }
  const begin = () => page.evaluate(() => { mediaTest.transport.start() })
  const stop = () => page.evaluate(() => { mediaTest.transport.stop() })
  const retry = id => page.evaluate(id => mediaTest.transport.retry(id), id)
  const discard = id => page.evaluate(id => mediaTest.transport.discard(id), id)
  const rows = () => page.evaluate(() => mediaTest.transport.snapshot())
  const savedSizes = id => page.evaluate(async id => {
    const { jobs } = await mediaTest.mediaStore.list(mediaTest.session.owner)
    const job = jobs.find(item => item.memory.id === id)
    return job ? Promise.all(job.memory.assets.map(async item => (await mediaTest.mediaStore.blob(job, item.id))?.size)) : []
  }, id)
  function expected(length, index) {
    const bytes = Buffer.alloc(length, index + 1)
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes)
    return createHash('sha256').update(bytes).digest('hex')
  }

  try {
    await open()
    // Save while offline, then close the tab and reopen before any transmission.
    await context.setOffline(true)
    const first = await stage(2)
    assert.deepEqual(await savedSizes(first.id), [65536, 65536])
    await page.close()
    await context.setOffline(false)
    await open()
    await state(first.id, 'pending', 'pending,pending')
    await page.evaluate(() => {
      mediaTest.events = []
      const send = XMLHttpRequest.prototype.send
      XMLHttpRequest.prototype.send = function (...args) {
        if (this.upload.onprogress) this.upload.addEventListener('progress', event => mediaTest.events.push(event.loaded))
        return send.apply(this, args)
      }
    })
    const declarations = []
    const puts = []
    const finalizations = []
    await page.route(declaration, route => {
      if (route.request().method() === 'POST') declarations.push(route.request().postDataJSON())
      return route.continue()
    })
    let uploadFault = 'interrupted'
    let durableUploads = 0
    await page.route(content, async route => {
      if (route.request().method() !== 'PUT') return route.continue()
      const id = new URL(route.request().url()).pathname.split('/').at(-2)
      puts.push(id)
      if (id === first.assets[1].id && uploadFault === 'interrupted') return route.abort('connectionreset')
      if (id === first.assets[1].id && uploadFault === 'lost') {
        const response = await route.fetch()
        if (response.status() === 201) durableUploads++
        return route.abort('connectionreset')
      }
      return route.continue()
    })
    let finalFault = 'invalid'
    await page.route(finalize, async route => {
      const response = await route.fetch()
      finalizations.push(response.status())
      if (finalFault === 'invalid') {
        const receipt = await response.json()
        receipt.assets[0].sha256 = '0'.repeat(64)
        return route.fulfill({ response, json: receipt })
      }
      if (finalFault === 'lost') {
        return route.abort('connectionreset')
      }
      return route.fulfill({ response })
    })
    await begin()
    await state(first.id, 'retryable', 'uploaded,retryable')
    await stop()
    assert.deepEqual(await savedSizes(first.id), [65536, 65536])
    assert.ok((await page.evaluate(() => mediaTest.events)).includes(first.assets[0].total))
    uploadFault = 'lost'
    await retry(first.id)
    await begin()
    await state(first.id, 'retryable', 'uploaded,retryable', 'interrupted')
    await stop()
    assert.equal(durableUploads, 1)
    assert.deepEqual(await savedSizes(first.id), [65536, 65536])
    uploadFault = ''
    await retry(first.id)
    await begin()
    await state(first.id, 'retryable', undefined, 'unconfirmed')
    await stop()
    assert.ok(finalizations.length >= 1 && finalizations.every(code => code === 200))
    assert.deepEqual(await savedSizes(first.id), [65536, 65536])
    const invalidReplies = finalizations.length
    finalFault = 'lost'
    await retry(first.id)
    await begin()
    await state(first.id, 'retryable', undefined, 'interrupted')
    assert.ok(finalizations.length > invalidReplies && finalizations.every(code => code === 200))
    await page.close()
    await open()
    await begin()
    await state(first.id, 'synced', 'synced,synced')
    assert.deepEqual(await savedSizes(first.id), [])
    assert.ok(declarations.length >= 3)
    assert.ok(declarations.every(item => JSON.stringify(item) === JSON.stringify(declarations[0])))
    assert.equal(puts[0], first.assets[0].id)
    assert.ok(puts.length >= 3 && puts.slice(1).every(id => id === first.assets[1].id))
    for (const [index, asset] of first.assets.entries()) {
      const csrf = await page.evaluate(() => mediaTest.session.csrf)
      const response = await context.request.get(`${origin}/api/v1/memories/${first.id}/assets/${asset.id}/content`, { headers: { 'X-CSRF-Token': csrf } })
      assert.equal(response.status(), 200)
      assert.equal(createHash('sha256').update(await response.body()).digest('hex'), expected(asset.total, index))
    }
    assert.equal(await page.evaluate(async () => {
      const requests = (await Promise.all((await caches.keys()).map(async name => (await caches.open(name)).keys()))).flat()
      return requests.some(request => new URL(request.url).pathname.startsWith('/api/'))
    }), false)
    console.log('PASS media offline Blob staging and tab recovery, XHR byte progress, interrupted upload, lost upload receipt, invalid and lost finalization, same-ID replay, exact private originals and no API cache entries.')

    // Real IndexedDB with injected put/open failures and a real queue-count bound.
    await stop()
    const inject = async (prototype, method, name) => {
      return page.evaluate(async ({ prototype, method, name, at }) => {
        const target = window[prototype].prototype
        const original = target[method]
        target[method] = function (...args) {
          if (prototype !== 'IDBObjectStore' || this.name === 'mediaBlobs') throw new DOMException('Injected storage fault', name)
          return original.apply(this, args)
        }
        try {
          await mediaTest.transport.stage({ id: crypto.randomUUID(), captured_at: at, capture_method: 'media_import' }, [
            { id: crypto.randomUUID(), kind: 'image', filename: 'fixture.png', mime: 'image/png',
              blob: new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), new Uint8Array(8)]) },
          ])
          return 'accepted'
        } catch (error) { return error.name }
        finally { target[method] = original }
      }, { prototype, method, name, at })
    }
    assert.equal(await inject('IDBObjectStore', 'add', 'QuotaExceededError'), 'QuotaExceededError')
    assert.equal(await inject('IDBFactory', 'open', 'SecurityError'), 'SecurityError')
    assert.equal((await rows()).jobs.length, 0)
    const queue = []
    for (let index = 0; index < 16; index++) queue.push(await stage(1, 32))
    await assert.rejects(stage(1, 32), /queue is full/)
    await assert.rejects(stage(1, 15 * 1024 * 1024 + 1), /15 MiB/)
    for (const job of queue) await discard(job.id)
    assert.equal((await rows()).jobs.length, 0)
    console.log('PASS media queue size/count bounds, injected storage denial and quota rollback, and explicit local discard.')

    // A failed auth check pauses the whole generation. Reauth exposes the same owner's saved originals only.
    const secured = await stage()
    let authCalls = 0
    await page.route(declaration, route => {
      authCalls++
      return route.fulfill({ status: 401, json: { detail: 'unauthorized' } })
    })
    await begin()
    await state(secured.id, 'auth_paused')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    assert.equal(authCalls, 1)
    assert.deepEqual(await savedSizes(secured.id), [65536])
    await page.unroute(declaration)
    const foreign = await page.evaluate(async () => {
      const fixture = mediaTest
      fixture.transport.stop()
      const other = fixture.openSession({ ...fixture.login, ownerId: '0'.repeat(32) })
      const foreign = new fixture.MediaTransfer(other, () => {}, () => {})
      await foreign.discard((await fixture.mediaStore.list(fixture.session.owner)).jobs[0].memory.id)
      const snapshot = await foreign.snapshot()
      try { await fixture.transport.snapshot(); return null }
      catch (error) { return [snapshot.jobs.length, error.name] }
    })
    assert.deepEqual(foreign, [0, 'AbortError'])
    await page.close()
    await open()
    let abortRoute
    const started = new Promise(resolve => {
      abortRoute = resolve
    })
    await page.route(content, route => { abortRoute(route) })
    await begin()
    const intercepted = await started
    assert.equal(intercepted.request().method(), 'PUT')
    await state(secured.id, 'uploading', 'uploading')
    await page.evaluate(id => mediaTest.transport.cancel(id), secured.id)
    await intercepted.abort().catch(() => {})
    await page.unroute(content)
    await state(secured.id, 'cancelled')
    assert.deepEqual(await savedSizes(secured.id), [65536])
    let invalidUpload = true
    await page.route(content, route => {
      if (!invalidUpload) return route.continue()
      return route.fulfill({ status: 201, json: { memory_id: secured.id, asset_id: secured.assets[0].id, state: 'ready', size_bytes: 0 } })
    })
    await retry(secured.id)
    await state(secured.id, 'retryable', 'retryable', 'unconfirmed')
    await stop()
    assert.deepEqual(await savedSizes(secured.id), [65536])
    invalidUpload = false
    await retry(secured.id)
    await begin()
    await state(secured.id, 'synced', 'synced')
    console.log('PASS media auth pause, same-owner sign-in, foreign-scope discard isolation, active XHR cancellation, invalid upload receipt and explicit retry.')
  } finally {
    await page?.close()
    await context.setOffline(false)
  }
}
