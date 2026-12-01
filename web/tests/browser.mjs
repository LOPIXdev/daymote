// Run after the production build, from web/ via npm run test:browser.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const root = fileURLToPath(new URL('../../', import.meta.url))
const previewPort = 18474
const origin = `http://127.0.0.1:${previewPort}`
const apiPort = process.env.DAYMOTE_TEST_API_PORT ?? '18473'
const directory = await mkdtemp(join(tmpdir(), 'daymote-browser-'))
const secret = () => randomBytes(32).toString('base64url')
const credential = secret()
const python = join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
const primaryDb = join(directory, 'test.sqlite3')
const otherDb = join(directory, 'other.sqlite3')
let server, service, context

async function issueDevice(role) {
  const { stdout } = await promisify(execFile)(python, ['-m', 'backend.admin', '--db', primaryDb, 'issue-device', role],
    { cwd: root, windowsHide: true })
  return JSON.parse(stdout).token
}

async function startBackend(owner, db = primaryDb) {
  const proc = spawn(python, ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', apiPort, '--no-access-log'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, DAYMOTE_WEB_ORIGIN: origin, DAYMOTE_SECURE_COOKIE: 'false', DAYMOTE_OWNER_SECRET: owner,
      DAYMOTE_DB_PATH: db, DAYMOTE_ENABLE_CAPTURE_BRIDGE: 'true' },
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

try {
  await startBackend(credential)
  const target = `http://127.0.0.1:${apiPort}`
  server = await preview({ root: join(root, 'web'), logLevel: 'error', preview: {
    host: '127.0.0.1', port: previewPort, strictPort: true, proxy: { '^/api/v1(?:/|\\?|$)': target, '^/health(?:\\?|$)': target },
  } })
  context = await chromium.launchPersistentContext('', process.env.DAYMOTE_TEST_BROWSER
    ? { executablePath: process.env.DAYMOTE_TEST_BROWSER } : { channel: 'chrome' })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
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
  const row = text => page.locator('.entry').filter({ hasText: text })
  const apiRoute = '**/api/v1/captures'
  async function interceptPosts(handler) {
    await page.route(apiRoute, route => route.request().method() === 'POST' ? handler(route) : route.continue())
  }
  async function records() {
    return page.evaluate(async () => {
      const { csrf } = JSON.parse(sessionStorage.getItem('daymote.session'))
      const response = await fetch('/api/v1/captures', { cache: 'no-store', headers: { 'X-CSRF-Token': csrf } })
      if (!response.ok) throw new Error('Unable to read test records')
      return response.json()
    })
  }

  await page.goto(origin)
  for (const width of [1440, 390]) await layout(width)
  await page.getByLabel('Owner credential').fill('incorrect')
  await button('Sign in').click()
  await page.getByRole('alert').filter({ hasText: 'not accepted' }).waitFor()
  await signIn()
  assert.ok(await page.evaluate(value => ![localStorage, sessionStorage].some(storage =>
    Object.values(storage).some(item => item.includes(value))), credential), 'Owner credential was persisted')
  assert.ok((await context.cookies(`${origin}/api/v1/captures`)).some(cookie => cookie.name === 'daymote_session'))
  await page.waitForFunction(async () => (await indexedDB.databases()).some(db => db.name === 'daymote.pending'))
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  const cdp = await context.newCDPSession(page)
  const { errors: manifestErrors } = await cdp.send('Page.getAppManifest')
  assert.deepEqual(manifestErrors, [])
  const eligibility = await cdp.send('Page.getInstallabilityErrors')
  assert.deepEqual(eligibility.installabilityErrors, [])
  for (const width of [390, 1440]) {
    await button('Capture').click()
    await layout(width)
    await button('Inbox').click()
    await layout(width)
  }

  await button('Capture').click()
  await editor.fill(raw)
  const quotaFailure = await page.evaluateHandle(() => {
    const original = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = () => { throw new DOMException('No space', 'QuotaExceededError') }
    return () => { IDBObjectStore.prototype.add = original }
  })
  await button('Save drop').click()
  await page.getByRole('alert').filter({ hasText: 'Your draft is still here' }).waitFor()
  assert.equal(await editor.inputValue(), raw)
  assert.equal((await records()).length, 0)
  await quotaFailure.evaluate(restore => restore())
  await quotaFailure.dispose()
  await capture(raw)
  await button('Inbox').click()
  const original = row(raw.trim())
  await original.getByText('Synced', { exact: true }).waitFor()
  await original.getByRole('button', { name: 'Edit', exact: true }).click()
  assert.equal(await original.getByLabel('Edit text').evaluate(input => input === document.activeElement), true)
  await original.getByLabel('Edit text').fill('Edited browser thought')
  await button('Save changes').click()
  await original.locator('.drop-text').filter({ hasText: 'Edited browser thought' }).waitFor()
  await original.locator('summary').click()
  assert.equal(await original.locator('.original').textContent(), raw)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  await button('Copy inbox').click()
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
  await page.getByRole('heading', { name: 'Your inbox is empty' }).waitFor()
  console.log('PASS login, 390/1440 px layout, keyboard save/focus, edit/raw, copy, offline controls, confirmed deletion.')

  await context.setOffline(true)
  const localText = 'An offline thought'
  await capture(localText)
  await page.reload()
  await button('Inbox').click()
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
  const reconciled = await records()
  assert.equal(reconciled.length, 1)
  assert.deepEqual([reconciled[0].id, reconciled[0].raw_text, reconciled[0].source, reconciled[0].input_type],
    [attempts[0].id, localText, 'web', 'text'])
  assert.equal(Date.parse(reconciled[0].captured_at), Date.parse(attempts[0].captured_at))
  assert.equal(await row(localText).count(), 1)
  await page.unroute(apiRoute)
  console.log('PASS offline reload, shell-only cache, lost acknowledgement, identical payload retry, single reconciled record.')

  const held = 'Retain this pending capture'
  const unavailable = route => route.fulfill({ status: 503, body: '' })
  await interceptPosts(unavailable)
  await capture(held)
  await button('Inbox').click()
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
  await button('Inbox').click()
  await row(held).getByText('Pending', { exact: true }).waitFor()
  await signOut()

  // A distinct owner at the same origin cannot access or upload the original queue.
  await service()
  const other = secret()
  await startBackend(other, otherDb)
  await page.unroute(apiRoute)
  await signIn(other)
  await button('Inbox').click()
  await page.getByRole('heading', { name: 'Your inbox is empty' }).waitFor()
  assert.equal((await records()).length, 0)
  assert.equal(await row(held).count(), 0)
  await signOut()
  await service()
  // Rotating the credential for the original database retains its owner and queue.
  const rotated = secret()
  await startBackend(rotated)
  await signIn(rotated)
  await button('Inbox').click()
  await row(held).getByText('Synced', { exact: true }).waitFor()
  assert.equal((await records()).filter(item => item.raw_text === held).length, 1)
  console.log('PASS 503 retention, session loss, draft recovery, different-owner isolation at the same origin, and same-owner replay after rotation.')

  const endpoint = `${origin}/api/v1/captures`
  const bearer = token => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' })
  const phoneHeaders = bearer(await issueDevice('phone'))
  const wearHeaders = bearer(await issueDevice('capture'))
  const shortcutHeaders = bearer(await issueDevice('capture'))
  const send = (method, path = '', body, headers = phoneHeaders) => fetch(endpoint + path, {
    method, headers, body: JSON.stringify(body),
  })
  const deviceDrop = (source, input_type, captured_at, raw_text, display = raw_text) => ({
    id: randomUUID(), source, input_type, captured_at, raw_text, text: display,
  })
  const longRaw = '  \t' + 'Türkçe İı  العربية 日本語 e\u0301 🧪\n\n'.repeat(300) + 'END OF ORIGINAL  \n'
  const longDisplay = '  Edited on the web\n' + 'Çeşitli  Ελληνικά 한국어 n\u0303 🌿\n\t'.repeat(300) + 'END OF DISPLAY \t\n'
  const ios = deviceDrop('ios_shortcut', 'voice', '2026-01-01T11:49:59.999999+03:00', 'iOS integration thought')
  const phone = deviceDrop('android', 'voice', '2026-01-01T12:10:00.000001+03:00', longRaw, 'Android reviewed thought')
  const wear = deviceDrop('wear', 'text', '2026-01-01T12:00:00.000001+03:00', 'Wear integration thought')
  for (const [method, path, body] of [
    ['GET', '', undefined], ['POST', '', phone], ['PATCH', `/${phone.id}`, { text: 'Unauthenticated edit' }],
    ['DELETE', `/${phone.id}`, undefined],
  ]) {
    const response = await send(method, path, body, { 'Content-Type': 'application/json' })
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { detail: 'unauthorized' })
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
  }
  for (const [drop, headers] of [[ios, shortcutHeaders], [phone, phoneHeaders], [wear, wearHeaders]]) {
    const created = await send('POST', '', drop, headers)
    assert.equal(created.status, 201)
    if (headers !== phoneHeaders) assert.deepEqual(Object.keys(await created.json()).sort(), ['captured_at', 'id', 'received_at'])
  }
  for (const denied of [
    await send('GET', '', undefined, wearHeaders),
    await send('PATCH', `/${phone.id}`, { text: 'Denied edit' }, shortcutHeaders),
    await send('DELETE', `/${phone.id}`),
  ]) {
    assert.equal(denied.status, 403)
    assert.deepEqual(await denied.json(), { detail: 'insufficient_scope' })
  }
  await page.reload()
  await button('Inbox').click()
  const phoneRow = row('END OF ORIGINAL')
  const sameSession = page.locator('.cluster').filter({ has: phoneRow })
  await phoneRow.getByText('Android · Voice').waitFor()
  await row(wear.text).getByText('Wear OS · Text').waitFor()
  await row(ios.text).getByText('iOS Shortcut · Voice').waitFor()
  assert.equal(await sameSession.locator('.entry').count(), 2)
  assert.deepEqual(await sameSession.locator('.drop-text').allTextContents(), [phone.text, wear.text])
  assert.equal(await phoneRow.locator('time').getAttribute('datetime'), '2026-01-01T09:10:00.000001Z')
  assert.match(await phoneRow.locator('time').innerText(), /12:10/)
  const deviceRecords = (await records()).filter(item => [phone.id, wear.id, ios.id].includes(item.id))
  assert.deepEqual(deviceRecords.map(item => item.id), [phone.id, wear.id, ios.id])
  await phoneRow.getByRole('button', { name: 'Edit', exact: true }).click()
  const longEditor = phoneRow.getByLabel('Edit text')
  await longEditor.fill(longDisplay)
  assert.ok(await longEditor.inputValue() === longDisplay, 'Edited input differs from the fixture')
  await button('Save changes').click()
  const editedPhone = row('Edited on the web')
  await editedPhone.locator('summary').click()
  assert.ok(await editedPhone.locator('.original').textContent() === longRaw, 'Original transcript differs from the fixture')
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
  const expectedInbox = (await records()).map(item => item.text).join('\n\n')
  await checkLongCopy(button('Copy inbox'), expectedInbox)
  console.log('PASS long multilingual input to Chromium clipboard, platform readback for Copy and Copy inbox, and exact original transcript rendering.')
  const replay = await send('POST', '', phone)
  assert.equal(replay.status, 200)
  assert.deepEqual(await replay.json(), { ...deviceRecords[0], text: longDisplay })
  await editedPhone.getByRole('button', { name: 'Delete', exact: true }).click()
  await button('Delete permanently').click()
  await editedPhone.waitFor({ state: 'detached' })
  const deletedReplay = await send('POST', '', phone)
  assert.equal(deletedReplay.status, 409)
  assert.deepEqual(await deletedReplay.json(), { detail: 'capture_deleted' })
  assert.equal((await records()).some(item => item.id === phone.id), false)
  console.log('PASS bearer device payloads in the owner inbox, provenance, UTC/Istanbul time, session boundary, immutable original, edit replay and tombstone.')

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
  await button('Inbox').click()
  await row('Terminal conflict').getByText('Needs attention', { exact: true }).waitFor()
  await button('Retry sync').click()
  await button('Retry sync').waitFor()
  assert.equal(conflictAttempts, 1)
  await button('Discard local copy').click()
  await button('Confirm discard').click()
  await row('Terminal conflict').waitFor({ state: 'detached' })
  await signOut()
  assert.deepEqual(errors, [])
  console.log('PASS terminal conflict, explicit discard, clean logout, no uncaught page errors.')
} finally {
  await context?.close()
  await server?.close()
  await service?.()
  for (const db of [primaryDb, otherDb]) {
    for (const suffix of ['', '-shm', '-wal', '-journal']) await rm(db + suffix, { force: true })
  }
  await rmdir(directory)
}
