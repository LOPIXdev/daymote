// Run after the production build, from web/ via npm run test:browser.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import { mediaHarness, verifyMedia } from './media-browser.mjs'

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
const istanbulDay = date => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
const today = istanbulDay(new Date())
const endpoint = `${origin}/api/v1/memories`
let server, service, context

async function issueDevice(role) {
  const { stdout } = await promisify(execFile)(python, ['-m', 'backend.admin', '--db', primaryDb, 'issue-device', role],
    { cwd: root, windowsHide: true })
  return JSON.parse(stdout).token
}

async function startBackend(owner, db = primaryDb) {
  const proc = spawn(python, ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', apiPort, '--no-access-log'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    // The retired bridge flag is set on purpose: it must have no effect.
    env: { ...process.env, DAYMOTE_WEB_ORIGIN: origin, DAYMOTE_SECURE_COOKIE: 'false', DAYMOTE_OWNER_SECRET: owner,
      DAYMOTE_DB_PATH: db, DAYMOTE_MEDIA_ROOT: db.replace(/\.sqlite3$/, '-media'), DAYMOTE_ENABLE_CAPTURE_BRIDGE: 'true' },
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
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/memories') posted.push(request.postDataJSON())
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const editor = page.getByLabel('Your thought')
  const raw = '  A disposable browser thought\n'
  async function layout(width) {
    await page.setViewportSize({ width, height: 900 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Horizontal overflow at ' + width)
  }
  async function signIn(owner = credential) {
    await page.getByLabel('Owner credential').fill(owner)
    await button('Sign in').click()
    await button('Sign out').waitFor()
  }
  async function signOut() {
    await button('Sign out').click()
    await button('Confirm sign out').click()
    await page.getByLabel('Owner credential').waitFor()
  }
  async function capture(text) {
    await button('Capture').click()
    await editor.fill(text)
    await editor.press('Control+Enter')
    await page.waitForFunction(() => document.activeElement?.id === 'thought' && document.activeElement.value === '')
  }
  async function openDay(day) {
    await button('Timeline').click()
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
  async function records(day = today) {
    return page.evaluate(async day => {
      const { csrf } = JSON.parse(sessionStorage.getItem('daymote.session'))
      const response = await fetch('/api/v1/memories?day=' + day, { cache: 'no-store', headers: { 'X-CSRF-Token': csrf } })
      if (!response.ok) throw new Error('Unable to read test records')
      return (await response.json()).items
    }, day)
  }
  const display = record => record.current_revision?.text ?? record.original_text ?? record.original_transcript

  // 1. A queue written by the pre-SP2.4 client converts once, replays safely and never crosses owners.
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
  await button('Timeline').click()
  const conflictText = conflicted.canonical.initial_review.text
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
  await openDay('2026-11-29')
  await row(accepted.legacy.raw_text.trim()).getByText('Web · Text').waitFor()
  await row(fresh.legacy.raw_text.trim()).getByText('Wear OS · Text').waitFor()
  await row(conflictText).getByText('Android · Dictation').waitFor()
  await row(conflictText).getByText('different entry with this ID').waitFor()
  await row(conflictText).getByRole('button', { name: 'Discard local copy' }).click()
  await button('Confirm discard').click()
  await row(conflictText).waitFor({ state: 'detached' })
  assert.equal(posted.length, 3)
  await button('Today').click()
  console.log('PASS legacy queue upgrade: exact fixture conversion, lost-reply replay, fresh delivery, explicit conflict recovery, quarantine and foreign-owner isolation.')

  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  const cdp = await context.newCDPSession(page)
  const { errors: manifestErrors } = await cdp.send('Page.getAppManifest')
  assert.deepEqual(manifestErrors, [])
  const eligibility = await cdp.send('Page.getInstallabilityErrors')
  assert.deepEqual(eligibility.installabilityErrors, [])
  for (const width of [390, 1440]) {
    await button('Capture').click()
    await layout(width)
    await button('Timeline').click()
    await layout(width)
  }

  // 2. Text capture, revision with a lost reply, original preservation, clipboard and deletion.
  await button('Capture').click()
  await editor.fill(raw)
  const quotaFailure = await page.evaluateHandle(() => {
    const original = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = () => { throw new DOMException('No space', 'QuotaExceededError') }
    return () => { IDBObjectStore.prototype.add = original }
  })
  await button('Save entry').click()
  await page.getByRole('alert').filter({ hasText: 'Your draft is still here' }).waitFor()
  assert.equal(await editor.inputValue(), raw)
  assert.equal((await records()).length, 0)
  await quotaFailure.evaluate(restore => restore())
  await quotaFailure.dispose()
  await capture(raw)
  await button('Timeline').click()
  const original = row(raw.trim())
  await original.getByText('Synced', { exact: true }).waitFor()
  let revisionAttempts = 0
  await page.route('**/api/v1/memories/*/revisions', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    revisionAttempts++
    // Commit the revision to real SQLite, then lose the reply. The client must confirm it by reading its ID.
    assert.equal((await route.fetch()).status(), 201)
    await route.abort()
  })
  await original.getByRole('button', { name: 'Edit', exact: true }).click()
  assert.equal(await original.getByLabel('Edit text').evaluate(input => input === document.activeElement), true)
  await original.getByLabel('Edit text').fill('Edited browser thought')
  await button('Save changes').click()
  await original.locator('.drop-text').filter({ hasText: 'Edited browser thought' }).waitFor()
  await page.unroute('**/api/v1/memories/*/revisions')
  assert.equal(revisionAttempts, 1)
  const [revised] = await records()
  assert.deepEqual([revised.version, revised.current_revision.text, revised.original_text], [1, 'Edited browser thought', raw])
  await original.locator('summary').click()
  assert.equal(await original.locator('.original').textContent(), raw)
  await button('Copy day').click()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Edited browser thought')
  await button('Copy').click()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Edited browser thought')
  await button('Delete').click()
  await button('Cancel').click()
  await context.setOffline(true)
  await page.getByText('Offline', { exact: true }).waitFor()
  assert.equal(await button('Edit').isDisabled(), true)
  assert.equal(await button('Delete').isDisabled(), true)
  await context.setOffline(false)
  await button('Delete').click()
  await button('Delete permanently').click()
  await page.getByRole('heading', { name: 'Nothing captured on this day' }).waitFor()
  console.log('PASS login, 390/1440 px layout, keyboard save/focus, revision lost-reply confirmation, original text, copy, offline controls, confirmed deletion.')

  // 3. Offline persistence across reload, a committed create whose acknowledgement is lost, and one reconciled record.
  await context.setOffline(true)
  const localText = 'An offline thought'
  await capture(localText)
  await page.reload()
  await button('Timeline').click()
  await row(localText).getByText('Pending', { exact: true }).waitFor()
  await layout(390)
  const shellPaths = await page.evaluate(async () => {
    const keys = await caches.keys()
    const cache = await caches.open(keys.find(key => key.startsWith('daymote-shell-')))
    return (await cache.keys()).map(r => new URL(r.url).pathname)
  })
  assert.ok(shellPaths.includes('/index.html') && shellPaths.some(path => path.endsWith('.js')))
  assert.ok(shellPaths.every(path => /^\/(assets\/[^/]+\.(js|css)|index\.html|manifest\.webmanifest|[\w-]+\.png)$/.test(path)))

  const attempts = []
  let lostAcknowledgement
  const lost = new Promise(resolve => { lostAcknowledgement = resolve })
  await interceptPosts(async route => {
    attempts.push(route.request().postDataJSON())
    if (attempts.length === 1) {
      // Commit to real SQLite, then lose the reply on its way to the browser.
      assert.equal((await route.fetch()).status(), 201)
      await route.abort()
      lostAcknowledgement()
    } else await route.continue()
  })
  await context.setOffline(false)
  await Promise.race([lost, new Promise((_, reject) => { setTimeout(() => reject(new Error('No committed create on reconnect')), 12000).unref() })])
  await page.getByRole('alert').filter({ hasText: 'try again' }).waitFor()
  await row(localText).getByText('Pending', { exact: true }).waitFor()
  await button('Retry sync').click()
  await row(localText).getByText('Synced', { exact: true }).waitFor()
  assert.equal(attempts.length, 2)
  assert.deepEqual(attempts[0], attempts[1])
  assert.deepEqual(Object.keys(attempts[0]).sort(), ['capture_method', 'captured_at', 'id', 'original_text', 'source'])
  const reconciled = await records()
  assert.equal(reconciled.length, 1)
  assert.deepEqual([reconciled[0].id, reconciled[0].original_text, reconciled[0].source, reconciled[0].capture_method],
    [attempts[0].id, localText, 'web', 'text'])
  assert.equal(Date.parse(reconciled[0].captured_at), Date.parse(attempts[0].captured_at))
  assert.equal(await row(localText).count(), 1)
  await page.unroute(apiRoute)
  console.log('PASS offline reload, shell-only cache, lost acknowledgement, identical payload retry, single reconciled record.')

  // 4. Auth pause, owner isolation at the same origin and same-owner replay after credential rotation.
  const held = 'Retain this pending capture'
  const unavailable = route => route.fulfill({ status: 503, body: '' })
  await interceptPosts(unavailable)
  await capture(held)
  await button('Timeline').click()
  await row(held).getByText('Pending', { exact: true }).waitFor()
  await button('Capture').click()
  await editor.fill('Keep this unfinished draft')
  await page.unroute(apiRoute)
  await context.clearCookies()
  await button('Retry sync').click()
  await page.getByLabel('Owner credential').waitFor()
  assert.equal(await page.getByText(held, { exact: true }).count(), 0)
  await interceptPosts(unavailable)
  await signIn()
  assert.equal(await editor.inputValue(), 'Keep this unfinished draft')
  await button('Timeline').click()
  await row(held).getByText('Pending', { exact: true }).waitFor()
  await signOut()

  await service()
  const other = secret()
  await startBackend(other, otherDb)
  await page.unroute(apiRoute)
  await signIn(other)
  await button('Timeline').click()
  await page.getByRole('heading', { name: 'Nothing captured on this day' }).waitFor()
  assert.equal((await records()).length, 0)
  assert.equal(await row(held).count(), 0)
  await signOut()
  await service()
  const rotated = secret()
  await startBackend(rotated)
  await signIn(rotated)
  await button('Timeline').click()
  await row(held).getByText('Synced', { exact: true }).waitFor()
  const webRecord = (await records()).find(item => item.original_text === held)
  assert.ok(webRecord)
  console.log('PASS 503 retention, session loss, draft recovery, different-owner isolation at the same origin, and same-owner replay after rotation.')

  // 5. Independent authorized client, capture-only creation and the owner's day timeline.
  const independent = await send(phoneHeaders, 'GET', '/' + webRecord.id)
  assert.equal(independent.status, 200)
  assert.deepEqual(await independent.json(), webRecord)
  const phoneDay = await (await send(phoneHeaders, 'GET', '?day=' + today)).json()
  assert.deepEqual(phoneDay.items.filter(item => item.id === webRecord.id), [webRecord])
  const wearHeaders = bearer(await issueDevice('capture'))
  const shortcutHeaders = bearer(await issueDevice('capture'))
  const longA = '  \t' + 'Türkçe İı  العربية 日本語 é 🧪\n\n'.repeat(150) + 'END OF FIRST SEGMENT  '
  const longB = 'Ελληνικά 한국어\r\n'.repeat(150) + 'END OF ORIGINAL  \n'
  const longDisplay = '  Edited on the web\n' + 'Çeşitli  Ελληνικά 한국어 ñ 🌿\n\t'.repeat(300) + 'END OF DISPLAY \t\n'
  const ios = { id: randomUUID(), capture_method: 'text', source: 'ios_shortcut', captured_at: '2026-01-01T11:49:59.999999+03:00', original_text: 'iOS integration thought' }
  const phone = { id: randomUUID(), capture_method: 'dictation', source: 'android', captured_at: '2026-01-01T12:10:00.000001+03:00',
    transcript_segments: [longA, longB], initial_review: { text: 'Android reviewed thought' } }
  const wear = { id: randomUUID(), capture_method: 'dictation', source: 'wear', captured_at: '2026-01-01T12:00:00.000001+03:00',
    transcript_segments: ['Wear integration', 'second accepted segment'] }
  for (const [method, path, body] of [
    ['GET', '?day=2026-01-01', undefined], ['POST', '', phone], ['GET', `/${phone.id}`, undefined],
    ['POST', `/${phone.id}/revisions`, { id: randomUUID(), expected_version: 1, text: 'Unauthenticated edit' }],
    ['DELETE', `/${phone.id}`, undefined],
  ]) {
    const response = await send({ 'Content-Type': 'application/json' }, method, path, body)
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { detail: 'unauthorized' })
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
  }
  const receipts = {}
  for (const [item, headers] of [[ios, shortcutHeaders], [phone, phoneHeaders], [wear, wearHeaders]]) {
    const created = await send(headers, 'POST', '', item)
    assert.equal(created.status, 201)
    receipts[item.id] = await created.json()
    if (headers !== phoneHeaders) assert.deepEqual(Object.keys(receipts[item.id]).sort(), ['captured_at', 'id', 'received_at'])
  }
  for (const denied of [
    await send(wearHeaders, 'GET', '?day=2026-01-01'), await send(wearHeaders, 'GET', `/${wear.id}`),
    await send(wearHeaders, 'GET', `/${webRecord.id}`),
    await send(shortcutHeaders, 'POST', `/${phone.id}/revisions`, { id: randomUUID(), expected_version: 1, text: 'Denied edit' }),
    await send(phoneHeaders, 'DELETE', `/${phone.id}`),
  ]) {
    assert.equal(denied.status, 403)
    assert.deepEqual(await denied.json(), { detail: 'insufficient_scope' })
  }
  await openDay('2026-01-01')
  const phoneRow = page.locator(`.entry[data-id="${phone.id}"]`)
  await row('Android reviewed thought').getByText('Android · Dictation').waitFor()
  await row('Wear integration').getByText('Wear OS · Dictation').waitFor()
  await row(ios.original_text).getByText('iOS Shortcut · Text').waitFor()
  assert.deepEqual(await page.locator('[aria-label="Day timeline"] .drop-text').allTextContents(),
    [ios.original_text, 'Wear integration\nsecond accepted segment', 'Android reviewed thought'])
  assert.equal(await phoneRow.locator('time').getAttribute('datetime'), '2026-01-01T09:10:00.000001Z')
  assert.match(await phoneRow.locator('time').innerText(), /12:10/)
  await phoneRow.locator('summary').click()
  assert.ok(await phoneRow.locator('.original').textContent() === `${longA}\n${longB}`, 'Original transcript differs from the accepted segments')

  await phoneRow.getByRole('button', { name: 'Edit', exact: true }).click()
  const longEditor = phoneRow.getByLabel('Edit text')
  await longEditor.fill(longDisplay)
  assert.ok(await longEditor.inputValue() === longDisplay, 'Edited input differs from the fixture')
  // Another authorized client revises first. The web write is stale and must not overwrite it silently.
  const phoneEdit = await send(phoneHeaders, 'POST', `/${phone.id}/revisions`, { id: randomUUID(), expected_version: 1, text: 'Phone edit first' })
  assert.equal(phoneEdit.status, 201)
  const staleFromPhone = await send(phoneHeaders, 'POST', `/${phone.id}/revisions`, { id: randomUUID(), expected_version: 1, text: 'Stale phone edit' })
  assert.deepEqual([staleFromPhone.status, await staleFromPhone.json()], [409, { detail: 'revision_conflict' }])
  // The conflict triggers a day refresh; listen before clicking so a fast reply cannot be missed.
  const refreshed = page.waitForResponse(response => response.url().includes('/api/v1/memories?day=2026-01-01') && response.ok())
  await button('Save changes').click()
  await page.getByRole('alert').filter({ hasText: 'changed elsewhere' }).waitFor()
  assert.equal(await longEditor.inputValue(), longDisplay)
  await refreshed
  await button('Save changes').click()
  const editedPhone = phoneRow
  await editedPhone.locator('.drop-text').filter({ hasText: 'Edited on the web' }).waitFor()
  const phoneAfter = await (await send(phoneHeaders, 'GET', `/${phone.id}`)).json()
  assert.ok(phoneAfter.current_revision.text === longDisplay, 'Revision differs from the submitted display text')
  assert.deepEqual([phoneAfter.version, phoneAfter.original_transcript, phoneAfter.transcript_segments], [3, `${longA}\n${longB}`, [longA, longB]])
  async function checkLongCopy(control, expected) {
    const clipboardProbe = await page.evaluateHandle(() => {
      const clipboard = navigator.clipboard
      const writeText = clipboard.writeText.bind(clipboard)
      let written
      clipboard.writeText = text => { written = text; return writeText(text) }
      return { written: () => written, restore: () => { delete clipboard.writeText } }
    })
    try {
      await control.click()
      await control.locator('..').getByRole('status').filter({ hasText: 'Copied.' }).waitFor()
      assert.ok(await clipboardProbe.evaluate(probe => probe.written()) === expected, 'Clipboard API input differs from the full text')
      const copied = await page.evaluate(() => navigator.clipboard.readText())
      // Chromium on Windows can return the platform's CRLF representation of plain text.
      const windowsText = process.platform === 'win32' && copied === expected.replace(/\r?\n/g, '\r\n')
      assert.ok(copied === expected || windowsText, 'Platform clipboard differs from the full text')
    } finally {
      await clipboardProbe.evaluate(probe => probe.restore())
      await clipboardProbe.dispose()
    }
  }
  await checkLongCopy(editedPhone.getByRole('button', { name: 'Copy', exact: true }), longDisplay)
  await checkLongCopy(button('Copy day'), (await records('2026-01-01')).map(display).join('\n\n'))
  console.log('PASS independent phone read of the web entry, capture-only creates without archive access, accepted segments, UTC/Istanbul day order, stale revision handling and long clipboard text.')
  const replay = await send(phoneHeaders, 'POST', '', phone)
  assert.equal(replay.status, 200)
  assert.deepEqual(await replay.json(), phoneAfter)
  const wearReplay = await send(wearHeaders, 'POST', '', wear)
  assert.deepEqual([wearReplay.status, await wearReplay.json()], [200, receipts[wear.id]])
  await editedPhone.getByRole('button', { name: 'Delete', exact: true }).click()
  await button('Delete permanently').click()
  await editedPhone.waitFor({ state: 'detached' })
  const deletedReplay = await send(phoneHeaders, 'POST', '', phone)
  assert.equal(deletedReplay.status, 409)
  assert.deepEqual(await deletedReplay.json(), { detail: 'memory_deleted' })
  assert.equal((await records('2026-01-01')).some(item => item.id === phone.id), false)
  await button('Today').click()
  console.log('PASS exact replay after an edit, capture-only replay receipt, owner deletion and tombstone.')

  // 6. A terminal server rejection stays local until the owner explicitly discards it.
  let conflictAttempts = 0
  const csrf = await page.evaluate(() => JSON.parse(sessionStorage.getItem('daymote.session')).csrf)
  await interceptPosts(async route => {
    conflictAttempts++
    const pending = route.request().postDataJSON()
    assert.equal((await context.request.delete(`${endpoint}/${pending.id}`, {
      headers: { Origin: origin, 'X-CSRF-Token': csrf },
    })).status(), 204)
    return route.continue()
  })
  await capture('Terminal conflict')
  await button('Timeline').click()
  await row('Terminal conflict').getByText('Needs attention', { exact: true }).waitFor()
  await row('Terminal conflict').getByText('deleted on the server').waitFor()
  await button('Retry sync').click()
  await button('Retry sync').waitFor()
  assert.equal(conflictAttempts, 1)
  await button('Discard local copy').click()
  await button('Confirm discard').click()
  await row('Terminal conflict').waitFor({ state: 'detached' })
  await page.unroute(apiRoute)
  await signOut()
  assert.deepEqual(errors, [])
  console.log('PASS terminal conflict, explicit discard, clean logout, no uncaught page errors.')
  await verifyMedia(context, origin, rotated)
} finally {
  await context?.close()
  await server?.close()
  await service?.()
  for (const db of [primaryDb, otherDb]) {
    for (const suffix of ['', '-shm', '-wal', '-journal', '.daymote-lock']) await rm(db + suffix, { force: true })
    // The API keeps each database's private media root beside it (SP3.1).
    await rm(db.replace(/\.sqlite3$/, '-media'), { recursive: true, force: true })
  }
  await rmdir(directory)
}
