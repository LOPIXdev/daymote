import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

/**
 * SP6.3 web review against a disposable loopback API started from `backend.tests.ai_harness:app`.
 * The real adapter, parser, storage and routes run. Only the provider transport is scripted in-process.
 * Every entry is synthetic. Nothing leaves 127.0.0.1.
 */
export async function verifyRefinement(context, origin, credential, phoneHeaders, captureHeaders, controlBase, root) {
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const aiTraffic = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/v1/ai/') || path.includes('/refinements')) aiTraffic.push(request.method() + ' ' + path)
  })
  const shots = join(root, 'web', 'build', 'sp6.3')
  await mkdir(shots, { recursive: true })
  const api = origin + '/api/v1/memories'
  const day = '2026-03-14'
  const control = async (path, body) => (await fetch(controlBase + path, body === undefined ? {}
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()
  const provider = async () => (await control('/requests')).requests
  const script = actions => control('/script', { actions })
  const release = name => control('/release', { name })
  async function waitHeld(name) {
    for (let tick = 0; tick < 150; tick++) {
      if ((await control('/requests')).held.includes(name)) return
      await delay(100)
    }
    throw new Error('The scripted provider call was not held: ' + name)
  }
  const call = (headers, method, path, body) => fetch(api + path, { method,
    headers: { ...headers, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const read = async id => {
    const response = await call(phoneHeaders, 'GET', '/' + id)
    assert.equal(response.status, 200)
    return response.json()
  }
  const button = name => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog', { name: 'AI suggestion' })
  const inDialog = name => dialog.getByRole('button', { name, exact: true })
  const card = id => page.locator('.journal-cards [data-id="' + id + '"]')
  const go = hash => page.evaluate(value => { location.hash = value }, hash)
  const openEntry = async id => {
    await go('#entry/' + id + '?view=refined')
    await page.locator('article.entry[data-id="' + id + '"]').waitFor()
    await page.getByRole('heading', { name: 'Refined' }).or(page.getByRole('heading', { name: 'Original', exact: true })).waitFor()
  }
  const suggest = () => page.locator('.refine-entry > button')
  const compare = index => dialog.locator('.compare .original').nth(index)
  const unchanged = async (before, label) => {
    const after = await read(before.id)
    assert.deepEqual(after, before, label)
  }

  const A = { id: randomUUID(), source: 'android', capture_method: 'text', captured_at: day + 'T13:00:00Z',
    original_text: '  i went to the market at 9 and did not buy bread\r\n', original_note: 'Private note A' }
  const image = await readFile(join(root, 'backend', 'tests', 'fixtures', 'sp34', 'photo.png'))
  const asset = { id: randomUUID(), kind: 'image', display_filename: 'private-media-name.png', mime_type: 'image/png',
    size_bytes: image.length, sha256: createHash('sha256').update(image).digest('hex') }
  const D = { id: randomUUID(), source: 'android', capture_method: 'media_import', captured_at: day + 'T14:00:00Z',
    original_note: 'Media caption must stay private', assets: [asset] }
  const B = { id: randomUUID(), source: 'android', capture_method: 'text', captured_at: day + 'T15:00:00Z',
    original_text: 'Original B words', initial_review: { text: 'met ayşe after work', note: 'Head note B' } }
  const C = { id: randomUUID(), source: 'wear', capture_method: 'dictation', captured_at: day + 'T16:00:00Z',
    transcript_segments: ['we walked home', 'slowly'] }
  const E = { id: randomUUID(), source: 'android', capture_method: 'text', captured_at: day + 'T17:00:00Z', original_text: 'the evening was quiet' }
  const F = { id: randomUUID(), source: 'android', capture_method: 'text', captured_at: day + 'T18:00:00Z', original_text: 'we planned the trip' }

  try {
    await control('/reset', {})
    for (const item of [A, D, B, C, E, F]) assert.equal((await call(phoneHeaders, 'POST', '', item)).status, 201)
    assert.equal((await fetch(api + '/' + D.id + '/assets/' + asset.id + '/content', { method: 'PUT',
      headers: { ...phoneHeaders, 'Content-Type': 'image/png' }, body: image })).status, 201)
    assert.equal((await call(phoneHeaders, 'POST', '/' + D.id + '/finalize')).status, 200)
    const initial = Object.fromEntries(await Promise.all([A, B, C, D, E, F].map(async item => [item.id, await read(item.id)])))
    const mediaBefore = await (await fetch(api + '/' + D.id + '/assets/' + asset.id + '/content', { headers: phoneHeaders })).arrayBuffer()

    // Load, date navigation and refresh never call the AI routes or the provider.
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto(origin + '/#archive/' + day + '?view=refined')
    await page.getByLabel('Owner credential').fill(credential)
    await button('Sign in').click()
    await card(D.id).waitFor()
    await page.getByRole('link', { name: 'Previous day', exact: true }).click()
    await page.getByRole('link', { name: 'Next day', exact: true }).click()
    await card(A.id).waitFor()
    await button('Refresh').click()
    await card(A.id).getByText(A.original_text.trim()).waitFor()
    await openEntry(A.id)
    await page.getByRole('link', { name: 'Original Timeline', exact: true }).click()
    assert.equal(await suggest().count(), 0, 'Original Timeline has no AI action.')
    await page.getByRole('link', { name: 'Refined Journal', exact: true }).click()
    assert.deepEqual(aiTraffic, [])
    assert.deepEqual(await provider(), [])

    // First use: explicit disclosure, modal focus, and Escape closes without any provider call.
    await suggest().click()
    await dialog.waitFor()
    await dialog.getByText('Notes, photos, videos and audio recordings are not sent or analyzed.', { exact: false }).waitFor()
    assert.equal(await dialog.evaluate(node => node.matches(':modal')), true)
    assert.equal(await dialog.evaluate(node => node.contains(document.activeElement)), true)
    assert.deepEqual(aiTraffic, ['GET /api/v1/ai/status'])
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await suggest().evaluate(node => node === document.activeElement), true)
    assert.deepEqual(await provider(), [])

    // In progress, closing is not cancelling, repeated clicks send once, and the late result reaches its own entry.
    await script([{ kind: 'edit', hold: 'a1' }])
    await suggest().click()
    await inDialog('Send text for a proposal').waitFor()
    await inDialog('Send text for a proposal').evaluate(node => { node.click(); node.click(); node.click() })
    await waitHeld('a1')
    await dialog.getByText('Closing does not cancel the request.', { exact: false }).waitFor()
    assert.equal(await dialog.getAttribute('aria-busy'), 'true')
    await inDialog('Close').click()
    await page.locator('.refine-entry [role="status"]').getByText('Closing does not cancel', { exact: false }).waitFor()
    await release('a1')
    await button('Review AI proposal').waitFor()
    let calls = await provider()
    assert.equal(calls.length, 1)
    assert.equal(aiTraffic.filter(entry => entry.startsWith('POST') && entry.endsWith('/refinements')).length, 1)
    assert.equal(calls[0].source, A.original_text)
    assert.deepEqual(JSON.parse(calls[0].user_content), { text: A.original_text })
    assert.deepEqual(calls[0].message_roles, ['system', 'user'])
    assert.equal(calls[0].authorized, true)
    assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions')
    await button('Review AI proposal').click()
    await dialog.getByRole('heading', { name: 'Proposal' }).waitFor()
    assert.equal(await compare(0).textContent(), A.original_text)
    assert.equal(await compare(1).textContent(), 'I went to the market at 9 and did not buy bread.')
    await dialog.getByText('The note stays the same.', { exact: true }).waitFor()
    await page.setViewportSize({ width: 1440, height: 1000 })
    const [left, right] = await dialog.locator('.compare section').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))
    assert.ok(Math.abs(left.y - right.y) < 2 && right.x > left.x + left.width, 'Desktop comparison is side by side.')
    await page.screenshot({ path: join(shots, 'review-desktop.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 390, height: 844 })
    const [top, bottom] = await dialog.locator('.compare section').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))
    assert.ok(bottom.y >= top.y + top.height, 'Mobile comparison is stacked.')
    const box = await dialog.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.height <= 844)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    for (const control of await dialog.getByRole('button').all()) assert.ok((await control.boundingBox()).height >= 44)
    await page.screenshot({ path: join(shots, 'review-mobile.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 1440, height: 1000 })
    console.log('PASS explicit first-use disclosure, no AI traffic on load/navigation/refresh, modal Escape focus, close-is-not-cancel, single call on repeated clicks, late result on its own entry, text-only outbound payload and responsive comparison.')

    // Keep current text: the journal, original and version stay exactly the same.
    await inDialog('Keep current text').click()
    await dialog.getByText('You kept the current text.', { exact: false }).waitFor()
    await unchanged(initial[A.id], 'Rejecting changes nothing')
    await inDialog('Close').click()
    assert.equal(await page.locator('.entry .original').first().textContent(), A.original_text)

    // Accept: a new accepted revision with owner acceptance provenance. The original stays unchanged.
    await suggest().click()
    await inDialog('Send text for a proposal').click()
    await inDialog('Accept proposal').click()
    await dialog.getByText('Proposal accepted.', { exact: false }).waitFor()
    await inDialog('Close').click()
    await page.getByText('Accepted AI proposal · Version 1', { exact: true }).waitFor()
    const accepted = await read(A.id)
    assert.deepEqual([accepted.current_revision.kind, accepted.current_revision.provenance, accepted.current_revision.text,
      accepted.current_revision.note, accepted.version], ['accepted', 'owner_acceptance', 'I went to the market at 9 and did not buy bread.', 'Private note A', 1])
    assert.deepEqual([accepted.original_text, accepted.original_note, accepted.captured_at, accepted.received_at],
      [A.original_text, A.original_note, initial[A.id].captured_at, initial[A.id].received_at])
    await page.getByRole('link', { name: 'Original Timeline', exact: true }).click()
    assert.equal(await page.locator('.entry .original').first().textContent(), A.original_text)
    await page.getByRole('link', { name: 'Refined Journal', exact: true }).click()
    console.log('PASS reject keeps the journal byte-identical, and accept writes an owner_acceptance revision with the exact proposal while Original Timeline keeps the original.')

    // Failure and risky output keep the journal. Retry is an explicit new request.
    await openEntry(E.id)
    await script([{ kind: 'status', status: 500 }, { kind: 'risky' }])
    await suggest().click()
    await inDialog('Send text for a proposal').click()
    await dialog.getByText('The AI provider could not be reached.', { exact: false }).waitFor()
    await unchanged(initial[E.id], 'Provider failure changes nothing')
    await inDialog('Try again').click()
    await dialog.getByText('The proposal changed too much', { exact: false }).waitFor()
    await unchanged(initial[E.id], 'Risky output changes nothing')
    assert.equal(await dialog.locator('.compare').count(), 0)
    await inDialog('Try again').click()
    await dialog.getByRole('heading', { name: 'Proposal' }).waitFor()
    assert.equal((await provider()).length, 5)

    // Conflict: another client revises while the proposal is open. Acceptance is refused and nothing is overwritten.
    const phoneEdit = await call(phoneHeaders, 'POST', '/' + E.id + '/revisions', { id: randomUUID(), expected_version: 0, text: 'Independent phone edit' })
    assert.equal(phoneEdit.status, 201)
    await inDialog('Accept proposal').click()
    await dialog.getByText('This entry changed after the proposal was prepared', { exact: false }).first().waitFor()
    const afterConflict = await read(E.id)
    assert.deepEqual([afterConflict.current_revision.text, afterConflict.current_revision.kind, afterConflict.version], ['Independent phone edit', 'manual', 1])
    await inDialog('Request a new proposal').waitFor()
    assert.equal(await inDialog('Accept proposal').count(), 0)
    await inDialog('Close').click()
    await page.getByText('Independent phone edit', { exact: true }).waitFor()
    console.log('PASS provider failure, risky candidate and explicit retry keep the journal unchanged, and a concurrent phone revision blocks acceptance without overwriting it.')

    // Edit: a manual draft is never replaced, and an edited proposal is saved as an owner manual revision.
    await openEntry(C.id)
    await button('Edit revision').click()
    await page.getByLabel('Revision text').fill('Unsaved owner draft')
    await suggest().click()
    await inDialog('Send text for a proposal').click()
    await dialog.getByRole('heading', { name: 'Proposal' }).waitFor()
    assert.equal(await inDialog('Edit proposal').isDisabled(), true)
    await dialog.getByText('Finish or cancel your open manual edit', { exact: false }).waitFor()
    await inDialog('Close').click()
    assert.equal(await page.getByLabel('Revision text').inputValue(), 'Unsaved owner draft')
    await button('Cancel edit').click()
    await button('Review AI proposal').click()
    await inDialog('Edit proposal').click()
    await dialog.waitFor({ state: 'detached' })
    await page.getByText('You are editing the AI proposal.', { exact: false }).waitFor()
    assert.equal(await page.getByLabel('Revision text').inputValue(), 'We walked home\nslowly.')
    await page.getByLabel('Revision text').fill('we walked home slowly, edited by me')
    await button('Save revision').click()
    await page.getByText('Revision saved.', { exact: true }).waitFor()
    const edited = await read(C.id)
    assert.deepEqual([edited.current_revision.kind, edited.current_revision.provenance, edited.current_revision.text],
      ['manual', 'owner_manual', 'we walked home slowly, edited by me'])
    assert.deepEqual([edited.original_transcript, edited.transcript_segments], [initial[C.id].original_transcript, initial[C.id].transcript_segments])
    await page.getByText('Manual revision · Version 1', { exact: true }).waitFor()
    assert.equal(await button('Suggest edits with AI').count(), 1, 'The used proposal is cleared after the manual save.')
    console.log('PASS an open manual draft blocks proposal editing and survives, and an edited proposal saves as an owner_manual revision with the transcript unchanged.')

    // Disabled provider: truthful state, no send, and capture still works while AI is off.
    await control('/enabled', { enabled: false })
    await openEntry(F.id)
    await suggest().click()
    await dialog.getByText('AI suggestions are not configured on this server.', { exact: false }).waitFor()
    assert.equal(await inDialog('Send text for a proposal').isDisabled(), true)
    await inDialog('Close').click()
    const before = (await provider()).length
    await page.getByRole('link', { name: 'Capture', exact: true }).click()
    const posted = page.waitForResponse(response => response.url() === api && response.request().method() === 'POST' && response.status() === 201)
    await page.getByLabel('Your thought').fill('Captured while AI is disabled')
    await page.getByLabel('Your thought').press('Control+Enter')
    await posted
    await control('/enabled', { enabled: true })
    // A held provider call does not block media upload, finalization or the day view.
    await openEntry(F.id)
    await script([{ kind: 'status', status: 503, hold: 'busy' }])
    await suggest().click()
    await inDialog('Send text for a proposal').click()
    await waitHeld('busy')
    const late = { id: randomUUID(), source: 'android', capture_method: 'media_import', captured_at: day + 'T19:00:00Z',
      assets: [{ ...asset, id: randomUUID(), display_filename: 'late-media.png' }] }
    assert.equal((await call(phoneHeaders, 'POST', '', late)).status, 201)
    assert.equal((await fetch(api + '/' + late.id + '/assets/' + late.assets[0].id + '/content', { method: 'PUT',
      headers: { ...phoneHeaders, 'Content-Type': 'image/png' }, body: image })).status, 201)
    assert.equal((await call(phoneHeaders, 'POST', '/' + late.id + '/finalize')).status, 200)
    await release('busy')
    await dialog.getByText('The AI provider could not be reached.', { exact: false }).waitFor()
    await inDialog('Close').click()
    assert.equal((await provider()).length, before + 1)
    console.log('PASS disabled provider shows a truthful state without sending, web capture succeeds while AI is off, and media upload/finalize completes while a failing provider call is in flight.')

    // Refine day: explicit selection, sequential calls, partial failure, stop of unscheduled work, retry and a late memory.
    await go('#archive/' + day + '?view=refined')
    await card(late.id).waitFor()
    await button('Suggest edits for this day').click()
    const panel = page.getByRole('region', { name: 'AI suggestions for this day' })
    await panel.waitFor()
    assert.equal(await panel.getByRole('heading').evaluate(node => node === document.activeElement), true)
    await panel.getByText('2 media-only or empty entries are skipped and never sent.', { exact: false }).waitFor()
    for (const id of [D.id, late.id]) assert.equal(await panel.locator('[data-id="' + id + '"]').count(), 0)
    const pick = id => panel.locator('[data-id="' + id + '"] input[type="checkbox"]')
    const status = id => panel.locator('[data-id="' + id + '"] .row-status')
    await status(E.id).getByText('can no longer be accepted', { exact: false }).waitFor()
    assert.equal(await panel.locator('[data-id="' + E.id + '"]').getByRole('button', { name: 'Review' }).count(), 1)
    for (const id of [B.id, A.id, C.id, F.id]) await pick(id).check()
    await script([{ kind: 'edit' }, { kind: 'status', status: 500 }, { kind: 'edit', hold: 'day3' }])
    const startCount = (await provider()).length
    await panel.getByRole('button', { name: 'Send 4 selected' }).click()
    await waitHeld('day3')
    assert.equal((await provider()).length, startCount + 3, 'Calls are sequential: the fourth is not sent while the third runs.')
    await panel.getByRole('button', { name: 'Stop after current entry' }).click()
    await release('day3')
    await status(F.id).getByText('Not sent', { exact: true }).waitFor()
    calls = (await provider()).slice(startCount)
    // A's accepted head is already clean, so the provider returns it unchanged and no proposal is stored.
    assert.deepEqual(calls.map(item => item.source), [accepted.current_revision.text, 'met ayşe after work', 'we walked home slowly, edited by me'])
    await status(A.id).getByText('No clearly safe edits were found.', { exact: false }).waitFor()
    await status(B.id).getByText('The AI provider could not be reached.', { exact: false }).waitFor()
    await status(C.id).getByText('Proposal ready to review', { exact: true }).waitFor()
    for (const item of await provider()) {
      for (const secret of ['Media caption must stay private', 'private-media-name.png', 'late-media.png', 'Private note A', 'Head note B']) {
        assert.equal(item.user_content.includes(secret), false, 'Outbound payload contains only selected text.')
      }
    }
    const lateText = { id: randomUUID(), source: 'android', capture_method: 'text', captured_at: day + 'T20:00:00Z', original_text: 'a late text memory' }
    assert.equal((await call(phoneHeaders, 'POST', '', lateText)).status, 201)
    await button('Refresh').click()
    await panel.locator('[data-id="' + lateText.id + '"]').waitFor()
    assert.equal(await pick(lateText.id).isChecked(), false, 'A late memory is never selected implicitly.')
    await page.setViewportSize({ width: 390, height: 844 })
    await panel.scrollIntoViewIfNeeded()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.screenshot({ path: join(shots, 'day-panel-mobile.png'), fullPage: true, animations: 'disabled' })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await panel.getByRole('button', { name: 'Retry 2 not completed' }).click()
    await status(B.id).getByText('Proposal ready to review', { exact: true }).waitFor()
    await status(F.id).getByText('Proposal ready to review', { exact: true }).waitFor()
    assert.equal((await provider()).length, startCount + 5)
    assert.equal((await provider()).some(item => item.source === lateText.original_text), false)
    await panel.locator('[data-id="' + B.id + '"]').getByRole('button', { name: 'Review' }).click()
    await inDialog('Accept proposal').click()
    await dialog.getByText('Proposal accepted.', { exact: false }).waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await card(B.id).getByText('Met ayşe after work.', { exact: true }).waitFor()
    assert.equal(await status(B.id).textContent(), '', 'A decided entry never falls back to a batch placeholder.')
    assert.equal((await read(B.id)).current_revision.note, 'Head note B')
    for (const id of [A.id, C.id, F.id]) assert.equal((await read(id)).version, id === F.id ? 0 : 1, 'Other proposals stay undecided.')
    await page.screenshot({ path: join(shots, 'day-panel-desktop.png'), fullPage: true, animations: 'disabled' })
    await panel.getByRole('heading').press('Escape')
    await panel.waitFor({ state: 'detached' })
    assert.equal(await button('Suggest edits for this day').evaluate(node => node === document.activeElement), true)
    console.log('PASS Refine day: explicit selection, media-only skipped and unsent, one sequential call at a time, partial failure, stop of unscheduled work, retry, late memory not selected, separate per-entry acceptance and no media or notes in outbound requests.')

    // A late reply after switching days never appears in another day's view and stays attached to its entry.
    await button('Suggest edits for this day').click()
    await pick(lateText.id).check()
    await script([{ kind: 'edit', hold: 'switch' }])
    await panel.getByRole('button', { name: 'Send 1 selected' }).click()
    await waitHeld('switch')
    await page.getByRole('link', { name: 'Previous day', exact: true }).click()
    await page.getByText('Nothing captured on this day', { exact: true }).waitFor()
    const replied = page.waitForResponse(response => response.url().endsWith('/refinements') && response.request().method() === 'POST')
    await release('switch')
    assert.equal((await replied).status(), 201)
    await delay(300)
    assert.equal(await page.getByText('A late text memory.', { exact: true }).count(), 0)
    assert.equal(await page.locator('.refine-panel, dialog[open]').count(), 0)
    await openEntry(lateText.id)
    await page.locator('.refine-entry [role="status"]').getByText('A proposal is ready to review.', { exact: true }).waitFor()
    assert.equal((await read(lateText.id)).version, 0)
    console.log('PASS a late reply after a day switch stays out of the other day and is reconciled only on its own entry.')

    // Unchanged media and originals, worker caches without private AI results, and token scopes.
    assert.deepEqual(Buffer.from(await (await fetch(api + '/' + D.id + '/assets/' + asset.id + '/content', { headers: phoneHeaders })).arrayBuffer()),
      Buffer.from(mediaBefore))
    const mediaAfter = await read(D.id)
    assert.deepEqual([mediaAfter.version, mediaAfter.original_note, mediaAfter.assets], [0, D.original_note, initial[D.id].assets])
    const cached = await page.evaluate(async () => {
      const found = []
      for (const name of await caches.keys()) {
        const cache = await caches.open(name)
        for (const request of await cache.keys()) found.push([new URL(request.url).pathname, await (await cache.match(request)).text()])
      }
      return found
    })
    assert.ok(cached.length > 0)
    assert.equal(cached.some(([path]) => path.startsWith('/api/')), false)
    assert.equal(cached.some(([, body]) => body.includes('Met ayşe after work.') || body.includes('I went to the market at 9')), false)
    const phoneRead = await read(A.id)
    assert.deepEqual([phoneRead.current_revision.kind, phoneRead.current_revision.text], ['accepted', 'I went to the market at 9 and did not buy bread.'])
    const refine = (headers, id) => call(headers, 'POST', '/' + id + '/refinements', { id: randomUUID(), expected_version: 1, source: 'current' })
    for (const headers of [phoneHeaders, captureHeaders]) {
      assert.equal((await refine(headers, A.id)).status, 403)
      assert.equal((await fetch(origin + '/api/v1/ai/status', { headers })).status, 403)
    }
    assert.equal((await call(captureHeaders, 'GET', '/' + A.id)).status, 403)
    assert.deepEqual(errors, [])
    console.log('PASS media bytes and originals unchanged, no API or AI content in worker caches, phone reads the accepted revision, and phone and capture-only tokens cannot refine or read AI status (capture cannot read).')
  } finally {
    await control('/reset', {}).catch(() => undefined)
    await page.close()
  }
}
