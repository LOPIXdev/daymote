// Run after the production build, from web/ via npm run test:browser.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { mediaHarness, verifyMedia } from './media-browser.mjs'
import { verifyCapture } from './capture-browser.mjs'
import { verifyDesktop } from './desktop-browser.mjs'
import { verifyJournal } from './journal-browser.mjs'
import { verifyRefinement } from './refine-browser.mjs'
import { verifyIntegration } from './integration-browser.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const fixture = JSON.parse(await readFile(join(root, 'docs/contracts/legacy-queue-conversion.json'), 'utf8'))
const previewPort = 18474
const origin = `http://127.0.0.1:${previewPort}`
const apiPort = process.env.DAYMOTE_TEST_API_PORT ?? '18473'
const directory = await mkdtemp(join(tmpdir(), 'daymote-browser-'))
const secret = () => randomBytes(32).toString('base64url')
const credential = secret()
const python = join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
const primaryDb = join(directory, 'test.sqlite3')
const otherDb = join(directory, 'other.sqlite3')
const zone = 'America/New_York'
const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const screenshots = join(root, 'web', 'build', 'sp5.1')
const endpoint = `${origin}/api/v1/memories`
let server, service, context, testFailure

async function issueDevice(role) {
  const { stdout } = await promisify(execFile)(python, ['-m', 'backend.admin', '--db', primaryDb, 'issue-device', role],
    { cwd: root, windowsHide: true })
  return JSON.parse(stdout).token
}

// Every suite runs against the production module. Only the SP6.3 AI phase uses the test-only provider harness.
async function startBackend(owner, db = primaryDb, module = 'backend.main:app') {
  const proc = spawn(python, ['-m', 'uvicorn', module, '--host', '127.0.0.1', '--port', apiPort, '--no-access-log'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    // The retired bridge flag is set on purpose: it must have no effect.
    env: { ...process.env, DAYMOTE_WEB_ORIGIN: origin, DAYMOTE_SECURE_COOKIE: 'false', DAYMOTE_OWNER_SECRET: owner,
      DAYMOTE_DB_PATH: db, DAYMOTE_MEDIA_ROOT: db.replace(/\.sqlite3$/, '-media'), DAYMOTE_ENABLE_CAPTURE_BRIDGE: 'true',
      DAYMOTE_JOURNAL_ZONE: zone },
  })
  const stopped = once(proc, 'exit')
  service = async () => { proc.kill(); await stopped }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out starting the test API')), 15000)
    proc.stderr.on('data', chunk => { if (chunk.includes('Uvicorn running on')) { clearTimeout(timer); resolve() } })
    proc.once('error', error => { clearTimeout(timer); reject(error) })
    proc.once('exit', () => { clearTimeout(timer); reject(new Error(`Test API stopped. Check port ${apiPort} and Python dependencies.`)) })
  })
}

const bearer = token => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' })
const send = (headers, method, path = '', body) => fetch(endpoint + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
const within = (promise, description) => Promise.race([
  promise, delay(10000, undefined, { ref: false }).then(() => { throw new Error(description) }),
])

try {
  await startBackend(credential)
  const target = `http://127.0.0.1:${apiPort}`
  server = await preview({ root: join(root, 'web'), logLevel: 'error', plugins: [await mediaHarness(root)], preview: {
    host: '127.0.0.1', port: previewPort, strictPort: true, proxy: { '^/api/v1(?:/|\\?|$)': target, '^/health(?:\\?|$)': target },
  } })
  context = await chromium.launchPersistentContext('', process.env.DAYMOTE_TEST_BROWSER
    ? { executablePath: process.env.DAYMOTE_TEST_BROWSER } : { channel: 'chrome' })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const posted = []
  const queries = []
  const contentReads = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (request.method() === 'POST' && url.pathname === '/api/v1/memories') posted.push(request.postDataJSON())
    if (request.method() === 'GET' && url.pathname === '/api/v1/memories' && !request.headers()['x-daymote-test-probe']) queries.push(url.searchParams)
    if (url.pathname.endsWith('/content')) contentReads.push(url.pathname)
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const link = name => page.getByRole('link', { name, exact: true })
  const editor = page.getByLabel('Your thought')
  const raw = '  A disposable browser thought İı 日本語 🧪\n\tsecond line  \n'
  const note = '  A synthetic note\n'
  async function layout(width) {
    await page.setViewportSize({ width, height: 900 })
    await page.evaluate(() => window.scrollTo(0, 0))
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Horizontal overflow at ' + width)
    const controls = await page.locator('header a').evaluateAll(links => links.map(link => {
      const { left, right, top, bottom, x, y, width, height } = link.getBoundingClientRect()
      return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight && height >= 44
        && link.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    }))
    assert.ok(controls.every(Boolean), 'Header link is obstructed or undersized at ' + width)
  }
  const shot = async (name, width) => {
    await layout(width)
    await page.screenshot({ path: join(screenshots, name + '.png'), fullPage: true, animations: 'disabled' })
  }
  async function signIn(owner = credential) {
    await page.getByLabel('Owner credential').fill(owner)
    await button('Sign in').click()
    await link('Settings').waitFor()
  }
  async function signOut() {
    await link('Settings').click()
    await button('Sign out').click()
    await button('Confirm sign out').click()
    await page.getByLabel('Owner credential').waitFor()
  }
  async function capture(text) {
    await link('Capture').click()
    await editor.fill(text)
    await editor.press('Control+Enter')
    await page.waitForFunction(() => document.activeElement?.id === 'thought' && document.activeElement.value === '')
  }
  async function openDay(day) {
    if (!await page.getByLabel('Journal day').isVisible()) await link('Archive').click()
    const picker = page.getByLabel('Journal day')
    if (await picker.inputValue() === day) return
    await Promise.all([
      page.waitForResponse(response => response.url().includes(`/api/v1/memories?day=${day}`) && response.ok()),
      picker.fill(day),
    ])
  }
  const row = text => page.locator('.entry').filter({ hasText: text })
  const apiRoute = '**/api/v1/memories'
  async function interceptPosts(handler) {
    await page.route(apiRoute, route => route.request().method() === 'POST' ? handler(route) : route.continue())
  }
  async function holdDayReply(day) {
    let started = false
    let observed, release, returned
    const seen = new Promise(resolve => { observed = resolve })
    const gate = new Promise(resolve => { release = resolve })
    const finished = new Promise(resolve => { returned = resolve })
    const matcher = '**/api/v1/memories?day=' + day + '&limit=100'
    const handler = async route => {
      started = true
      try {
        const response = await route.fetch()
        assert.ok(response.ok())
        observed()
        await gate
        try { await route.fulfill({ response }) }
        catch (error) {
          // Chromium may close the intercepted request when the old workspace aborts it.
          if (!String(error).includes('Route is already handled!')) throw error
        }
      } finally { returned() }
    }
    await page.route(matcher, handler, { times: 1 })
    return { seen: within(seen, 'Expected day query did not reach the API'), finish: async () => {
      release()
      if (started) await finished
      await page.unroute(matcher, handler)
    } }
  }
  async function records(day = today) {
    return page.evaluate(async day => {
      const { csrf } = JSON.parse(sessionStorage.getItem('daymote.session'))
      const response = await fetch('/api/v1/memories?day=' + day, {
        cache: 'no-store', headers: { 'X-CSRF-Token': csrf, 'X-Daymote-Test-Probe': '1' },
      })
      if (!response.ok) throw new Error('Unable to read test records')
      return (await response.json()).items
    }, day)
  }
  const original = record => record.original_text ?? record.original_transcript

  await mkdir(screenshots, { recursive: true })

  // 1. A queue written by the pre-SP2.4 client converts once, replays safely and never crosses owners.
  await page.goto(origin + '/__daymote_media_test')
  await page.evaluate(() => caches.open('daymote-shell-retired-fixture').then(() => undefined))
  await page.goto(origin)
  for (const width of [1440, 390]) await layout(width)
  await page.getByLabel('Owner credential').fill('incorrect')
  await button('Sign in').click()
  await page.getByRole('alert').filter({ hasText: 'not accepted' }).waitFor()
  const seeded = await page.evaluate(async credential => (await fetch('/api/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential }),
  })).json(), credential)
  const ownerKey = `v2:${origin}:${seeded.owner_id}`
  const [accepted, conflicted, fresh, foreign] = fixture.valid
  const malformed = fixture.invalid[0]
  const phoneHeaders = bearer(await issueDevice('phone'))
  const { initial_review: _review, ...importedForm } = conflicted.canonical
  const acceptedFirst = await send(phoneHeaders, 'POST', '', accepted.canonical)
  assert.equal(acceptedFirst.status, 201)
  const acceptedReceipt = (await acceptedFirst.json()).received_at
  assert.equal((await send(phoneHeaders, 'POST', '', importedForm)).status, 201)
  await page.evaluate(async rows => {
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('daymote.pending', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('creates', { keyPath: ['owner', 'drop.id'] }).createIndex('owner', 'owner')
      open.onsuccess = () => {
        const tx = open.result.transaction('creates', 'readwrite')
        for (const value of rows) tx.objectStore('creates').add(value)
        tx.oncomplete = () => { open.result.close(); resolve() }
        tx.onabort = () => reject(tx.error)
      }
      open.onerror = () => reject(open.error)
    })
  }, [
    { owner: ownerKey, drop: accepted.legacy }, { owner: ownerKey, drop: conflicted.legacy },
    { owner: ownerKey, drop: fresh.legacy }, { owner: ownerKey, drop: malformed.legacy },
    { owner: `v2:${origin}:${'f'.repeat(32)}`, drop: foreign.legacy },
  ])
  await signIn()
  assert.ok(await page.evaluate(value => ![localStorage, sessionStorage].some(storage =>
    Object.values(storage).some(item => item.includes(value))), credential), 'Owner credential was persisted')
  assert.ok((await context.cookies(`${origin}/api/v1/memories`)).some(cookie => cookie.name === 'daymote_session'))
  await link('Settings').click()
  const conflictText = conflicted.canonical.original_transcript
  await row(conflictText).getByText('Needs attention', { exact: true }).waitFor()
  await page.getByRole('status').filter({ hasText: '1 entry saved on this device' }).waitFor()
  assert.deepEqual(posted.map(body => body.id).sort(), [accepted.legacy.id, conflicted.legacy.id, fresh.legacy.id].sort())
  for (const body of posted) assert.deepEqual(body, fixture.valid.find(item => item.canonical.id === body.id).canonical)
  const read = async id => send(phoneHeaders, 'GET', '/' + id)
  const acceptedNow = await (await read(accepted.legacy.id)).json()
  assert.equal(acceptedNow.received_at, acceptedReceipt, 'A lost-reply replay must not create a second receipt')
  const freshNow = await (await read(fresh.legacy.id)).json()
  assert.deepEqual([freshNow.original_text, freshNow.source, freshNow.capture_method], [fresh.legacy.raw_text, 'wear', 'text'])
  const conflictNow = await (await read(conflicted.legacy.id)).json()
  assert.deepEqual([conflictNow.version, conflictNow.current_revision, conflictNow.original_transcript], [0, null, conflicted.legacy.raw_text])
  assert.equal((await read(foreign.legacy.id)).status, 404)
  const stored = await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('daymote.pending')
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(['memories', 'quarantine'])
      const pending = tx.objectStore('memories').getAll()
      const isolated = tx.objectStore('quarantine').getAll()
      tx.oncomplete = () => { resolve({ version: db.version, stores: [...db.objectStoreNames], pending: pending.result, isolated: isolated.result }); db.close() }
      tx.onabort = () => reject(tx.error)
    }
  }))
  assert.equal(stored.version, 3)
  assert.deepEqual(stored.stores.sort(), ['mediaAcknowledgements', 'mediaBlobs', 'mediaJobs', 'memories', 'quarantine'])
  assert.deepEqual(stored.pending.map(item => [item.owner.endsWith('f'.repeat(32)), item.memory.id]).sort(),
    [[false, conflicted.legacy.id], [true, foreign.legacy.id]].sort())
  assert.deepEqual(stored.isolated, [{ owner: ownerKey, drop: malformed.legacy }])
  await page.getByText('could not be converted').waitFor()
  await button('Copy saved data').click()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), JSON.stringify(malformed.legacy))
  await button('Remove unreadable copy').click()
  await button('Confirm removal').click()
  await page.getByText('could not be converted').waitFor({ state: 'detached' })
  await row(conflictText).getByText('different entry with this ID').waitFor()
  await row(conflictText).getByText('Saved review', { exact: true }).click()
  await button('Copy saved review').click()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), conflicted.canonical.initial_review.text)
  await row(conflictText).getByRole('button', { name: 'Discard local copy' }).click()
  await button('Confirm discard').click()
  await row(conflictText).waitFor({ state: 'detached' })
  await openDay('2026-11-29')
  await row(accepted.legacy.raw_text.trim()).getByText('Web · Text').waitFor()
  await row(fresh.legacy.raw_text.trim()).getByText('Wear OS · Text').waitFor()
  await row(conflictText).getByText('Android · Dictation').waitFor()
  await row(conflictText).getByText('Synced', { exact: true }).waitFor()
  assert.equal(posted.length, 3)
  await link('Today').click()
  console.log('PASS legacy queue upgrade: exact fixture conversion, lost-reply replay, fresh delivery, explicit conflict recovery, quarantine and foreign-owner isolation.')

  // Installability, keyboard safety, storage rollback and exact original text with a note.
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  const cdp = await context.newCDPSession(page)
  assert.deepEqual((await cdp.send('Page.getAppManifest')).errors, [])
  assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, [])
  const worker = await readFile(join(root, 'web', 'dist', 'sw.js'), 'utf8')
  const cacheVersion = /^const CACHE = "(daymote-shell-[0-9a-f]{16})"/m.exec(worker)?.[1]
  assert.ok(cacheVersion)
  assert.deepEqual(await page.evaluate(async () => (await caches.keys()).filter(key => key.startsWith('daymote-shell-'))), [cacheVersion])
  const manifest = await page.evaluate(() => fetch('/manifest.webmanifest').then(response => response.json()))
  assert.deepEqual([manifest.id, manifest.start_url, manifest.scope, manifest.display], ['/daymote', '/', '/', 'standalone'])
  console.log('PASS production PWA manifest identity, installability and replacement of a retired shell cache with the versioned build.')
  for (const width of [320, 390, 1440]) await layout(width)
  await link('Capture').click()
  await editor.fill(raw)
  await page.getByText('Optional note', { exact: true }).click()
  await page.getByLabel('Note', { exact: true }).fill(note)
  const beforeCapture = posted.length
  await editor.dispatchEvent('compositionstart')
  await editor.press('Control+Enter')
  await editor.dispatchEvent('compositionend')
  await editor.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true })
  await editor.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, ctrlKey: true, bubbles: true })
  await editor.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, repeat: true, bubbles: true })
  await link('Today').dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })
  assert.equal(await editor.inputValue(), raw)
  assert.equal(posted.length, beforeCapture)
  await shot('capture-mobile', 390)

  const quotaFailure = await page.evaluateHandle(() => {
    const original = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = () => { throw new DOMException('No space', 'QuotaExceededError') }
    return () => { IDBObjectStore.prototype.add = original }
  })
  await button('Send').click()
  await page.getByRole('alert').filter({ hasText: 'Your draft is still here' }).waitFor()
  assert.equal(await editor.inputValue(), raw)
  assert.equal(await page.getByLabel('Note', { exact: true }).inputValue(), note)
  assert.equal(posted.length, beforeCapture)
  await quotaFailure.evaluate(restore => restore())
  await quotaFailure.dispose()
  await editor.press('Control+Enter')
  await page.waitForFunction(() => document.activeElement?.id === 'thought' && document.activeElement.value === '')
  await link('Today').click()
  const textRow = row('A disposable browser thought')
  await textRow.getByText('Synced', { exact: true }).waitFor()
  assert.equal(await textRow.locator('.original').first().textContent(), raw)
  const [webCapture] = (await records()).filter(item => item.original_text === raw)
  assert.deepEqual([webCapture.original_text, webCapture.original_note], [raw, note])
  assert.deepEqual(await (await read(webCapture.id)).json(), webCapture)
  await shot('today-desktop', 1440)
  await Promise.all([
    page.waitForResponse(response => response.url() === endpoint + '/' + webCapture.id && response.ok()),
    textRow.getByRole('link', { name: 'Open entry' }).click(),
  ])
  await page.getByRole('heading', { name: 'Original' }).waitFor()
  assert.equal(await page.locator('textarea').count(), 0)
  assert.equal(await page.getByText('Captured', { exact: true }).count(), 1)
  assert.equal(await page.getByText('Received', { exact: true }).count(), 1)
  await button('Delete entry').click()
  await button('Cancel').click()
  assert.equal((await read(webCapture.id)).status, 200)
  await context.setOffline(true)
  await page.getByText('Offline. Showing the last loaded copy of this entry.').waitFor()
  assert.equal(await button('Delete entry').isDisabled(), true)
  await context.setOffline(false)
  await button('Delete entry').click()
  await button('Delete permanently').click()
  await page.getByText('This entry is no longer in your journal.').waitFor()
  assert.equal((await read(webCapture.id)).status, 404)
  assert.deepEqual(await (await send(phoneHeaders, 'POST', '', posted[beforeCapture])).json(), { detail: 'memory_deleted' })
  console.log('PASS login, installability, 320/390/1440 px controls, composition and focus guards, quota rollback, exact original and note, detail and confirmed deletion.')

  // Offline shell reload and a durable capture whose server commit precedes a lost reply.
  await context.setOffline(true)
  const localText = 'An offline thought'
  await capture(localText)
  await page.getByText('Saved on this device · Pending', { exact: true }).waitFor()
  await page.reload()
  await link('Today').click()
  await row(localText).getByText('Pending', { exact: true }).waitFor()
  await layout(390)
  const shellPaths = await page.evaluate(async () => {
    const keys = await caches.keys()
    const cache = await caches.open(keys.find(key => key.startsWith('daymote-shell-')))
    return (await cache.keys()).map(r => new URL(r.url).pathname)
  })
  assert.ok(shellPaths.includes('/index.html') && shellPaths.some(path => path.endsWith('.js')))
  assert.ok(shellPaths.every(path => /^\/(assets\/[^/]+\.(js|css|webp|woff2)|index\.html|manifest\.webmanifest|[\w-]+\.png)$/.test(path)))

  const attempts = []
  let permitRetry = false
  let markCommitted
  const committed = new Promise(resolve => { markCommitted = resolve })
  await interceptPosts(async route => {
    attempts.push(route.request().postDataJSON())
    if (attempts.length === 1) {
      assert.equal((await route.fetch()).status(), 201)
      await route.abort()
      markCommitted()
    } else if (!permitRetry) await route.fulfill({ status: 503, body: '' })
    else await route.continue()
  })
  await context.setOffline(false)
  await within(committed, 'Offline replay did not commit before the lost acknowledgement')
  await page.getByText('Could not reach or verify the service. Please try again.', { exact: true }).waitFor()
  await Promise.all([
    page.waitForResponse(response => response.url() === endpoint + '?day=' + today + '&limit=100' && response.ok()),
    button('Refresh').click(),
  ])
  assert.equal((await records()).filter(item => item.original_text === localText).length, 1)
  await row(localText).getByText('Pending', { exact: true }).waitFor()
  assert.equal(await row(localText).count(), 1)
  await link('Settings').click()
  permitRetry = true
  await button('Retry sync').click()
  await page.getByText('No pending text entries on this device.').waitFor()
  await link('Today').click()
  await row(localText).getByText('Synced', { exact: true }).waitFor()
  assert.ok(attempts.length >= 2)
  for (const attempt of attempts) assert.deepEqual(attempt, attempts[0])
  assert.deepEqual(Object.keys(attempts[0]).sort(), ['capture_method', 'captured_at', 'id', 'original_text', 'source'])
  const [reconciled] = (await records()).filter(item => item.original_text === localText)
  assert.deepEqual([reconciled.id, reconciled.original_text, reconciled.source, reconciled.capture_method],
    [attempts[0].id, localText, 'web', 'text'])
  assert.equal(Date.parse(reconciled.captured_at), Date.parse(attempts[0].captured_at))
  assert.equal(await row(localText).count(), 1)
  await page.unroute(apiRoute)
  console.log('PASS offline reload and pending feedback, shell-only cache, lost acknowledgement, bounded refresh dedupe and stable-payload retry.')

  // Navigation, signed pagination, stale day races, empty and error states, and late cross-client arrivals.
  const pageDay = '2026-02-10'
  const anotherDay = '2026-02-11'
  const emptyDay = '2026-02-12'
  const makeText = (text, captured_at) => ({ id: randomUUID(), capture_method: 'text', source: 'android', captured_at, original_text: text })
  async function publish(item, headers = phoneHeaders) {
    const response = await send(headers, 'POST', '', item)
    assert.equal(response.status, 201)
    return response.json()
  }
  for (let index = 100; index >= 0; index--) {
    await publish(makeText('Page fixture ' + index, '2026-02-10T17:00:00.' + String(index).padStart(6, '0') + 'Z'))
  }
  await publish(makeText('A different journal day', '2026-02-11T17:00:00.100000Z'))
  const firstQuery = queries.length
  await openDay(pageDay)
  await row('Page fixture 100').waitFor()
  const pageQueries = queries.slice(firstQuery).filter(query => query.get('day') === pageDay)
  assert.equal(pageQueries.length, 2)
  assert.ok(pageQueries.every(query => query.get('limit') === '100'))
  assert.deepEqual(pageQueries.map(query => query.has('cursor')), [false, true])
  assert.deepEqual(await page.locator('.journal-cards .original').allTextContents(),
    Array.from({ length: 101 }, (_, index) => 'Page fixture ' + index))
  await link('Next day').click()
  await row('A different journal day').waitFor()
  await page.goBack()
  await row('Page fixture 100').waitFor()
  await page.goForward()
  await row('A different journal day').waitFor()
  await link('Previous day').click()
  await row('Page fixture 100').waitFor()

  const slow = await holdDayReply(pageDay)
  try {
    await button('Refresh').click()
    await slow.seen
    await page.getByRole('status').filter({ hasText: 'Loading this day' }).waitFor()
    await openDay(anotherDay)
    await row('A different journal day').waitFor()
  } finally { await slow.finish() }
  assert.equal(await row('Page fixture 0').count(), 0)
  await context.setOffline(true)
  await page.getByText('Offline. Showing the last loaded copy of this day.').waitFor()
  await row('A different journal day').waitFor()
  await page.getByLabel('Journal day').fill(emptyDay)
  await page.getByText('Offline. Only entries pending on this device are available for this day.').waitFor()
  assert.equal(await row('A different journal day').count(), 0)
  const errorRoute = '**/api/v1/memories?day=' + emptyDay + '&limit=100'
  await page.route(errorRoute, route => route.fulfill({ status: 503, body: '' }))
  await context.setOffline(false)
  await page.getByRole('alert').filter({ hasText: 'Could not load this day' }).waitFor()
  assert.equal(await page.getByRole('heading', { name: 'Nothing captured on this day' }).count(), 0)
  await page.unroute(errorRoute)
  await button('Refresh').click()
  await page.getByRole('heading', { name: 'Nothing captured on this day' }).waitFor()
  await openDay(anotherDay)
  const late = makeText('Late arrival before the loaded entry', '2026-02-11T16:00:00.000000Z')
  await publish(late)
  await button('Refresh').click()
  await row(late.original_text).waitFor()
  assert.deepEqual(await page.locator('.journal-cards .original').allTextContents(), [late.original_text, 'A different journal day'])
  console.log('PASS real signed pagination (100 + 1), microsecond order, date selection, previous/next and history, delayed-read isolation, offline stale view, 503 recovery and late arrival.')

  // Authorized device records and media-only details, with originals read-only in the journal.
  const wearHeaders = bearer(await issueDevice('capture'))
  const shortcutHeaders = bearer(await issueDevice('capture'))
  const longA = '  \t' + 'Türkçe İı  العربية 日本語 é 🧪\n\n'.repeat(150) + 'END OF FIRST SEGMENT  '
  const longB = 'Ελληνικά 한국어\r\n'.repeat(150) + 'END OF ORIGINAL  \n'
  const ios = { id: randomUUID(), capture_method: 'text', source: 'ios_shortcut', captured_at: '2026-01-01T11:49:59.999999+03:00', original_text: 'iOS integration thought' }
  const phone = { id: randomUUID(), capture_method: 'dictation', source: 'android', captured_at: '2026-01-01T12:10:00.000001+03:00',
    transcript_segments: [longA, longB], initial_review: { text: 'Android reviewed thought' } }
  const wear = { id: randomUUID(), capture_method: 'dictation', source: 'wear', captured_at: '2026-01-01T12:00:00.000001+03:00',
    transcript_segments: ['Wear integration', 'second accepted segment'] }
  for (const [method, path, body] of [
    ['GET', '?day=2026-01-01', undefined], ['POST', '', phone], ['GET', '/' + phone.id, undefined],
    ['POST', '/' + phone.id + '/revisions', { id: randomUUID(), expected_version: 1, text: 'Unauthenticated edit' }],
    ['DELETE', '/' + phone.id, undefined],
  ]) {
    const response = await send({ 'Content-Type': 'application/json' }, method, path, body)
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { detail: 'unauthorized' })
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
  }
  const iosReceipt = await publish(ios, shortcutHeaders)
  const phoneOriginal = await publish(phone)
  const wearReceipt = await publish(wear, wearHeaders)
  for (const receipt of [iosReceipt, wearReceipt]) assert.deepEqual(Object.keys(receipt).sort(), ['captured_at', 'id', 'received_at'])
  for (const denied of [
    await send(wearHeaders, 'GET', '?day=2026-01-01'), await send(wearHeaders, 'GET', '/' + wear.id),
    await send(wearHeaders, 'GET', '/' + reconciled.id),
    await send(shortcutHeaders, 'POST', '/' + phone.id + '/revisions', { id: randomUUID(), expected_version: 1, text: 'Denied edit' }),
    await send(wearHeaders, 'DELETE', '/' + phone.id),
  ]) {
    assert.equal(denied.status, 403)
    assert.deepEqual(await denied.json(), { detail: 'insufficient_scope' })
  }
  const phoneEdit = await send(phoneHeaders, 'POST', '/' + phone.id + '/revisions',
    { id: randomUUID(), expected_version: 1, text: 'Later revision from the phone' })
  assert.equal(phoneEdit.status, 201)
  const staleEdit = await send(phoneHeaders, 'POST', '/' + phone.id + '/revisions',
    { id: randomUUID(), expected_version: 1, text: 'A stale revision from the phone' })
  assert.deepEqual([staleEdit.status, await staleEdit.json()], [409, { detail: 'revision_conflict' }])
  const replay = await send(phoneHeaders, 'POST', '', phone)
  assert.equal(replay.status, 200)
  const replayedPhone = await replay.json()
  assert.equal(replayedPhone.current_revision.text, 'Later revision from the phone')
  assert.equal(replayedPhone.original_transcript, phoneOriginal.original_transcript)
  const wearReplay = await send(wearHeaders, 'POST', '', wear)
  assert.deepEqual([wearReplay.status, await wearReplay.json()], [200, wearReceipt])

  const image = await readFile(join(root, 'backend', 'tests', 'fixtures', 'sp34', 'photo.png'))
  const mediaId = randomUUID()
  const assetId = randomUUID()
  const mediaPath = '/' + mediaId + '/assets/' + assetId + '/content'
  await publish({ id: mediaId, capture_method: 'media_import', source: 'android', captured_at: '2026-01-01T09:12:00Z',
    assets: [{ id: assetId, kind: 'image', display_filename: 'synthetic-photo.png', mime_type: 'image/png',
      size_bytes: image.length, sha256: createHash('sha256').update(image).digest('hex') }] })
  assert.equal((await fetch(endpoint + mediaPath, { method: 'PUT',
    headers: { ...phoneHeaders, 'Content-Type': 'image/png' }, body: image })).status, 201)
  assert.equal((await send(phoneHeaders, 'POST', '/' + mediaId + '/finalize')).status, 200)

  await openDay('2026-01-01')
  const phoneRow = page.locator('.entry[data-id="' + phone.id + '"]')
  const mediaRow = page.locator('.entry[data-id="' + mediaId + '"]')
  await mediaRow.getByText('Photo', { exact: true }).waitFor()
  assert.deepEqual(await page.locator('.journal-cards .original').allTextContents(),
    [ios.original_text, 'Wear integration\nsecond accepted segment', longA + '\n' + longB])
  assert.equal(await phoneRow.locator('time').getAttribute('datetime'), '2026-01-01T09:10:00.000001Z')
  assert.match(await phoneRow.locator('time').innerText(), /04:10/)
  assert.equal(await mediaRow.locator('.original').count(), 0)
  assert.equal(await page.getByText('Later revision from the phone').count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Edit', exact: true }).count(), 0)
  await shot('archive-mobile', 390)

  async function checkLongCopy(control, expected) {
    const probe = await page.evaluateHandle(() => {
      const clipboard = navigator.clipboard
      const writeText = clipboard.writeText.bind(clipboard)
      let written
      clipboard.writeText = text => { written = text; return writeText(text) }
      return { written: () => written, restore: () => { delete clipboard.writeText } }
    })
    try {
      await control.click()
      await control.locator('..').getByRole('status').filter({ hasText: 'Copied.' }).waitFor()
      assert.ok(await probe.evaluate(value => value.written()) === expected, 'Clipboard API input differs from the full original')
      const copied = await page.evaluate(() => navigator.clipboard.readText())
      const windowsText = process.platform === 'win32' && copied === expected.replace(/\r?\n/g, '\r\n')
      assert.ok(copied === expected || windowsText, 'Platform clipboard differs from the full original')
    } finally {
      await probe.evaluate(value => value.restore())
      await probe.dispose()
    }
  }
  await checkLongCopy(button('Copy day'), (await records('2026-01-01')).map(original).filter(Boolean).join('\n\n'))
  await phoneRow.getByRole('link', { name: 'Open entry' }).click()
  await page.getByRole('heading', { name: 'Original' }).waitFor()
  await checkLongCopy(button('Copy original'), longA + '\n' + longB)
  await link('Back to journal').click()
  await mediaRow.getByRole('link', { name: 'Open entry' }).click()
  await page.getByText('synthetic-photo.png', { exact: true }).waitFor()
  await mediaRow.getByRole('img', { name: 'Original photo synthetic-photo.png' }).waitFor()
  assert.equal(await mediaRow.locator('audio, video, .original').count(), 0)
  assert.ok(contentReads.length > 0 && contentReads.every(path => path === '/api/v1/memories' + mediaPath))
  await shot('entry-mobile', 390)
  console.log('PASS no-store and authorization denials, independent capture-only creates and replay, phone revision compatibility, exact long clipboard originals and authenticated photo rendering.')

  // Authorization loss locks cached cards, details and drafts. Owner ID still scopes durable pending work.
  const held = 'Retain this pending capture'
  await interceptPosts(route => route.fulfill({ status: 503, body: '' }))
  await capture(held)
  await link('Today').click()
  await row(held).getByText('Pending', { exact: true }).waitFor()
  await link('Capture').click()
  await editor.fill('This unfinished draft clears on lock')
  await link('Today').click()
  await row(localText).waitFor()
  await context.clearCookies()
  await button('Refresh').click()
  await page.getByLabel('Owner credential').waitFor()
  assert.equal(await row(held).count(), 0)
  assert.equal(await row(localText).count(), 0)
  assert.equal(await page.getByRole('link', { name: 'Archive', exact: true }).count(), 0)
  await signIn()
  await link('Capture').click()
  assert.equal(await editor.inputValue(), '')
  await link('Settings').click()
  await row(held).getByText('Pending', { exact: true }).waitFor()
  const other = secret()
  const oldSessionRead = await holdDayReply(today)
  try {
    await link('Today').click()
    await oldSessionRead.seen
    await signOut()
    assert.ok(!(await context.cookies(endpoint)).some(cookie => cookie.name === 'daymote_session'))
    await page.unroute(apiRoute)
    await service()
    await startBackend(other, otherDb)
    await signIn(other)
    await page.getByRole('heading', { name: 'Nothing captured on this day' }).waitFor()
  } finally { await oldSessionRead.finish() }
  assert.equal(await row(held).count(), 0)
  assert.equal(await row(localText).count(), 0)
  await context.setOffline(true)
  await signOut()
  await page.getByText('Workspace locked on this device. Server sign-out could not be confirmed.').waitFor()
  await context.setOffline(false)

  await service()
  const rotated = secret()
  await startBackend(rotated)
  await signIn(rotated)
  await row(held).getByText('Synced', { exact: true }).waitFor()
  const heldCount = (await records()).filter(item => item.original_text === held).length
  assert.equal(heldCount, 1)
  console.log('PASS real unauthorized reply, memory/draft clearing, online and offline logout, late old-session response isolation and same-owner queue replay.')

  // Discard one offline copy and retain another. Confirm that terminal rejection stops automatic retry.
  await context.setOffline(true)
  await capture('Discard this offline copy')
  await capture('Retain a second offline copy')
  await link('Settings').click()
  await row('Discard this offline copy').getByRole('button', { name: 'Discard local copy' }).click()
  await button('Confirm discard').click()
  await row('Discard this offline copy').waitFor({ state: 'detached' })
  await row('Retain a second offline copy').getByText('Pending', { exact: true }).waitFor()
  await context.setOffline(false)
  await link('Today').click()
  await row('Retain a second offline copy').getByText('Synced', { exact: true }).waitFor()
  assert.equal((await records()).some(item => item.original_text === 'Discard this offline copy'), false)
  let conflictAttempts = 0
  const csrf = await page.evaluate(() => JSON.parse(sessionStorage.getItem('daymote.session')).csrf)
  await interceptPosts(async route => {
    conflictAttempts++
    const pending = route.request().postDataJSON()
    assert.equal((await context.request.delete(endpoint + '/' + pending.id, {
      headers: { Origin: origin, 'X-CSRF-Token': csrf },
    })).status(), 204)
    return route.continue()
  })
  await capture('Terminal conflict')
  await link('Settings').click()
  await row('Terminal conflict').getByText('Needs attention', { exact: true }).waitFor()
  await row('Terminal conflict').getByText('deleted on the server').waitFor()
  await button('Retry sync').click()
  await row('Terminal conflict').getByRole('button', { name: 'Discard local copy' }).click()
  await button('Confirm discard').click()
  await row('Terminal conflict').waitFor({ state: 'detached' })
  assert.equal(conflictAttempts, 1)
  await page.unroute(apiRoute)
  console.log('PASS isolated offline discard and terminal rejection without automatic replay.')

  // Simulate journal midnight with a real create committed before the held acknowledgement is delivered.
  const oldDay = '2026-03-03'
  const newDay = '2026-03-04'
  await page.clock.install({ time: new Date('2026-03-04T04:59:45Z') })
  await page.evaluate(() => {
    const session = JSON.parse(sessionStorage.getItem('daymote.session'))
    delete session.journalZone
    sessionStorage.setItem('daymote.session', JSON.stringify(session))
  })
  await page.reload()
  await link('Today').click()
  await page.locator('#journal-date time[datetime="' + oldDay + '"]').waitFor()
  let observedPost, releasePost
  let midnightPayload
  const postSeen = new Promise(resolve => { observedPost = resolve })
  const postRelease = new Promise(resolve => { releasePost = resolve })
  await interceptPosts(async route => {
    const payload = route.request().postDataJSON()
    if (midnightPayload) {
      assert.deepEqual(payload, midnightPayload)
      await postRelease
      return route.continue()
    }
    midnightPayload = payload
    const response = await route.fetch()
    assert.equal(response.status(), 201)
    observedPost()
    await postRelease
    try { await route.fulfill({ response }) }
    catch (error) { if (!String(error).includes('Route is already handled!')) throw error }
  })
  const midnightText = 'Captured before journal midnight'
  try {
    await capture(midnightText)
    await within(postSeen, 'Expected pre-midnight capture did not reach the API')
    await link('Today').click()
    await row(midnightText).getByText('Pending', { exact: true }).waitFor()
    await page.clock.fastForward(16000)
    await page.locator('#journal-date time[datetime="' + newDay + '"]').waitFor()
    assert.equal(await row(midnightText).count(), 0)
  } finally { releasePost() }
  await page.getByRole('heading', { name: 'Nothing captured on this day' }).waitFor()
  await openDay(oldDay)
  await row(midnightText).getByText('Synced', { exact: true }).waitFor()
  assert.equal(await row(midnightText).count(), 1)
  assert.equal((await records(oldDay)).filter(item => item.original_text === midnightText).length, 1)
  assert.equal((await records(newDay)).filter(item => item.original_text === midnightText).length, 0)
  await page.unroute(apiRoute)
  assert.ok(queries.every(query => /^\d{4}-\d\d-\d\d$/.test(query.get('day')) && ['1', '100'].includes(query.get('limit'))
    && [...query.keys()].every(key => ['day', 'limit', 'cursor'].includes(key))), 'Unbounded application query')
  await signOut()
  assert.deepEqual(errors, [])
  console.log('PASS configured journal zone, midnight rollover, pre-midnight capture with late acknowledgement, scoped day queries and no uncaught page errors.')

  await verifyCapture(context, origin, rotated)
  await verifyDesktop(context, origin, rotated, root, phoneHeaders)
  await verifyJournal(context, origin, rotated, phoneHeaders)
  await verifyMedia(context, origin, rotated)
  await verifyIntegration(context, origin, rotated, phoneHeaders, bearer(await issueDevice('phone')), wearHeaders, root)
  await service()
  await startBackend(rotated, primaryDb, 'backend.tests.ai_harness:app')
  await verifyRefinement(context, origin, rotated, phoneHeaders, wearHeaders, `http://127.0.0.1:${apiPort}/test-harness/ai`, root)
} catch (error) {
  testFailure = error
  throw error
} finally {
  try {
    await context?.close()
    await server?.close()
    await service?.()
    const target = resolve(directory)
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('daymote-browser-')) {
      throw new Error('Refusing to remove a directory outside the disposable browser fixture')
    }
    await rm(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  } catch (error) {
    if (!testFailure) throw error
    console.error('Could not fully clean up the disposable browser fixture:', error.code ?? error.name)
  }
}
