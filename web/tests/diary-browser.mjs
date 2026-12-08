// UX.1 living-diary browser checks. Run after the production build, from web/ via npm run test:diary.
// Uses a disposable database and media root, synthetic memories only, and the production preview. No owner data is read.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const root = fileURLToPath(new URL('../../', import.meta.url))
const apiPort = process.env.DAYMOTE_TEST_API_PORT ?? '18473'
const webPort = 18474
const origin = `http://127.0.0.1:${webPort}`
const directory = await mkdtemp(join(tmpdir(), 'daymote-diary-'))
const python = join(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
const db = join(directory, 'diary.sqlite3')
const owner = randomBytes(32).toString('base64url')
let service, server, browser

async function start() {
  const { stdout } = await promisify(execFile)(python, ['-m', 'backend.admin', '--db', db, 'issue-device', 'phone'], { cwd: root, windowsHide: true })
  const phone = JSON.parse(stdout).token
  const proc = spawn(python, ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', apiPort, '--no-access-log'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, DAYMOTE_WEB_ORIGIN: origin, DAYMOTE_SECURE_COOKIE: 'false', DAYMOTE_OWNER_SECRET: owner, DAYMOTE_DB_PATH: db,
      DAYMOTE_MEDIA_ROOT: join(directory, 'media'), DAYMOTE_JOURNAL_ZONE: 'Europe/Istanbul' },
  })
  const stopped = once(proc, 'exit')
  service = async () => { proc.kill(); await stopped }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out starting the test API')), 15000)
    proc.stderr.on('data', chunk => { if (String(chunk).includes('Uvicorn running on')) { clearTimeout(timer); resolve() } })
    proc.once('exit', () => reject(new Error('Test API stopped. Check port ' + apiPort)))
  })
  const target = `http://127.0.0.1:${apiPort}`
  server = await preview({ root: join(root, 'web'), logLevel: 'error', preview: { host: '127.0.0.1', port: webPort, strictPort: true,
    proxy: { '^/api/v1(?:/|[?]|$)': target, '^/health(?:[?]|$)': target } } })
  return phone
}

async function seed(phone) {
  const api = origin + '/api/v1/memories'
  const headers = { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' }
  const post = async body => { const r = await fetch(api, { method: 'POST', headers, body: JSON.stringify(body) }); assert.equal(r.status, 201); return r.json() }
  const fixture = name => readFile(join(root, 'backend/tests/fixtures/sp34', name))
  const now = Date.now()
  const at = (days, hours) => new Date(now - days * 864e5 - hours * 36e5).toISOString().replace(/[.]\d+Z$/, 'Z')
  const media = async (when, kind, bytes, mime, name, text) => {
    const asset = { id: randomUUID(), kind, mime_type: mime, display_filename: name, size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    const memory = { id: randomUUID(), source: 'android', capture_method: 'media_import', captured_at: when, assets: [asset], ...(text ? { original_text: text } : {}) }
    await post(memory)
    assert.equal((await fetch(`${api}/${memory.id}/assets/${asset.id}/content`, { method: 'PUT', headers: { ...headers, 'Content-Type': mime }, body: bytes })).status, 201)
    assert.equal((await fetch(`${api}/${memory.id}/finalize`, { method: 'POST', headers })).status, 200)
  }
  const text = (when, original_text) => post({ id: randomUUID(), source: 'android', capture_method: 'text', captured_at: when, original_text })
  const long = Array.from({ length: 9 }, (_, i) => `Paragraph ${i + 1}. We walked down to the water after the rain, İstanbul smelled of wet stone and simit.`).join('\n\n')
  await text(at(0, 6), 'Coffee on the balcony. The light came through the washing line like a harp.')
  await media(at(0, 5), 'image', await fixture('photo.png'), 'image/png', 'balcony.png', 'Photo from the balcony this morning.')
  await media(at(0, 4), 'audio', await fixture('tone.wav'), 'audio/wav', 'voice.wav')
  await media(at(0, 3), 'video', await fixture('clip.mp4'), 'video/mp4', 'clip.mp4')
  await text(at(0, 2), long)
  await text(at(1, 3), 'Yesterday: quiet. Read two chapters.')
  await text(at(400, 8), 'A year ago: first snow.')
}

const day = (offset) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - offset * 864e5))
  return parts
}

try {
  await seed(await start())
  browser = await chromium.launch(process.env.DAYMOTE_TEST_BROWSER ? { executablePath: process.env.DAYMOTE_TEST_BROWSER } : { channel: 'chrome' })
  const newPage = async (options = {}) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const requests = []
    page.on('request', request => { if (request.url().includes('/api/v1/')) requests.push(request.url()) })
    await page.goto(origin + '/')
    await page.getByLabel('Owner credential').fill(owner)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await page.locator('.cover-hit').waitFor()
    return { context, page, errors, requests }
  }
  const state = page => page.locator('.book').getAttribute('data-state')
  const settled = page => page.waitForFunction(() => !document.querySelector('.leaf, .ghost'), undefined, { timeout: 8000 })

  {
    const { context, page, errors, requests } = await newPage()
    assert.equal(await state(page), 'closed', 'the authenticated home is the closed cover')
    assert.deepEqual(await page.locator('.cover-label').allTextContents(), ['About', 'How to use', 'Sample diary'])
    assert.equal(await page.locator('.cover-label').first().evaluate(link => document.elementFromPoint(
      link.getBoundingClientRect().x + 6, link.getBoundingClientRect().y + link.getBoundingClientRect().height / 2)?.closest('a') === link), true,
      'the cover labels sit above the open-the-diary hit area')
    for (const [label, hash] of [['About', '#about'], ['How to use', '#how-to'], ['Sample diary', '#sample']]) {
      await page.goto(origin + '/#cover')
      await page.getByRole('link', { name: label, exact: true }).click()
      await page.waitForFunction(h => location.hash === h, hash)
      await page.waitForFunction(() => document.querySelector('.book')?.dataset.state === 'open')
      await settled(page)
      assert.ok((await page.locator('.page-body').first().textContent()).length > 40, label + ' has page content')
    }
    assert.ok(await page.locator('audio').count() >= 1, 'the sample diary has real players')
    await page.goto(origin + '/#cover')
    await page.locator('.cover-hit').click()
    await page.waitForFunction(() => location.hash === '#today')
    await settled(page)
    assert.equal(await state(page), 'open')
    // The archive derives months from the range query and never loops on it.
    await page.waitForTimeout(1500)
    assert.ok(requests.filter(url => url.includes('from_day=')).length <= 4, 'the month read is not repeated: ' + requests.filter(url => url.includes('from_day=')).length)
    // Turning, in either direction, ends on a stable page.
    await page.keyboard.press('ArrowRight'); await settled(page)
    assert.match(await page.locator('.pager').textContent(), /pages 3/i)
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
    await settled(page)
    const last = async () => { const [, from, to, total] = /pages (\d+).(\d+) of (\d+)/i.exec(await page.locator('.pager').textContent()) ?? []; return { from: +from, to: +to, total: +total } }
    const end = await last()
    assert.ok(end.total >= 3 && end.to === end.total, 'repeated turning stops on the last page')
    // Text selection inside a page does not turn it.
    await page.locator('.t-hand').first().dblclick(); await page.waitForTimeout(900)
    assert.deepEqual(await last(), end)
    // The last click on the archive decides what is shown.
    const yesterday = day(1)
    for (const target of [day(0), yesterday, day(0), yesterday]) await page.evaluate(d => { location.hash = d === new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date()) ? '#today' : '#archive/' + d }, target)
    await settled(page)
    assert.equal(await page.locator('h2.t-title time').first().getAttribute('datetime'), yesterday)
    // A distant jump goes through the date picker and lands on exactly that day.
    await page.locator('input[aria-label="Journal day"]').fill(day(400))
    await page.waitForFunction(d => location.hash === '#archive/' + d, day(400))
    await settled(page)
    assert.equal(await page.locator('h2.t-title time').first().getAttribute('datetime'), day(400))
    // Original and refined views.
    await page.getByRole('link', { name: 'Refined Journal' }).click()
    await page.waitForFunction(() => location.hash.endsWith('?view=refined'))
    await page.getByRole('link', { name: 'Original Timeline' }).click()
    await page.waitForFunction(() => !location.hash.includes('view=refined'))
    // Capture: write, send, return to the diary with the new memory on the page.
    await page.goto(origin + '/#today'); await settled(page)
    await page.getByRole('link', { name: 'Write' }).first().click()
    await page.getByLabel('Your thought').fill('A synthetic diary line from the browser check.')
    await page.getByRole('button', { name: /^Send/ }).click()
    await page.waitForFunction(() => location.hash === '#today')
    await page.getByText('A synthetic diary line from the browser check.').first().waitFor()
    // Playback: the cassette reels turn only while the real player plays.
    await page.goto(origin + '/#today'); await settled(page)
    await page.waitForTimeout(500)
    // The diary is on its last page after the capture, so look backwards for the day's cassette.
    for (let i = 0; i < 4; i++) {
      if (await page.getByRole('button', { name: /Open audio player/i }).waitFor({ timeout: 2500 }).then(() => true, () => false)) break
      await page.keyboard.press('ArrowLeft'); await settled(page)
    }
    await page.getByRole('button', { name: /Open audio player/i }).click()
    const audio = page.locator('.cassette audio')
    await audio.waitFor()
    assert.equal(await page.locator('.cassette-art .reel[data-playing]').count(), 0, 'reels rest while paused')
    await audio.evaluate(player => player.play())
    await page.waitForFunction(() => document.querySelectorAll('.cassette-art .reel[data-playing]').length === 2)
    assert.deepEqual(errors, [])
    await context.close()
  }

  {
    // UX.2 login: no rope, truthful privacy copy, and a demo entry that is honestly unavailable (not a control).
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    await page.goto(origin + '/')
    await page.getByLabel('Owner credential').waitFor()
    assert.equal(await page.locator('.login-string, .eyelet').count(), 0, 'the rope and its eyelet are gone')
    assert.equal(await page.getByText('Nothing leaves this device').count(), 0, 'the inaccurate privacy claim is gone')
    const demo = page.locator('.demo-stub')
    await demo.getByText('Enter the demo').waitFor()
    await demo.getByText('60-minute temporary session').waitFor()
    await demo.getByText('No account needed. Your changes are temporary.').waitFor()
    await demo.getByText('Coming soon').waitFor()
    assert.equal(await demo.locator('a, button, input, [tabindex], [role="button"], [role="link"]').count(), 0, 'the demo stub offers no control')
    assert.equal(await page.locator('.brand-plate .brandmark').isVisible(), true, 'the horizontal brandmark is shown on the login bar')
    await context.close()
  }

  {
    // UX.2 desktop: archive tabs stay anchored to the left edge while hovered, the ribbons stay on screen.
    const { context, page, errors } = await newPage()
    await page.locator('.cover-hit').click()
    await page.waitForFunction(() => location.hash === '#today')
    await settled(page)
    const tab = page.locator('.folder-tab').nth(2)
    const rest = await tab.boundingBox()
    await tab.hover(); await page.waitForTimeout(700)
    const hot = await tab.boundingBox()
    assert.ok(hot.x <= 0 && rest.x <= 0, `the folder reaches the screen edge at rest (${rest.x}) and on hover (${hot.x})`)
    assert.ok(hot.width > rest.width, 'hover widens the folder')
    assert.ok(Math.abs(hot.y - rest.y) < 1.5 && hot.height === rest.height, 'neighbours and the tab itself do not shift')
    await page.keyboard.press('Tab')
    for (const label of ['Original Timeline', 'Refined Journal']) {
      const box = await page.getByRole('link', { name: label }).boundingBox()
      assert.ok(box.x + box.width <= 1440 && box.width > 40, label + ' ribbon is on screen')
    }
    assert.equal(await page.getByRole('link', { name: 'Original Timeline' }).evaluate(el => getComputedStyle(el).writingMode), 'horizontal-tb', 'ribbon labels read horizontally')
    // Hand-drawn navigation: no default purple underlined links.
    await page.locator('.t-hand').first().click()
    await page.locator('a[href^="#entry/"]').first().click()
    await page.waitForFunction(() => location.hash.startsWith('#entry/'))
    const back = page.getByRole('link', { name: 'Back to journal' })
    await back.waitFor()
    assert.equal(await back.evaluate(el => getComputedStyle(el).textDecorationLine), 'none', 'Back to journal is an ink link, not a default underline')
    assert.equal(await back.locator('svg.hand-arrow').count(), 1, 'a hand-drawn arrow')
    assert.equal(await page.locator('.loose-sheet').getByRole('button', { name: 'Refresh' }).locator('svg.hand-refresh').count(), 1, 'a hand-drawn refresh')
    assert.deepEqual(errors, [])
    await context.close()
  }

  for (const width of [320, 360, 390, 430]) {
    // UX.2 phone: readable Archive tab, modal drawer, density, capture, no overflow, no loss.
    const height = width === 320 ? 640 : 844
    const { context, page, errors } = await newPage({ viewport: { width, height }, isMobile: true, hasTouch: true })
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth)
    await page.locator('.cover-hit').tap()
    await page.waitForFunction(() => location.hash === '#today')
    await settled(page)
    const toggle = page.locator('.archive-toggle')
    const style = await toggle.evaluate(el => ({ mode: getComputedStyle(el).writingMode, transform: getComputedStyle(el).transform }))
    assert.deepEqual(style, { mode: 'horizontal-tb', transform: 'none' }, 'the Archive label is naturally readable')
    assert.ok((await toggle.boundingBox()).y <= 1, 'the Archive tab hangs from the top edge')
    await toggle.tap()
    await page.locator('.archive.open').waitFor()
    await page.waitForTimeout(500)
    assert.equal(await page.evaluate(() => document.querySelector('.stage').inert && document.querySelector('.tray').inert), true, 'the page behind the drawer is inert')
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'archive-close', 'focus moves into the drawer')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('.archive.open'))
    assert.equal(await page.evaluate(() => document.activeElement?.className.includes('archive-toggle')), true, 'focus returns to the Archive tab')
    assert.equal(await page.locator('.archive').evaluate(el => el.inert), true, 'a closed drawer is not reachable')
    await toggle.tap()
    await page.locator('.archive.open').waitFor()
    await page.waitForTimeout(500)
    await page.locator('.folder[data-open] .slip').nth(1).tap()
    await page.waitForFunction(() => !document.querySelector('.archive.open') && location.hash.startsWith('#archive/'))
    await settled(page)
    assert.equal(await page.locator('.book').getAttribute('data-mode'), 'single')
    assert.ok(await overflow(), 'no horizontal overflow on the notebook')
    assert.equal(await page.getByRole('link', { name: 'Original Timeline' }).evaluate(el => getComputedStyle(el).writingMode), 'horizontal-tb', 'phone ribbons read horizontally')
    await page.goto(origin + '/#today'); await settled(page)
    // Density: short memories share the first page, and the day takes few pages without losing anything.
    assert.ok(await page.locator('.pg .head').count() >= 2, 'at least two memories share the first phone page')
    const total = Number(/of (\d+)/.exec(await page.locator('.pager').textContent())?.[1])
    assert.ok(total >= 3 && total <= 7, 'a long day paginates compactly: ' + total)
    // Rapid navigation settles on the last page and shows the end of the long text.
    for (let i = 0; i < total + 2; i++) await page.keyboard.press('ArrowRight')
    await settled(page)
    assert.match(await page.locator('.pager').textContent(), new RegExp(`page ${total} of ${total}`, 'i'))
    // Capture on a phone: even tool row with touch-sized targets, text save returns to the diary.
    await page.getByRole('link', { name: 'Write' }).first().tap()
    await page.getByLabel('Your thought').waitFor()
    for (const tool of await page.locator('.tool-rail .tool').all()) assert.ok((await tool.boundingBox()).height >= 44, 'tool targets are touch sized')
    assert.ok(await overflow(), 'no horizontal overflow in capture')
    await page.getByLabel('Your thought').fill('Phone line ' + width)
    await page.getByRole('button', { name: /^Send/ }).tap()
    await page.waitForFunction(() => location.hash === '#today')
    await page.getByText('Phone line ' + width).first().waitFor()
    assert.ok(await overflow(), 'no horizontal overflow after saving')
    assert.deepEqual(errors, [])
    await context.close()
  }

  {
    // Reduced motion: no turning leaves or ghosts, and navigation still works.
    const { context, page, errors } = await newPage({ reducedMotion: 'reduce' })
    await page.locator('.cover-hit').click()
    await page.waitForFunction(() => location.hash === '#today')
    await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(150)
    assert.equal(await page.locator('.leaf, .ghost').count(), 0)
    assert.match(await page.locator('.pager').textContent(), /pages 3/i)
    assert.deepEqual(errors, [])
    await context.close()
  }

  {
    // Phone: one page at a time, an archive drawer, and no horizontal overflow.
    const { context, page, errors } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
    assert.equal(await page.locator('.book').getAttribute('data-mode'), 'single')
    await page.locator('.cover-hit').tap()
    await page.waitForFunction(() => location.hash === '#today')
    await settled(page)
    await page.locator('.archive-toggle').tap()
    await page.locator('.archive.open').waitFor()
    await page.touchscreen.tap(370, 420)
    await page.waitForFunction(() => !document.querySelector('.archive.open'))
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.deepEqual(errors, [])
    await context.close()
  }
  console.log('PASS living diary: cover, intro sections, day navigation, turning, capture, playback, reduced motion and phone layout.')
} finally {
  await browser?.close()
  await server?.close()
  await service?.()
  // The API releases its lock files just after it exits. A leftover temporary directory must never hide a real failure.
  await new Promise(resolve => setTimeout(resolve, 500))
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => undefined)
}
