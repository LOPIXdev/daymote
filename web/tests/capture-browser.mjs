import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

const fixture = name => readFile(new URL('../../backend/tests/fixtures/sp34/' + name, import.meta.url))
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const deadline = (promise, message) => Promise.race([promise, delay(10000, undefined, { ref: false }).then(() => { throw new Error(message) })])

export async function verifyCapture(context, origin, credential) {
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const endpoint = origin + '/api/v1/memories'
  const button = name => page.getByRole('button', { name, exact: true })
  const link = name => page.getByRole('link', { name, exact: true })
  const state = name => page.getByText(name, { exact: true })
  const media = async () => {
    await link('Capture').click()
    if (!await page.getByRole('group', { name: 'Choose an attachment' }).isVisible()
      && !await page.locator('.media-composer').isVisible()) await button('Media').click()
  }
  const shaMatches = async (memory, original) => {
    const asset = memory.assets[0]
    const csrf = await page.evaluate(() => JSON.parse(sessionStorage.getItem('daymote.session')).csrf)
    const response = await page.request.get(endpoint + '/' + memory.id + '/assets/' + asset.id + '/content', {
      headers: { 'X-CSRF-Token': csrf },
    })
    assert.equal(response.status(), 200)
    assert.equal(response.headers()['cache-control'], 'no-store')
    assert.equal(asset.size_bytes, original.length)
    assert.equal(asset.sha256, sha256(original))
    assert.deepEqual(await response.body(), original)
  }
  const localJobs = () => page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('daymote.pending')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('mediaJobs')
      const items = tx.objectStore('mediaJobs').getAll()
      tx.oncomplete = () => { resolve(items.result.map(job => job.memory)); db.close() }
      tx.onabort = () => { reject(tx.error); db.close() }
    }
  }))
  async function signIn() {
    await page.getByLabel('Owner credential').fill(credential)
    await button('Sign in').click()
    await link('Capture').waitFor()
  }
  async function signOut() {
    await link('Settings').click()
    await button('Sign out').click()
    await button('Confirm sign out').click()
    await page.getByLabel('Owner credential').waitFor()
  }
  async function openDay(day) {
    await link('Archive').click()
    await page.getByLabel('Journal day').fill(day)
    await page.locator('#journal-date [datetime="' + day + '"]').waitFor()
  }
  async function select(label, name, mimeType, buffer) {
    await page.getByLabel(label, { exact: true }).setInputFiles({ name, mimeType, buffer })
  }
  const photo = await fixture('photo.png')
  const video = await fixture('clip.mp4')
  const tone = await fixture('tone.wav')
  const requests = []
  page.on('request', request => {
    if (request.url() === endpoint && request.method() === 'POST') requests.push(request.postDataJSON())
  })

  try {
    await page.clock.setFixedTime(new Date())
    await page.addInitScript(() => {
      const make = URL.createObjectURL.bind(URL)
      const revoke = URL.revokeObjectURL.bind(URL)
      window.previewURLs = []
      URL.createObjectURL = blob => {
        const url = make(blob)
        window.previewURLs.push(url)
        return url
      }
      URL.revokeObjectURL = url => {
        window.previewURLs = window.previewURLs.filter(existing => existing !== url)
        revoke(url)
      }
    })
    await page.goto(origin)
    await signIn()
    await link('Capture').click()
    await button('Dictation').click()
    const transcript = '  Synthetic transcript İ 🧪\nsecond line  \n'
    await page.getByLabel('Transcript').fill(transcript)
    const dictated = page.waitForResponse(response => response.url() === endpoint && response.request().method() === 'POST' && response.ok())
    await button('Send').click()
    const dictation = await (await dictated).json()
    assert.deepEqual([dictation.capture_method, dictation.original_transcript, dictation.transcript_segments, dictation.assets],
      ['dictation', transcript, [transcript], []])
    await button('Media').click()
    assert.equal(await page.getByLabel('Take photo', { exact: true }).getAttribute('capture'), 'environment')
    assert.equal(await page.getByLabel('Capture video', { exact: true }).getAttribute('capture'), 'environment')
    assert.equal(await page.getByLabel('Choose audio', { exact: true }).getAttribute('capture'), null)
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      const targets = await page.locator('.capture-methods button, .capture-tools .file-picker, .capture-tools button').evaluateAll(elements =>
        elements.every(element => element.getBoundingClientRect().height >= 44 && element.getBoundingClientRect().right <= innerWidth))
      assert.ok(targets, 'Capture targets fit and meet tap height at ' + width)
    }
    await page.getByLabel('Choose photo', { exact: true }).setInputFiles([])
    assert.equal(await page.getByRole('heading', { name: 'Review photo' }).count(), 0)
    await select('Choose photo', 'bad.png', 'image/png', Buffer.from('<html>fixture</html>'))
    await page.getByRole('alert').filter({ hasText: 'Unsupported format' }).waitFor()
    await select('Choose photo', 'oversize.png', 'image/png', Buffer.alloc(15 * 1024 * 1024 + 1))
    await page.getByRole('alert').filter({ hasText: '15 MiB' }).waitFor()
    await select('Choose photo', 'empty.png', 'image/png', Buffer.alloc(0))
    await page.getByRole('alert').filter({ hasText: 'This file is empty' }).waitFor()
    await select('Choose photo', 'synthetic.png', 'image/png', photo)
    const preview = page.getByRole('img', { name: 'Selected photo preview' })
    await preview.waitFor()
    assert.equal(await preview.evaluate(image => image.src.startsWith('blob:')), true)
    await button('Remove attachment').click()
    await page.waitForFunction(() => window.previewURLs.length === 0)

    const captured = '2026-02-09T17:45:12.345Z'
    const day = '2026-02-09'
    await page.clock.setFixedTime(new Date(captured))
    await select('Choose photo', 'synthetic.png', 'image/png', photo)
    await preview.waitFor()
    await page.clock.setFixedTime(new Date())
    await context.setOffline(true)
    const noteField = page.getByLabel('Optional note')
    await noteField.fill('  Keep this note after quota failure\n')
    const storageFault = await page.evaluateHandle(() => {
      const add = IDBObjectStore.prototype.add
      IDBObjectStore.prototype.add = function (...args) {
        if (this.name === 'mediaBlobs') throw new DOMException('Fixture quota failure', 'QuotaExceededError')
        return add.apply(this, args)
      }
      return () => { IDBObjectStore.prototype.add = add }
    })
    await button('Send').click()
    await page.getByRole('alert').filter({ hasText: 'Your attachment and note are still here' }).waitFor()
    assert.equal((await localJobs()).length, 0)
    assert.equal(await noteField.inputValue(), '  Keep this note after quota failure\n')
    await preview.waitFor()
    await storageFault.evaluate(restore => restore())
    await storageFault.dispose()
    await noteField.fill('')
    await page.locator('form.media-composer').evaluate(form => {
      form.requestSubmit()
      form.requestSubmit()
    })
    await state('Media saved on this device for delivery.').waitFor()
    await page.waitForFunction(() => window.previewURLs.length === 0)
    const [saved] = await localJobs()
    assert.equal((await localJobs()).length, 1)
    assert.equal(saved.captured_at, captured)
    assert.equal(saved.original_note, undefined)
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    await page.reload()
    await openDay(day)
    const card = page.locator('.journal-cards [data-id="' + saved.id + '"]')
    await card.getByText('Pending', { exact: true }).waitFor()
    assert.equal(await card.locator('.original').count(), 0)
    console.log('PASS production Capture dictation input, camera hints, mobile and desktop controls, format/size/empty rejection, repeat selection, object URL cleanup and quota-safe double Send across offline reload.')

    const upload = '**/api/v1/memories/' + saved.id + '/assets/*/content'
    const finalize = '**/api/v1/memories/' + saved.id + '/finalize'
    let seenUpload, releaseUpload
    const uploadSeen = new Promise(resolve => { seenUpload = resolve })
    const uploadGate = new Promise(resolve => { releaseUpload = resolve })
    let firstUpload = true, allowUpload = false, allowFinalize = false
    await page.route(upload, async route => {
      if (firstUpload) {
        firstUpload = false
        seenUpload()
        await uploadGate
      }
      if (!allowUpload) return route.fulfill({ status: 503, body: '' })
      return route.continue()
    })
    await page.route(finalize, async route => {
      if (allowFinalize) return route.continue()
      assert.equal((await route.fetch()).status(), 200)
      return route.fulfill({ status: 200, json: { id: saved.id, state: 'ready' } })
    })
    await context.setOffline(false)
    await deadline(uploadSeen, 'Media did not start uploading on reconnect')
    await page.getByRole('progressbar', { name: 'Current media upload' }).waitFor()
    await link('Settings').click()
    const job = page.locator('.media-job[data-id="' + saved.id + '"]')
    const progress = job.getByRole('progressbar', { name: 'Uploaded bytes' })
    try {
      await progress.waitFor()
      assert.equal(await progress.getAttribute('max'), String(photo.length))
      const sent = await progress.getAttribute('value')
      assert.ok(sent === null || (+sent >= 0 && +sent <= photo.length))
    } finally { releaseUpload() }
    await job.getByText('Retry needed', { exact: true }).waitFor()
    assert.equal(await page.locator('[role=status][data-id="' + saved.id + '"]').count(), 0)
    allowUpload = true
    await job.getByRole('button', { name: 'Retry media' }).click()
    await job.getByText('Delivery could not be verified.', { exact: false }).waitFor()
    assert.equal(await page.locator('[role=status][data-id="' + saved.id + '"]').count(), 0)
    await openDay(day)
    await button('Refresh').click()
    await card.getByText('Retry needed', { exact: true }).waitFor()
    assert.equal(await card.count(), 1)
    await link('Settings').click()
    allowFinalize = true
    await job.getByRole('button', { name: 'Retry media' }).click()
    await page.locator('[role=status][data-id="' + saved.id + '"]').getByText('Latest media receipt · Synced').waitFor()
    await shaMatches(saved, photo)
    await openDay(day)
    await card.getByText('In journal', { exact: true }).waitFor()
    assert.equal(await card.count(), 1)
    const replays = requests.filter(request => request.id === saved.id)
    assert.ok(replays.length >= 3)
    assert.ok(replays.every(request => JSON.stringify(request) === JSON.stringify(replays[0])))
    await page.unroute(upload)
    await page.unroute(finalize)

    for (const [kind, name, mime, bytes] of [['audio', 'tone.wav', 'audio/wav', tone], ['video', 'clip.mp4', 'video/mp4', video]]) {
      await media()
      await select('Choose ' + kind, name, mime, bytes)
      await page.getByRole('heading', { name: 'Review ' + kind }).waitFor()
      await page.locator(kind + '[src^="blob:"]').waitFor()
      const note = '  synthetic ' + kind + ' note\n'
      await page.getByLabel('Optional note').fill(note)
      const accepted = page.waitForRequest(request => request.url() === endpoint && request.method() === 'POST'
        && request.postDataJSON().assets?.[0]?.display_filename === name)
      await button('Send').click()
      const memory = (await accepted).postDataJSON()
      assert.equal(memory.original_note, note)
      assert.equal(memory.capture_method, 'media_import')
      await link('Settings').click()
      await page.locator('[role=status][data-id="' + memory.id + '"]').waitFor()
      await shaMatches(memory, bytes)
    }
    console.log('PASS production Media delivery progress, upload failure, rejected finalization, same-ID retry, verified receipt, one media-only journal card and exact PNG/WAV/MP4 backend readback.')

    await media()
    await select('Choose photo', 'superseded.png', 'image/png', photo)
    await page.getByRole('heading', { name: 'Review photo' }).waitFor()
    await page.evaluate(() => {
      const digest = crypto.subtle.digest.bind(crypto.subtle)
      crypto.subtle.digest = (...args) => new Promise((resolve, reject) => {
        window.releaseCaptureDigest = () => digest(...args).then(resolve, reject)
      })
    })
    await button('Send').click()
    await page.waitForFunction(() => !!window.releaseCaptureDigest)
    await signOut()
    await page.evaluate(() => { delete crypto.subtle.digest; window.releaseCaptureDigest() })
    await page.waitForFunction(() => window.previewURLs.length === 0)
    await signIn()
    assert.deepEqual(await localJobs(), [])
    assert.equal(requests.some(request => request.assets?.[0]?.display_filename === 'superseded.png'), false)

    await media()
    await context.setOffline(true)
    await select('Choose photo', 'discarded.png', 'image/png', photo)
    await page.getByRole('heading', { name: 'Review photo' }).waitFor()
    await button('Send').click()
    await state('Media saved on this device for delivery.').waitFor()
    const [discarded] = await localJobs()
    await link('Settings').click()
    const discardJob = page.locator('.media-job[data-id="' + discarded.id + '"]')
    await discardJob.getByRole('button', { name: 'Discard media copy' }).click()
    await button('Confirm discard media').click()
    await discardJob.waitFor({ state: 'detached' })
    await context.setOffline(false)
    assert.deepEqual(await localJobs(), [])
    console.log('PASS logout while staging fences the old session and releases preview URLs, and confirmed local discard removes a queued media copy.')

    await media()
    await verifyRecording(page, context, endpoint, media, shaMatches)
    await signOut()
    assert.deepEqual(errors, [])
  } finally {
    await context.setOffline(false)
    await page.close()
  }
}

async function verifyRecording(page, context, endpoint, showMedia, shaMatches) {
  const button = name => page.getByRole('button', { name, exact: true })
  const audioReview = page.getByRole('heading', { name: 'Review audio' })
  const allTracksStopped = () => page.waitForFunction(() => captureProbe.tracks.every(track => track.readyState === 'ended'))
  assert.deepEqual(await page.evaluate(() => [
    isSecureContext, typeof navigator.mediaDevices.getUserMedia === 'function',
    ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/aac'].some(mime => MediaRecorder.isTypeSupported(mime)),
  ]), [true, true, true])
  await page.evaluate(() => {
    const native = { recorder: MediaRecorder, stream: navigator.mediaDevices.getUserMedia, timeout: window.setTimeout }
    const probe = window.captureProbe = { calls: 0, tracks: [], scenario: 'denied', native }
    navigator.mediaDevices.getUserMedia = async constraints => {
      probe.calls++
      probe.constraints = constraints
      if (probe.scenario === 'denied') throw new DOMException('fixture denial', 'NotAllowedError')
      if (probe.scenario === 'missing') throw new DOMException('fixture missing device', 'NotFoundError')
      const stream = () => {
        const track = { readyState: 'live', stop() { this.readyState = 'ended' } }
        probe.tracks.push(track)
        return { getTracks: () => [track], getAudioTracks: () => [track] }
      }
      if (probe.scenario === 'delayed') return new Promise(resolve => { probe.release = () => resolve(stream()) })
      return stream()
    }
    probe.fakeRecorder = class {
      static isTypeSupported(type) { return type === 'audio/webm;codecs=opus' }
      constructor(_stream, { mimeType }) { this.mimeType = mimeType; this.state = 'inactive'; probe.recorder = this }
      start(interval) { this.state = 'recording'; probe.interval = interval }
      stop() {
        this.state = 'inactive'
        queueMicrotask(() => {
          this.ondataavailable?.({ data: new Blob([Uint8Array.from([26, 69, 223, 163, 0, 0, 0, 0, 119, 101, 98, 109])]) })
          this.onstop?.()
        })
      }
    }
    window.MediaRecorder = undefined
    window.setTimeout = (callback, interval, ...args) => {
      if (interval === 300000) probe.atLimit = callback
      return native.timeout.call(window, callback, interval, ...args)
    }
  })
  await button('Text').click()
  await button('Media').click()
  await page.getByText('Audio recording is unavailable here.', { exact: false }).waitFor()
  assert.equal(await page.getByLabel('Choose audio', { exact: true }).isEnabled(), true)
  assert.equal(await page.evaluate(() => captureProbe.calls), 0)
  await page.evaluate(() => { window.MediaRecorder = captureProbe.fakeRecorder })
  await button('Text').click()
  await button('Media').click()
  assert.equal(await page.evaluate(() => captureProbe.calls), 0)
  await button('Record audio').click()
  await page.getByRole('alert').filter({ hasText: 'Microphone access was denied' }).waitFor()
  await page.evaluate(() => { captureProbe.scenario = 'missing' })
  await button('Record audio').click()
  await page.getByRole('alert').filter({ hasText: 'The microphone is unavailable' }).waitFor()

  await page.evaluate(() => { captureProbe.scenario = 'delayed' })
  await button('Record audio').click()
  await page.getByText('Waiting for microphone permission…', { exact: true }).waitFor()
  await button('Cancel recording').click()
  await page.evaluate(() => captureProbe.release())
  await allTracksStopped()
  assert.equal(await audioReview.count(), 0)
  await page.evaluate(() => { captureProbe.scenario = 'normal' })
  const record = async () => {
    await button('Record audio').click()
    await page.getByText('Recording audio', { exact: true }).waitFor()
  }
  await record()
  await page.getByLabel('Elapsed recording time').filter({ hasText: '0:01' }).waitFor()
  assert.deepEqual(await page.evaluate(() => [captureProbe.constraints, captureProbe.interval]), [{ audio: true, video: false }, 500])
  await button('Stop recording').click()
  await allTracksStopped()
  await audioReview.waitFor()
  await button('Remove attachment').click()
  await page.waitForFunction(() => window.previewURLs.length === 0)

  await record()
  await button('Cancel recording').click()
  await allTracksStopped()
  assert.equal(await audioReview.count(), 0)
  await record()
  await page.evaluate(() => captureProbe.recorder.onerror())
  await page.getByRole('alert').filter({ hasText: 'interrupted by the browser' }).waitFor()
  await allTracksStopped()
  await record()
  await page.evaluate(() => captureProbe.tracks.at(-1).onended())
  await page.getByText('Recording stopped when the microphone disconnected.', { exact: true }).waitFor()
  await allTracksStopped()
  await button('Remove attachment').click()
  await record()
  await page.evaluate(() => captureProbe.atLimit())
  await page.getByText('Recording reached its five-minute limit.', { exact: true }).waitFor()
  await allTracksStopped()
  await button('Remove attachment').click()
  await record()
  await page.evaluate(() => captureProbe.recorder.ondataavailable({ data: new Blob([new Uint8Array(25 * 1024 * 1024 + 1)]) }))
  await page.getByRole('alert').filter({ hasText: 'exceeded 25 MiB' }).waitFor()
  await allTracksStopped()
  assert.equal(await audioReview.count(), 0)

  await record()
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.getByText('Recording stopped when the page left the foreground.', { exact: true }).waitFor()
  await allTracksStopped()
  await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')) })
  await button('Remove attachment').click()
  await record()
  await page.getByRole('link', { name: 'Today', exact: true }).click()
  await allTracksStopped()
  await showMedia()
  await page.getByText('Recording stopped when you left Capture.', { exact: true }).waitFor()
  await button('Remove attachment').click()
  console.log('PASS mocked recording adapters for unsupported access, permission denial, absent device, delayed permission cancellation, elapsed time, stop/cancel, disconnect, error, duration/byte limits, visibility and route cleanup.')

  // Real Chromium MediaRecorder on a synthetic Web Audio stream. The oscillator has no speaker output.
  await page.evaluate(() => {
    const { native } = captureProbe
    window.MediaRecorder = native.recorder
    window.setTimeout = native.timeout
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext()
      const destination = audio.createMediaStreamDestination()
      const oscillator = audio.createOscillator()
      oscillator.connect(destination)
      oscillator.start()
      captureProbe.synthetic = { audio, track: destination.stream.getAudioTracks()[0] }
      await audio.resume()
      return destination.stream
    }
  })
  await context.setOffline(true)
  await record()
  await page.getByLabel('Elapsed recording time').filter({ hasText: '0:01' }).waitFor()
  await button('Stop recording').click()
  await audioReview.waitFor()
  await page.waitForFunction(() => captureProbe.synthetic.track.readyState === 'ended')
  await page.evaluate(async () => {
    await captureProbe.synthetic.audio.close()
    navigator.mediaDevices.getUserMedia = captureProbe.native.stream
  })
  await button('Send').click()
  await page.getByText('Media saved on this device for delivery.', { exact: true }).waitFor()
  const { memory, bytes } = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('daymote.pending')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(['mediaJobs', 'mediaBlobs'])
        const jobs = tx.objectStore('mediaJobs').getAll()
        let saved, data
        jobs.onsuccess = () => {
          if (jobs.result.length !== 1) { tx.abort(); return }
          saved = jobs.result[0]
          const file = tx.objectStore('mediaBlobs').get([saved.owner, saved.memory.id, saved.memory.assets[0].id])
          file.onsuccess = () => { data = file.result }
        }
        tx.oncomplete = () => { data.arrayBuffer().then(buffer => resolve({ memory: saved.memory, bytes: Array.from(new Uint8Array(buffer)) }), reject) }
        tx.onabort = () => reject(tx.error)
      })
    } finally { db.close() }
  })
  assert.equal(memory.capture_method, 'audio_recording')
  assert.equal(memory.original_audio_asset_id, memory.assets[0].id)
  assert.ok(bytes.length > 12)
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await context.setOffline(false)
  await page.locator('[role=status][data-id="' + memory.id + '"]').waitFor()
  await shaMatches(memory, Buffer.from(bytes))
  console.log('PASS native Chromium MediaRecorder on a generated Web Audio stream, released track, durable staged audio and exact backend readback.')
}
