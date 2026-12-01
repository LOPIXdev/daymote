import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

export async function verifyJournal(context, origin, credential, phoneHeaders) {
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const api = origin + '/api/v1/memories'
  const day = '2026-02-21'
  const raw = '  Original e\u0301 العربية 🧪\r\n' + ' 日本語 '.repeat(450) + '\r\n '
  const originalNote = ' Original note\r\n '
  const source = { id: randomUUID(), source: 'android', capture_method: 'text', captured_at: day + 'T17:15:00Z',
    original_text: raw, original_note: originalNote, initial_review: { text: 'Existing accepted edit', note: 'Existing note' } }
  const bytes = await readFile(new URL('../../backend/tests/fixtures/sp34/clip.mp4', import.meta.url))
  const asset = { id: randomUUID(), kind: 'video', mime_type: 'video/mp4', display_filename: 'journal-fixture.mp4',
    size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  const media = { id: randomUUID(), source: 'android', capture_method: 'media_import', captured_at: day + 'T18:15:00Z', assets: [asset] }
  const pending = { ...media, id: randomUUID(), captured_at: day + 'T18:00:00Z', assets: [{ ...asset, id: randomUUID() }] }
  const originalBytes = '/' + media.id + '/assets/' + asset.id + '/content'
  const phone = (method, path, body) => fetch(api + path, { method,
    headers: { ...phoneHeaders, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const read = async id => {
    const response = await phone('GET', '/' + id)
    assert.equal(response.status, 200)
    return response.json()
  }
  const button = name => page.getByRole('button', { name, exact: true })
  const link = name => page.getByRole('link', { name, exact: true })
  const original = () => link('Original Timeline').click()
  const refined = () => link('Refined Journal').click()
  const card = id => page.locator('.journal-cards [data-id="' + id + '"]')
  const draft = page.getByLabel('Revision text')
  const note = page.getByLabel('Revision note')
  const checkRows = () => page.locator('.journal-cards .entry').evaluateAll(rows =>
    rows.map(row => [row.dataset.id, row.querySelector('time').dateTime]))
  const saved = text => page.locator('.entry').getByText(text, { exact: true }).waitFor()
  const signIn = async () => {
    await page.getByLabel('Owner credential').fill(credential)
    await button('Sign in').click()
    await link('Archive').waitFor()
  }

  try {
    for (const item of [media, pending, source]) assert.equal((await phone('POST', '', item)).status, 201)
    assert.equal((await fetch(api + originalBytes, { method: 'PUT', headers: { ...phoneHeaders, 'Content-Type': asset.mime_type }, body: bytes })).status, 201)
    assert.equal((await phone('POST', '/' + media.id + '/finalize')).status, 200)
    const initial = await read(source.id)
    const mediaInitial = await read(media.id)
    await page.clock.setFixedTime(new Date())
    await page.setViewportSize({ width: 390, height: 900 })
    await page.goto(origin + '/#archive/' + day)
    await signIn()
    await card(media.id).waitFor()
    assert.equal(await card(source.id).locator('.original').first().textContent(), raw)
    assert.equal(await card(media.id).locator('.original').count(), 0)
    assert.equal(await card(pending.id).count(), 0)
    const rows = await checkRows()
    assert.deepEqual(rows, [[source.id, initial.captured_at], [media.id, mediaInitial.captured_at]])
    await refined()
    await card(source.id).getByText('Existing accepted edit', { exact: true }).waitFor()
    assert.deepEqual(await checkRows(), rows)
    assert.equal(await page.getByLabel('Journal day').inputValue(), day)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.goBack()
    await card(source.id).getByText('Existing accepted edit', { exact: true }).waitFor({ state: 'detached' })
    await page.goForward()
    await card(source.id).getByText('Existing accepted edit', { exact: true }).waitFor()
    await card(source.id).getByRole('link', { name: 'Open entry' }).click()
    await button('Edit revision').click()
    assert.equal(await draft.evaluate(field => field === document.activeElement), true)
    await draft.fill('Discard this local change')
    await button('Cancel edit').click()
    assert.equal(await button('Edit revision').evaluate(control => control === document.activeElement), true)
    assert.equal((await read(source.id)).version, initial.version)
    console.log('PASS journal mode navigation, shared IDs/capture dates, no pending remote projection or dummy media text, and cancel with keyboard focus restoration.')

    const revised = '  Saved browser revision العربية é 🧪\n'
    const revisedNote = '  Exact revised note \n'
    await button('Edit revision').click()
    await draft.fill(revised)
    await note.fill(revisedNote)
    await original()
    assert.equal(await draft.count(), 0)
    await refined()
    assert.equal(await draft.inputValue(), revised)
    await context.setOffline(true)
    await page.getByText('Connect and load the entry to save.', { exact: false }).waitFor()
    assert.equal(await button('Save revision').isDisabled(), true)
    assert.equal(await note.inputValue(), revisedNote)
    await context.setOffline(false)
    await button('Refresh').click()
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.revision-editor button'))
      .some(control => control.textContent === 'Save revision' && !control.disabled))
    const revisionPath = '/' + source.id + '/revisions'
    const phoneEdit = await phone('POST', revisionPath, { id: randomUUID(), expected_version: initial.version, text: 'Independent phone edit' })
    assert.equal(phoneEdit.status, 201)
    const conflicting = page.waitForResponse(response => response.url() === api + revisionPath && response.status() === 409)
    await button('Save revision').click()
    await conflicting
    await saved('Independent phone edit')
    assert.equal(await draft.inputValue(), revised)
    assert.equal(await note.inputValue(), revisedNote)
    await button('Use latest version as base').click()
    assert.equal(await draft.inputValue(), revised)

    const posts = []
    let commit = false
    const intercept = async route => {
      posts.push(route.request().postDataJSON())
      if (commit) assert.equal((await route.fetch()).status(), 201)
      await route.fulfill({ status: 502, body: '' })
    }
    await page.route(api + revisionPath, intercept)
    await button('Save revision').click()
    await page.getByRole('alert').filter({ hasText: 'Could not confirm the save' }).waitFor()
    assert.equal(await draft.inputValue(), revised)
    assert.equal((await read(source.id)).version, initial.version + 1)
    commit = true
    await button('Save revision').click()
    await page.getByText('Revision saved.', { exact: true }).waitFor()
    await saved(revised.trim())
    await page.unroute(api + revisionPath, intercept)
    assert.equal(posts.length, 2)
    assert.deepEqual(posts[0], posts[1])
    const accepted = await read(source.id)
    assert.deepEqual([accepted.current_revision.text, accepted.current_revision.note, accepted.version], [revised, revisedNote, initial.version + 2])
    assert.deepEqual([accepted.original_text, accepted.original_note, accepted.captured_at, accepted.received_at],
      [raw, originalNote, initial.captured_at, initial.received_at])

    await button('Restore original').click()
    assert.equal(await draft.inputValue(), raw.replace(/\r\n/g, '\n'))
    await button('Save revision').click()
    await page.getByText('Revision saved.', { exact: true }).waitFor()
    const restored = await read(source.id)
    assert.deepEqual([restored.current_revision.text, restored.current_revision.note, restored.version], [raw, originalNote, accepted.version + 1])
    const history = await phone('GET', revisionPath + '/' + accepted.current_revision.id)
    assert.equal(history.status, 200)
    assert.deepEqual(await history.json(), accepted.current_revision)
    console.log('PASS offline draft preservation, real stale version conflict, explicit rebase, failed write retention, same-ID lost acknowledgement reconciliation and original restoration with history.')

    await link('Back to journal').click()
    await card(media.id).getByRole('link', { name: 'Open entry' }).click()
    assert.equal(await page.locator('.entry .original').count(), 0)
    await button('Open video player').click()
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1)
    await button('Edit revision').click()
    assert.equal(await draft.inputValue(), '')
    await note.fill('Reviewed media note')
    await button('Save revision').click()
    await saved('Reviewed media note')
    const mediaEdited = await read(media.id)
    assert.equal(mediaEdited.current_revision.text, null)
    assert.deepEqual([mediaEdited.assets, mediaEdited.captured_at, mediaEdited.received_at],
      [mediaInitial.assets, mediaInitial.captured_at, mediaInitial.received_at])
    assert.deepEqual(Buffer.from(await (await phone('GET', originalBytes)).arrayBuffer()), bytes)
    await original()
    assert.equal(await page.locator('.entry .original').count(), 0)
    assert.equal((await read(media.id)).version, mediaEdited.version)
    await refined()
    await button('Edit revision').click()
    await draft.fill('Private draft cleared on session expiry')
    await context.clearCookies()
    await button('Save revision').click()
    await page.getByLabel('Owner credential').waitFor()
    assert.equal(await draft.count(), 0)
    assert.equal(await page.locator('video').count(), 0)
    assert.equal((await read(media.id)).version, mediaEdited.version)
    assert.deepEqual(errors, [])
    console.log('PASS media-only Refined note, private native playback, exact original assets/timestamps/bytes, and draft and playback privacy on session expiry.')
  } finally {
    await context.setOffline(false)
    await page.close()
  }
}
