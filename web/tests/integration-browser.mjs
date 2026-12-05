// SP7.1 cross-client phase. Chromium drives the production web build against the same disposable API and SQLite
// store the other suites use. Native-style and wearable-style clients are synthetic raw HTTP requests with
// independently issued phone and capture credentials: they are fixtures, not a running APK or watch.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function verifyIntegration(context, origin, credential, phoneHeaders, independentHeaders, wearHeaders, root) {
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const api = origin + '/api/v1/memories'
  const day = '2026-03-21'
  const screenshots = join(root, 'web', 'build', 'sp7.1')
  await mkdir(screenshots, { recursive: true })
  const call = (headers, method, path = '', body) => fetch(api + path, { method,
    headers: { ...headers, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const fixture = name => readFile(join(root, 'backend/tests/fixtures/sp34', name))
  const manifest = (bytes, kind, mime, name) => ({ id: randomUUID(), kind, mime_type: mime, display_filename: name,
    size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
  const button = name => page.getByRole('button', { name, exact: true })
  const link = name => page.getByRole('link', { name, exact: true })
  const card = id => page.locator('.journal-cards [data-id="' + id + '"]')
  const order = () => page.locator('.journal-cards .entry').evaluateAll(rows => rows.map(row => row.dataset.id))
  const dayRecords = async headers => {
    const response = await call(headers, 'GET', '?day=' + day)
    assert.equal(response.status, 200)
    return (await response.json()).items
  }
  async function refresh() {
    await Promise.all([page.waitForResponse(response => response.url().includes('/api/v1/memories?day=' + day) && response.ok()),
      button('Refresh').click()])
  }
  async function noOverflow(width) {
    await page.setViewportSize({ width, height: 900 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Horizontal overflow at ' + width)
  }

  try {
    // 1. Web owner signs in at desktop width and captures text through the Capture screen (clock fixed to the day).
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.clock.setFixedTime(new Date(day + 'T15:00:00.000Z'))
    await page.goto(origin + '/#capture')
    await page.getByLabel('Owner credential').fill(credential)
    await button('Sign in').click()
    await link('Archive').waitFor()
    const webText = '  SP7.1 web capture İı 🧪\n second line '
    await link('Capture').click()
    await page.getByLabel('Your thought').fill(webText)
    await page.getByLabel('Your thought').press('Control+Enter')
    let web
    for (let attempt = 0; attempt < 100 && !web; attempt += 1) {
      web = (await dayRecords(independentHeaders)).find(item => item.original_text === webText)
      if (!web) await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.ok(web, 'The web capture did not reach the server')
    assert.equal(web.source, 'web')

    // 2. Native-style phone dictation (stable UUID), wearable-style capture-only text, and phone media records.
    const dictation = { id: randomUUID(), capture_method: 'dictation', source: 'android', captured_at: day + 'T14:00:00.000000Z',
      transcript_segments: ['Phone dictation segment', '  second segment ü\n'] }
    const wear = { id: randomUUID(), capture_method: 'text', source: 'wear', captured_at: day + 'T14:30:00.000000Z',
      original_text: 'Capture-only watch-style text' }
    const first = await call(phoneHeaders, 'POST', '', dictation)
    assert.equal(first.status, 201)
    const firstRecord = await first.json()
    const receipt = await call(wearHeaders, 'POST', '', wear)
    assert.equal(receipt.status, 201)
    assert.deepEqual(Object.keys(await receipt.json()).sort(), ['captured_at', 'id', 'received_at'])
    const videoBytes = await fixture('clip.mp4')
    const audioBytes = await fixture('tone.wav')
    const video = manifest(videoBytes, 'video', 'video/mp4', 'integration-clip.mp4')
    const audio = manifest(audioBytes, 'audio', 'audio/wav', 'integration-tone.wav')
    const mediaOnly = { id: randomUUID(), capture_method: 'media_import', source: 'android', captured_at: day + 'T16:00:00.000000Z', assets: [video] }
    const withNote = { id: randomUUID(), capture_method: 'media_import', source: 'android', captured_at: day + 'T16:30:00.000000Z',
      original_note: 'Phone attachment note', assets: [audio] }
    for (const memory of [mediaOnly, withNote]) assert.equal((await call(phoneHeaders, 'POST', '', memory)).status, 201)
    // Declared media without stored originals is not shown as synced: it stays out of the journal.
    await link('Archive').click()
    await page.getByLabel('Journal day').fill(day)
    await card(wear.id).waitFor()
    assert.deepEqual(await order(), [dictation.id, wear.id, web.id])
    for (const [memory, item, bytes] of [[mediaOnly, video, videoBytes], [withNote, audio, audioBytes]]) {
      const put = await fetch(api + '/' + memory.id + '/assets/' + item.id + '/content', { method: 'PUT',
        headers: { ...phoneHeaders, 'Content-Type': item.mime_type }, body: bytes })
      assert.equal(put.status, 201)
      assert.equal((await call(phoneHeaders, 'POST', '/' + memory.id + '/finalize')).status, 200)
    }
    await refresh()
    await card(withNote.id).waitFor()
    const expected = [dictation.id, wear.id, web.id, mediaOnly.id, withNote.id]
    assert.deepEqual(await order(), expected)
    assert.deepEqual((await dayRecords(independentHeaders)).map(item => item.id), expected)
    assert.equal(await card(dictation.id).locator('.original').first().textContent(), 'Phone dictation segment\n  second segment ü\n')
    assert.equal(await card(wear.id).locator('.original').first().textContent(), wear.original_text)
    assert.equal(await card(mediaOnly.id).locator('.original').count(), 0)
    assert.equal(await card(withNote.id).locator('.original-note .original').textContent(), withNote.original_note)
    assert.equal((await call(wearHeaders, 'GET', '?day=' + day)).status, 403)

    // 3. Independent phone revises the dictation, then the first phone replays its lost acknowledgement.
    const revision = { id: randomUUID(), expected_version: 0, text: 'Independent phone revision' }
    assert.equal((await call(independentHeaders, 'POST', '/' + dictation.id + '/revisions', revision)).status, 201)
    const replay = await call(phoneHeaders, 'POST', '', dictation)
    assert.equal(replay.status, 200)
    const replayed = await replay.json()
    assert.deepEqual([replayed.received_at, replayed.version, replayed.current_revision.text],
      [firstRecord.received_at, 1, revision.text])
    await link('Refined Journal').click()
    await refresh()
    assert.equal(await card(dictation.id).locator('.original').first().textContent(), revision.text)
    assert.match(await card(dictation.id).locator('.revision-label').textContent(), /Manual revision · Version 1/)
    assert.deepEqual(await order(), expected)

    // 4. The web owner edits the capture-only record in Refined; the independent phone reads it back.
    await card(wear.id).getByRole('link', { name: 'Open entry' }).click()
    await button('Edit revision').click()
    await page.getByLabel('Revision text').fill('Web owner refined the watch text')
    await button('Save revision').click()
    await page.getByText('Revision saved.', { exact: true }).waitFor()
    const edited = await (await call(independentHeaders, 'GET', '/' + wear.id)).json()
    assert.deepEqual([edited.original_text, edited.current_revision.text, edited.current_revision.provenance],
      [wear.original_text, 'Web owner refined the watch text', 'owner_manual'])
    await link('Back to journal').click()
    await card(wear.id).waitFor()

    // 5. Private playback: Chromium decodes a video frame and audio metadata from the phone's originals.
    await card(mediaOnly.id).getByRole('button', { name: 'Open video player' }).click()
    await card(withNote.id).getByRole('button', { name: 'Open audio player' }).click()
    await page.waitForFunction(() => ['audio', 'video'].every(tag => document.querySelector('.journal-cards ' + tag)?.readyState >= 1))
    const decoded = await page.locator('.journal-cards video').evaluate(async player => {
      await player.play()
      await new Promise(resolve => player.requestVideoFrameCallback(resolve))
      player.pause()
      return [player.videoWidth, player.videoHeight, player.duration > 0]
    })
    assert.ok(decoded[0] > 0 && decoded[1] > 0 && decoded[2], 'The video did not decode')
    assert.ok(await page.locator('.journal-cards audio').evaluate(player => player.duration > 0), 'The audio did not decode')
    await page.screenshot({ path: join(screenshots, 'cross-client-refined-desktop.png'), fullPage: true, animations: 'disabled' })
    for (const [memory, item, bytes] of [[mediaOnly, video, videoBytes], [withNote, audio, audioBytes]]) {
      const response = await fetch(api + '/' + memory.id + '/assets/' + item.id + '/content', { headers: independentHeaders })
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
      assert.equal((await fetch(api + '/' + memory.id + '/assets/' + item.id + '/content', { headers: wearHeaders })).status, 403)
    }

    // 6. Mobile width: same day and order in both views; the date survives the view switch; no overflow.
    await noOverflow(390)
    await link('Original Timeline').click()
    assert.equal(await page.locator('#journal-date time').getAttribute('datetime'), day)
    assert.deepEqual(await order(), expected)
    assert.equal(await card(dictation.id).locator('.original').first().textContent(), 'Phone dictation segment\n  second segment ü\n')
    await page.screenshot({ path: join(screenshots, 'cross-client-original-mobile.png'), fullPage: true, animations: 'disabled' })
    await link('Refined Journal').click()
    assert.equal(await page.locator('#journal-date time').getAttribute('datetime'), day)
    assert.equal(await card(wear.id).locator('.original').first().textContent(), 'Web owner refined the watch text')
    await noOverflow(1440)

    // 7. Deletion from the phone disappears on web after refresh; replay cannot resurrect it.
    assert.equal((await call(independentHeaders, 'DELETE', '/' + mediaOnly.id)).status, 204)
    await refresh()
    assert.deepEqual(await order(), expected.filter(id => id !== mediaOnly.id))
    const resurrect = await call(phoneHeaders, 'POST', '', mediaOnly)
    assert.deepEqual([resurrect.status, (await resurrect.json()).detail], [409, 'memory_deleted'])

    // No private API response or original is stored in Cache Storage.
    const cached = await page.evaluate(async () => {
      const urls = []
      for (const name of await caches.keys()) for (const request of await (await caches.open(name)).keys()) urls.push(new URL(request.url).pathname)
      return urls
    })
    assert.ok(cached.every(path => !path.startsWith('/api/')), 'Private API response in Cache Storage')
    assert.deepEqual(errors, [])
    console.log('PASS SP7.1 cross-client day: web UI capture, raw-HTTP phone dictation, capture-only text and phone media share one '
      + 'day in capture order at 1440/390 px in Original and Refined; lost-ack replay kept the receipt and the independent '
      + 'phone revision; web revision read back by phone; decoded private video frame and audio; delete and no cached private data.')
  } finally {
    await page.clock.setFixedTime(new Date())
    await page.close()
  }
}
