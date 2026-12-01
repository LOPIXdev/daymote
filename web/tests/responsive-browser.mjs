import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

export async function reviewMixedDay(page, root) {
  const out = join(root, 'web', 'build', 'sp5.4')
  await mkdir(out, { recursive: true })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true)
  const skip = page.getByRole('button', { name: 'Skip to content' })
  await skip.focus()
  await skip.press('Enter')
  const title = page.getByRole('heading', { name: 'Archive', exact: true })
  assert.equal(await title.evaluate(node => node === document.activeElement), true)
  await page.getByRole('heading', { name: 'Original Timeline' }).waitFor()
  const shots = new Map([[360, 'mixed-day-mobile'], [768, 'mixed-day-tablet'], [1440, 'mixed-day-desktop']])
  for (const width of [360, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1060 })
    await page.evaluate(() => window.scrollTo(0, 0))
    const heading = await title.boundingBox()
    const connection = await page.locator('.connection').boundingBox()
    assert.ok(heading && connection && heading.y - connection.y - connection.height >= 6)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    for (const link of await page.locator('header a').all()) {
      const target = await link.boundingBox()
      assert.ok(target && target.height >= 44 && target.x >= 0 && target.x + target.width <= width)
    }
    const video = await page.locator('.journal-cards video').boundingBox()
    assert.ok(video && video.width >= 260 && video.x + video.width <= width)
    if (shots.has(width)) await page.screenshot({ path: join(out, shots.get(width) + '.png'), fullPage: true, animations: 'disabled' })
  }
}

export async function reviewDenseDay(page, endpoint, phoneHeaders, day) {
  const source = '  İı Ελληνικά العربية 日本語 é 🧪\n\t' + 'ä'.repeat(300) + '\n'.repeat(2)
  let last
  for (let index = 0; index < 12; index++) {
    last = { id: randomUUID(), captured_at: day + 'T14:20:' + String(index).padStart(2, '0') + 'Z',
      source: 'android', capture_method: 'text', original_text: source + index + '  ' }
    const response = await fetch(endpoint, { method: 'POST', headers: phoneHeaders, body: JSON.stringify(last) })
    assert.equal(response.status, 201)
  }
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  const card = page.locator('.journal-cards [data-id="' + last.id + '"]')
  await card.waitFor()
  assert.equal(await page.locator('.journal-cards .entry').count(), 16)
  assert.equal(await card.locator('.original').textContent(), last.original_text)
  await page.setViewportSize({ width: 360, height: 700 })
  await card.scrollIntoViewIfNeeded()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(await card.locator('.original').evaluate(node => node.scrollWidth <= node.clientWidth))
  const phoneRead = await fetch(endpoint + '?day=' + day + '&limit=100', { headers: phoneHeaders })
  assert.equal(phoneRead.status, 200)
  assert.deepEqual((await phoneRead.json()).items.map(item => item.id),
    await page.locator('.journal-cards .entry').evaluateAll(rows => rows.map(row => row.dataset.id)))
}

export async function reviewConfirmation(page, context, root) {
  const opener = page.getByRole('button', { name: 'Delete entry', exact: true })
  const dialog = page.getByRole('dialog', { name: 'Delete this entry?' })
  await page.setViewportSize({ width: 390, height: 420 })
  const cdp = await context.newCDPSession(page)
  try {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 28, right: 12, bottom: 20, left: 12 } })
    assert.deepEqual(await page.locator('.app').evaluate(node => {
      const css = getComputedStyle(node)
      return [css.paddingTop, css.paddingRight, css.paddingBottom, css.paddingLeft]
    }), ['28px', '12px', '20px', '12px'])
    await opener.focus()
    await opener.press('Enter')
    await dialog.waitFor()
    assert.equal(await dialog.getByRole('button', { name: 'Cancel', exact: true }).evaluate(node => node === document.activeElement), true)
    await page.keyboard.press('Tab')
    assert.equal(await dialog.getByRole('button', { name: 'Delete permanently' }).evaluate(node => node === document.activeElement), true)
    await page.keyboard.press('Shift+Tab')
    const box = await dialog.boundingBox()
    assert.ok(box && box.x >= 12 && box.y >= 28 && box.x + box.width <= 378 && box.y + box.height <= 400)
    await page.screenshot({ path: join(root, 'web', 'build', 'sp5.4', 'delete-confirmation.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await opener.evaluate(node => node === document.activeElement), true)
  } finally {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
    await cdp.detach()
    await page.setViewportSize({ width: 390, height: 900 })
  }
}

export async function verifyWorkerFallback(origin, credential, videoId, bytes) {
  const browser = await chromium.launch(process.env.DAYMOTE_TEST_BROWSER
    ? { executablePath: process.env.DAYMOTE_TEST_BROWSER } : { channel: 'chrome' })
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 800 } })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    await page.goto(origin + '/#entry/' + videoId)
    await page.getByLabel('Owner credential').fill(credential)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByText('Playback needs the Daymote service worker.', { exact: false }).waitFor()
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null)
    assert.equal(await page.locator('video').count(), 0)
    const ready = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download original' }).click()
    const download = await ready
    assert.deepEqual(await readFile(await download.path()), bytes)
    await download.delete()
    await page.clock.setFixedTime(new Date('2026-02-15T16:00:00Z'))
    await page.evaluate(() => { location.hash = '#archive/2026-02-14' })
    await page.getByRole('heading', { name: 'Nothing captured on this day' }).waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const next = page.getByRole('link', { name: 'Next day', exact: true })
    await next.focus()
    await next.press('Enter')
    await page.locator('#journal-date time[datetime="2026-02-15"]').waitFor()
    assert.equal(await next.getAttribute('aria-disabled'), 'true')
    assert.equal(await next.evaluate(node => node === document.activeElement), true)
    console.log('PASS private direct route and exact authorized download with service workers blocked, empty mobile Archive and keyboard focus at the date boundary.')
  } finally {
    await browser.close()
  }
}
