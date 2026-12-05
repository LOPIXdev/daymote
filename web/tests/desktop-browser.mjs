import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { reviewConfirmation, reviewDenseDay, reviewMixedDay, verifyWorkerFallback } from './responsive-browser.mjs'

const fixture = name => readFile(new URL('../../backend/tests/fixtures/sp34/' + name, import.meta.url))

export async function verifyDesktop(context, origin, credential, root, phoneHeaders) {
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const endpoint = origin + '/api/v1/memories'
  const errors = []
  const nativeRanges = []
  const posts = []
  const observeNative = request => {
    if (request.serviceWorker() && request.url().startsWith(endpoint) && request.url().endsWith('/content')) nativeRanges.push(request)
  }
  context.on('request', observeNative)
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (request.url() === endpoint && request.method() === 'POST') posts.push(request.postDataJSON())
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const link = name => page.getByRole('link', { name, exact: true })
  const target = page.getByRole('group', { name: 'Paste or drop an attachment' })
  const card = id => page.locator('.journal-cards [data-id="' + id + '"]')
  const content = memory => endpoint + '/' + memory.id + '/assets/' + memory.assets[0].id + '/content'
  const csrf = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('daymote.session')).csrf)
  const day = '2026-02-13'
  const stamp = hour => new Date(day + 'T' + hour + ':00:00Z')

  async function showMedia() {
    await link('Capture').click()
    if (!await page.locator('.media-composer').isVisible()) await button('Media').click()
  }
  async function archive() {
    await page.evaluate(day => { location.hash = '#archive/' + day }, day)
    await page.locator('#journal-date [datetime="' + day + '"]').waitFor()
  }
  async function input(target, operation, files = [], plain = '', emptyDrop = false) {
    return target.evaluate((node, { operation, files, plain, emptyDrop }) => {
      const data = new DataTransfer()
      if (plain) data.setData('text/plain', plain)
      for (const { name, type, bytes } of files) data.items.add(new File([Uint8Array.from(bytes)], name, { type }))
      const event = operation === 'paste' ? new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })
        : new DragEvent(operation, { bubbles: true, cancelable: true, dataTransfer: data })
      if (emptyDrop) Object.defineProperty(data, 'types', { value: ['Files'] })
      return !node.dispatchEvent(event)
    }, { operation, files: files.map(file => ({ ...file, bytes: [...file.bytes] })), plain, emptyDrop })
  }
  async function receipt(id) {
    await link('Settings').click()
    await page.locator('[role=status][data-id="' + id + '"]').filter({ hasText: 'Latest media receipt · Synced' }).waitFor()
  }
  async function sendMedia(type) {
    const sent = page.waitForRequest(request => request.url() === endpoint && request.method() === 'POST'
      && request.postDataJSON().assets?.[0]?.kind === type)
    await button('Send').click()
    const memory = (await sent).postDataJSON()
    await receipt(memory.id)
    return memory
  }
  async function exact(memory, bytes) {
    const response = await page.request.get(content(memory), { headers: { 'X-CSRF-Token': await csrf() } })
    assert.equal(response.status(), 200)
    assert.equal(response.headers()['cache-control'], 'no-store')
    assert.deepEqual(await response.body(), bytes)
    assert.equal(memory.assets[0].sha256, createHash('sha256').update(bytes).digest('hex'))
  }

  try {
    await page.clock.setFixedTime(new Date())
    await page.addInitScript(() => {
      const create = URL.createObjectURL.bind(URL)
      const revoke = URL.revokeObjectURL.bind(URL)
      window.originalURLs = []
      URL.createObjectURL = blob => { const url = create(blob); window.originalURLs.push(url); return url }
      URL.revokeObjectURL = url => { window.originalURLs = window.originalURLs.filter(value => value !== url); revoke(url) }
    })
    await page.goto(origin)
    await page.getByLabel('Owner credential').fill(credential)
    await button('Sign in').click()
    await link('Capture').click()
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    const text = 'Compare the screenshot, audio and clip in capture order.'
    const editor = page.getByLabel('Your thought')
    assert.equal(await input(editor, 'paste', [], text), false)
    await page.clock.setFixedTime(stamp('14'))
    await editor.fill(text)
    const textSent = page.waitForResponse(response => response.url() === endpoint && response.request().method() === 'POST' && response.ok())
    await button('Send').click()
    const textRecord = await (await textSent).json()

    await button('Media').focus()
    await button('Media').press('Enter')
    await page.keyboard.press('Tab')
    assert.equal(await target.evaluate(node => node === document.activeElement), true)
    const photo = Buffer.from(await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 540
      canvas.height = 265
      const draw = canvas.getContext('2d')
      draw.fillStyle = '#f2efe3'
      draw.fillRect(0, 0, 540, 265)
      draw.fillStyle = '#354c3c'
      draw.fillRect(0, 0, 540, 46)
      draw.fillStyle = '#ffffff'
      draw.font = '18px sans-serif'
      draw.fillText('Synthetic capture fixture', 24, 29)
      for (const [index, height] of [38, 95, 62, 122, 88, 148].entries()) {
        draw.fillStyle = index % 2 ? '#607c67' : '#94a777'
        draw.fillRect(36 + index * 79, 222 - height, 44, height)
      }
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      return [...new Uint8Array(await blob.arrayBuffer())]
    }))
    const screenshot = { name: 'image.png', type: 'image/png', bytes: photo }
    assert.equal(await input(target, 'paste'), false)
    await page.getByRole('alert').filter({ hasText: 'No image to paste' }).waitFor()
    assert.equal(await input(target, 'paste', [screenshot], 'Mixed content'), true)
    await page.getByRole('alert').filter({ hasText: 'Paste one image by itself' }).waitFor()
    assert.equal(await input(target, 'drop', [screenshot, screenshot]), true)
    await page.getByRole('alert').filter({ hasText: 'Drop one photo' }).waitFor()
    assert.equal(await input(target, 'drop', [], '', true), true)
    assert.equal(await input(target, 'dragover', [], 'ordinary text'), false)
    assert.equal(await input(page.locator('main > h1'), 'dragover', [screenshot]), false)
    assert.equal(await input(target, 'drop', [{ name: 'synthetic.pdf', type: 'application/pdf', bytes: Buffer.from('%PDF fixture') }]), true)
    await page.getByRole('alert').filter({ hasText: 'Use a supported photo' }).waitFor()
    assert.equal(await target.evaluate(node => node === document.activeElement), true)
    assert.equal(await input(target, 'paste', [{ name: 'shape.svg', type: 'image/svg+xml', bytes: Buffer.from('<svg></svg>') }]), true)
    await page.getByRole('alert').filter({ hasText: 'Unsupported format' }).waitFor()

    // MQA-01: Chromium's own keyboard paste from its clipboard after a pointer click on the
    // area's text. The caret then sits in a child element, so the event targets that child.
    // This is the browser paste path, not a Windows Snipping Tool capture.
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 64
      canvas.height = 32
      const draw = canvas.getContext('2d')
      draw.fillStyle = '#607c67'
      draw.fillRect(0, 0, 64, 32)
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    })
    await target.getByText('Paste an image or drop a file', { exact: true }).click()
    assert.equal(await target.evaluate(node => node === document.activeElement), true)
    await page.keyboard.press('ControlOrMeta+V')
    await page.getByRole('img', { name: 'Selected photo preview' }).waitFor()
    assert.match(await page.locator('.attachment-name').textContent(), /^screenshot\.png · /)
    const reviewNote = page.getByLabel('Optional note')
    await page.evaluate(() => navigator.clipboard.writeText('Ordinary pasted note'))
    await reviewNote.click()
    await page.keyboard.press('ControlOrMeta+V')
    assert.equal(await reviewNote.inputValue(), 'Ordinary pasted note')
    await button('Remove attachment').click()
    await target.waitFor()
    assert.equal(posts.length, 1)

    await page.clock.setFixedTime(stamp('15'))
    assert.equal(await input(target, 'paste', [screenshot]), true)
    const preview = page.getByRole('img', { name: 'Selected photo preview' })
    await preview.waitFor()
    assert.equal(posts.length, 1)
    const note = page.getByLabel('Optional note')
    assert.equal(await input(note, 'paste', [screenshot], 'note text'), false)
    await note.fill('Screenshot captured from the desktop target.')
    const previewUrl = await preview.getAttribute('src')
    await context.setOffline(true)
    await page.locator('form.media-composer').evaluate(form => { form.requestSubmit(); form.requestSubmit() })
    await page.getByText('Media saved on this device for delivery.', { exact: true }).waitFor()
    await page.waitForFunction(url => !window.originalURLs.includes(url), previewUrl)
    await archive()
    const pending = page.locator('.journal-cards .entry').filter({ hasText: 'screenshot.png' })
    await pending.getByText('Pending', { exact: true }).waitFor()
    assert.equal(await pending.locator('img, audio, video').count(), 0)
    const imageSent = page.waitForRequest(request => request.url() === endpoint && request.method() === 'POST' && request.postDataJSON().assets?.[0]?.kind === 'image')
    await context.setOffline(false)
    const image = (await imageSent).postDataJSON()
    assert.equal(image.assets[0].display_filename, 'screenshot.png')
    await receipt(image.id)
    assert.equal(posts.filter(post => post.id === image.id).length, 1)
    await exact(image, photo)
    console.log('PASS keyboard-focused synthetic paste/drop, editable-field regression, empty/mixed/multiple/unsupported input, explicit double Send, exact screenshot upload and pending preview cleanup.')

    await showMedia()
    await page.clock.setFixedTime(stamp('16'))
    const audioBytes = await fixture('tone.wav')
    assert.equal(await input(target, 'dragover', [{ name: 'tone.wav', type: '', bytes: audioBytes }]), true)
    assert.equal(await input(target, 'drop', [{ name: 'tone.wav', type: '', bytes: audioBytes }]), true)
    await page.getByRole('heading', { name: 'Review audio' }).waitFor()
    const localPlayer = await page.locator('audio').elementHandle()
    const audioUrl = await localPlayer.getAttribute('src')
    await link('Today').click()
    assert.deepEqual(await localPlayer.evaluate(player => [player.paused, player.getAttribute('src')]), [true, null])
    await page.waitForFunction(url => !window.originalURLs.includes(url), audioUrl)
    await localPlayer.dispose()
    await showMedia()
    const audio = await sendMedia('audio')
    const videoBytes = await fixture('clip.mp4')
    await page.setViewportSize({ width: 390, height: 900 })
    await showMedia()
    await page.clock.setFixedTime(stamp('17'))
    await page.getByLabel('Choose video', { exact: true }).setInputFiles({ name: 'clip.mp4', mimeType: 'video/mp4', buffer: videoBytes })
    await page.getByRole('heading', { name: 'Review video' }).waitFor()
    const video = await sendMedia('video')
    assert.equal(video.captured_at, stamp('17').toISOString())
    await page.clock.setFixedTime(new Date())
    await exact(audio, audioBytes)
    await exact(video, videoBytes)
    // MQA-02: a hard reload bypasses the worker for the new document. Playback must recover
    // without another reload once the page asks the active worker to claim it.
    await page.addInitScript(() => { window.initialController = !!navigator.serviceWorker.controller })
    const cdp = await context.newCDPSession(page)
    await cdp.send('Page.reload', { ignoreCache: true })
    await cdp.detach()
    await page.waitForFunction(() => window.initialController === false)
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    await archive()
    assert.equal(await page.getByText('Playback needs the Daymote service worker.', { exact: false }).count(), 0)
    await card(video.id).waitFor()
    assert.deepEqual(await page.locator('.journal-cards .entry').evaluateAll(rows => rows.map(row => row.dataset.id)),
      [textRecord.id, image.id, audio.id, video.id])
    await card(image.id).scrollIntoViewIfNeeded()
    const displayed = card(image.id).getByRole('img', { name: 'Original photo screenshot.png' })
    await displayed.waitFor()
    await page.waitForFunction(() => [...document.images].some(img => img.alt === 'Original photo screenshot.png' && img.naturalWidth === 540))
    const firstPhotoUrl = await displayed.getAttribute('src')
    await page.setViewportSize({ width: 390, height: 310 })
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await page.waitForFunction(url => !window.originalURLs.includes(url), firstPhotoUrl)
    await page.setViewportSize({ width: 390, height: 900 })
    await card(image.id).scrollIntoViewIfNeeded()
    await displayed.waitFor()
    assert.equal(await page.locator('.journal-cards audio, .journal-cards video').count(), 0)
    await card(audio.id).getByRole('button', { name: 'Open audio player' }).click()
    await card(video.id).getByRole('button', { name: 'Open video player' }).click()
    await page.waitForFunction(() => ['audio', 'video'].every(tag => document.querySelector('.journal-cards ' + tag)?.readyState >= 1))
    assert.deepEqual(await page.locator('.journal-cards audio, .journal-cards video').evaluateAll(players =>
      players.map(player => [player.paused, player.autoplay, player.controls])), [[true, false, true], [true, false, true]])
    for (const memory of [audio, video]) {
      const request = nativeRanges.find(request => request.url() === content(memory))
      assert.ok(request, 'A native media request must pass through the worker')
      const headers = await request.allHeaders()
      assert.equal(headers['x-csrf-token'] === await csrf(), true)
      assert.match(headers.range, /^bytes=/)
      const partial = await request.response()
      assert.equal(partial.status(), 206)
      assert.match((await partial.allHeaders())['content-range'], /^bytes \d+-\d+\/\d+$/)
    }
    const videoPlayer = page.locator('.journal-cards video')
    await videoPlayer.evaluate(async player => {
      await player.play()
      await new Promise(resolve => player.requestVideoFrameCallback(resolve))
      player.pause()
      await new Promise(resolve => { player.addEventListener('seeked', resolve, { once: true }); player.currentTime = player.duration / 2 })
    })
    const headers = { 'X-CSRF-Token': await csrf(), Range: 'bytes=2-15' }
    const partial = await page.request.get(content(video), { headers })
    assert.equal(partial.status(), 206)
    assert.deepEqual(await partial.body(), videoBytes.subarray(2, 16))
    assert.equal((await page.request.head(content(video), { headers })).status(), 206)
    assert.equal((await page.request.get(content(video), { headers: { ...headers, Range: 'bytes=999999-' } })).status(), 416)
    assert.equal((await page.request.get(content(video))).status(), 403)
    assert.equal((await fetch(content(video))).status, 401)
    await reviewMixedDay(page, root)
    console.log('PASS mobile file picker, local audio preview cleanup, mixed-day chronological originals, on-demand non-autoplay native players, worker cookie/CSRF range requests, decoded video frame, seek and exact 206/416 behavior.')
    await reviewDenseDay(page, endpoint, phoneHeaders, day)
    for (const [memory, bytes] of [[image, photo], [audio, audioBytes], [video, videoBytes]]) {
      const response = await fetch(content(memory), { headers: phoneHeaders })
      assert.equal(response.status, 200)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
    }
    console.log('PASS 360/390/768/1024/1440 px mixed-day controls, keyboard skip, reduced motion, 16-entry multilingual day order and independent phone credential readback of web originals.')

    const detachedPlayer = await videoPlayer.elementHandle()
    await card(image.id).getByRole('link', { name: 'Open entry' }).click()
    assert.deepEqual(await detachedPlayer.evaluate(player => [player.paused, player.getAttribute('src')]), [true, null])
    await detachedPlayer.dispose()
    await page.route(content(image), route => route.fulfill({ status: 500, body: '' }))
    // Wait for the entry reload so the failure below belongs to the refreshed card, not the one it replaces.
    await Promise.all([page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/memories/' + image.id)
      && response.request().method() === 'GET' && response.ok()), button('Refresh').click()])
    await page.getByText('Photo unavailable.', { exact: false }).waitFor()
    await page.unroute(content(image))
    await button('Retry photo').click()
    await page.getByRole('img', { name: 'Original photo screenshot.png' }).waitFor()
    const downloadEvent = page.waitForEvent('download')
    await button('Download original').click()
    const download = await downloadEvent
    assert.equal(download.suggestedFilename(), 'screenshot.png')
    assert.deepEqual(await readFile(await download.path()), photo)
    await download.delete()
    await reviewConfirmation(page, context, root)
    console.log('PASS mobile safe-area insets, fitting delete dialog, initial Cancel focus, keyboard navigation, Escape and trigger focus restoration.')
    await button('Delete entry').click()
    await button('Delete permanently').click()
    await page.getByText('This entry is no longer in your journal.', { exact: true }).waitFor()
    const back = link('Back to journal')
    assert.equal(await back.getAttribute('href'), '#archive/' + day)
    assert.equal(await back.evaluate(node => node === document.activeElement), true)
    assert.equal((await page.request.get(content(image), { headers: { 'X-CSRF-Token': await csrf() } })).status(), 404)
    await archive()
    await card(video.id).getByRole('link', { name: 'Open entry' }).click()
    await button('Open video player').waitFor()
    await context.clearCookies()
    await button('Open video player').click()
    await page.getByLabel('Owner credential').waitFor()
    assert.equal(await page.locator('audio, video, .journal-assets').count(), 0)
    assert.equal(await page.evaluate(() => window.originalURLs.length), 0)
    const cachedOriginals = await page.evaluate(async () => {
      const entries = await Promise.all((await caches.keys()).map(async key => (await caches.open(key)).keys()))
      return entries.flat().some(request => new URL(request.url).pathname.startsWith('/api/'))
    })
    assert.equal(cachedOriginals, false)
    assert.deepEqual(errors, [])
    console.log('PASS authenticated original download, original read error/retry, confirmed deletion with 404, player release, stale-session media lock and shell-only caches.')
    await verifyWorkerFallback(origin, credential, video.id, videoBytes)
  } finally {
    context.off('request', observeNative)
    await context.setOffline(false)
    await page.close()
  }
}
