import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { beginDraft, journalDay, legacyToMemory, textMemory, validText } from '../src/memories.ts'
import { createMemory, deleteMemory, listDay, readMemory, reviseMemory } from '../src/records.ts'
import { dayItems, itemId, journalContent } from '../src/day.ts'
import { login, requiresLogin } from '../src/api.ts'
import { openSession, readSession } from '../src/session.ts'
import { terminalReason } from '../src/queue.ts'
import { ApiError } from '../src/api.ts'
import { archiveLink, calendarDay, entryLink, readRoute } from '../src/navigation.ts'

const fixture = JSON.parse(await readFile(new URL('../../docs/contracts/legacy-queue-conversion.json', import.meta.url), 'utf8'))
const original = textMemory(beginDraft(), '  A thought\r\n\t💡 ')
const received = '2026-11-29T10:00:00.231000Z'
const canonicalTime = stamp => new Date(stamp).toISOString().replace('Z', '000Z')
function record(memory = original, overrides = {}) {
  return {
    id: memory.id, captured_at: canonicalTime(memory.captured_at), received_at: received,
    capture_method: memory.capture_method, source: memory.source, capture_offset_minutes: null, capture_zone: null,
    original_text: memory.original_text ?? null,
    original_transcript: memory.transcript_segments?.join('\n') ?? memory.original_transcript ?? null,
    transcript_segments: memory.transcript_segments ?? [], original_note: memory.original_note ?? null, original_audio_asset_id: null, assets: [],
    state: 'ready', version: memory.initial_review ? 1 : 0, current_revision: null, ...overrides,
  }
}
function revisionOf(id, base, text, note = null) {
  return { id, kind: 'manual', provenance: 'owner_manual', input_version: base, source_revision_id: null,
    result_version: base + 1, created_at: received, text, note }
}

test('create sends the canonical payload exactly once per draft and verifies the acknowledgement', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init })
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    return Response.json(record(), { status: 201 })
  })
  assert.deepEqual(await createMemory('csrf', original), record())
  assert.equal(calls[0].url, '/api/v1/memories')
  assert.deepEqual(JSON.parse(calls[0].body), original)
  assert.deepEqual(Object.keys(JSON.parse(calls[0].body)).sort(), ['capture_method', 'captured_at', 'id', 'original_text', 'source'])
  assert.equal(calls[0].headers.get('X-CSRF-Token'), 'csrf')
  assert.equal(calls[0].headers.get('Content-Type'), 'application/json')
  await deleteMemory('csrf', original.id)
  assert.equal(calls[1].body, undefined)
  assert.equal(calls[1].url, '/api/v1/memories/' + original.id)
})

test('unrelated or incomplete acknowledgements never clear a pending row, while a replay after an edit does', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(record()))
  for (const change of [
    { original_text: 'Other' }, { id: crypto.randomUUID() }, { captured_at: '2026-01-01T00:00:00.000000Z' },
    { source: 'android' }, { capture_method: 'dictation' }, { received_at: '2026-11-29T10:00:00Z' }, { state: 'pending' },
    { original_transcript: 'Unexpected' }, { transcript_segments: ['Unexpected'] }, { version: -1 }, { current_revision: { id: 'x' } },
  ]) {
    fetch.mock.mockImplementation(async () => Response.json(record(original, change), { status: 201 }))
    await assert.rejects(createMemory('csrf', original), /acknowledgement|Invalid/, JSON.stringify(change))
  }
  fetch.mock.mockImplementation(async () => Response.json(record(original), { status: 202 }))
  await assert.rejects(createMemory('csrf', original), /acknowledgement/)
  const later = revisionOf(crypto.randomUUID(), 0, 'Later edit')
  fetch.mock.mockImplementation(async () => Response.json(record(original, { version: 1, current_revision: later })))
  assert.equal((await createMemory('csrf', original)).current_revision.text, 'Later edit')
})

test('dictation acknowledgements must retain every accepted segment and the joined transcript', async t => {
  const dictation = { ...beginDraft(), capture_method: 'dictation', source: 'web', transcript_segments: [' First ', 'Second\n'], initial_review: { text: 'First Second' } }
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(record(dictation), { status: 201 }))
  assert.equal((await createMemory('csrf', dictation)).original_transcript, ' First \nSecond\n')
  fetch.mock.mockImplementation(async () => Response.json(record(dictation, { transcript_segments: [' First '] }), { status: 201 }))
  await assert.rejects(createMemory('csrf', dictation), /acknowledgement/)
  fetch.mock.mockImplementation(async () => Response.json(record(dictation, { version: 0 }), { status: 201 }))
  await assert.rejects(createMemory('csrf', dictation), /acknowledgement/)
})

test('legacy pending rows convert exactly as the shared cross-client fixture specifies', () => {
  for (const { name, legacy, canonical } of fixture.valid) assert.deepEqual(legacyToMemory(legacy), canonical, name)
  for (const { name, legacy } of fixture.invalid) assert.equal(legacyToMemory(legacy), null, name)
  for (const value of [null, 'text', [], { ...fixture.valid[0].legacy, text: 7 }, { ...fixture.valid[0].legacy, source: 'dropi' }]) {
    assert.equal(legacyToMemory(value), null)
  }
})

test('day reads follow signed cursors to completion and reject mismatched pages', async t => {
  const second = record(textMemory(beginDraft(), 'Second'))
  const urls = []
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url)
    const next = !url.includes('cursor=')
    return Response.json({ journal_zone: 'Europe/Istanbul', from_day: '2026-11-29', to_day: '2026-11-29',
      items: [next ? record() : second], next_cursor: next ? 'abc.def' : null })
  })
  const page = await listDay('csrf', '2026-11-29')
  assert.deepEqual(page.items.map(item => item.id), [original.id, second.id])
  assert.equal(page.zone, 'Europe/Istanbul')
  assert.deepEqual(urls, ['/api/v1/memories?day=2026-11-29&limit=100', '/api/v1/memories?day=2026-11-29&limit=100&cursor=abc.def'])
  fetch.mock.mockImplementation(async () => Response.json({ journal_zone: 'UTC', from_day: '2026-11-28', to_day: '2026-11-28', items: [], next_cursor: null }))
  await assert.rejects(listDay('csrf', '2026-11-29'), /Invalid journal/)
  fetch.mock.mockImplementation(async () => Response.json({ journal_zone: 'UTC', from_day: '2026-11-29', to_day: '2026-11-29', items: [], next_cursor: 'again' }))
  const before = fetch.mock.callCount()
  await assert.rejects(listDay('csrf', '2026-11-29'), /more entries/)
  assert.equal(fetch.mock.callCount() - before, 20)
})

test('entry reads reject another identity or invalid attachment metadata and use the caller cancellation', async t => {
  const signal = new AbortController().signal
  const attachment = { id: crypto.randomUUID(), kind: 'image', display_filename: 'fixture.png', mime_type: 'image/png', size_bytes: 32, state: 'ready' }
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/v1/memories/' + original.id)
    assert.equal(init.headers.get('X-CSRF-Token'), 'csrf')
    assert.equal(init.cache, 'no-store')
    assert.ok(init.signal)
    return Response.json(record(original, { assets: [attachment] }))
  })
  assert.deepEqual((await readMemory('csrf', original.id, signal)).assets, [attachment])
  fetch.mock.mockImplementation(async () => Response.json(record({ ...original, id: crypto.randomUUID() })))
  await assert.rejects(readMemory('csrf', original.id, signal), /Invalid entry/)
  fetch.mock.mockImplementation(async () => Response.json(record(original, { assets: [{ ...attachment, kind: 'script' }] })))
  await assert.rejects(readMemory('csrf', original.id, signal), /Invalid memory/)
})

test('notes are preserved exactly and a mismatched note cannot acknowledge a queued capture', async t => {
  const note = '  Extra context\n 🧪 '
  const memory = textMemory(beginDraft(), 'Original', note)
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.deepEqual(JSON.parse(init.body), memory)
    return Response.json(record(memory), { status: 201 })
  })
  assert.equal((await createMemory('csrf', memory)).original_note, note)
  fetch.mock.mockImplementation(async () => Response.json(record(memory, { original_note: note.trim() }), { status: 201 }))
  await assert.rejects(createMemory('csrf', memory), /Unrecognized memory acknowledgement/)
})

test('hash routes validate journal calendar days and UUIDs', () => {
  assert.deepEqual(readRoute('#today'), { kind: 'today' })
  assert.deepEqual(readRoute(''), { kind: 'cover' })
  assert.deepEqual(readRoute('#about'), { kind: 'about' })
  assert.deepEqual(readRoute('#how-to'), { kind: 'howto' })
  assert.deepEqual(readRoute('#sample'), { kind: 'sample' })
  assert.deepEqual(readRoute('#capture'), { kind: 'capture' })
  assert.deepEqual(readRoute('#capture/video'), { kind: 'capture', tool: 'video' })
  assert.deepEqual(readRoute('#settings'), { kind: 'settings' })
  assert.deepEqual(readRoute(archiveLink('2028-02-29')), { kind: 'archive', day: '2028-02-29' })
  assert.deepEqual(readRoute(entryLink(original.id)), { kind: 'entry', id: original.id })
  assert.deepEqual(readRoute(archiveLink('2028-02-29', 'refined')), { kind: 'archive', day: '2028-02-29', view: 'refined' })
  assert.deepEqual(readRoute(entryLink(original.id, 'refined')), { kind: 'entry', id: original.id, view: 'refined' })
  for (const hash of ['#entry/no-id', '#archive/2026-02-29', '#archive/0000-01-01', '#archive/2026-04-31', '#capture/other', '#about/extra', '#unknown']) {
    assert.deepEqual(readRoute(hash), { kind: 'cover' })
  }
  assert.equal(calendarDay('2026-13-01'), false)
})

test('a revision snapshots the submitted text and note and confirms a lost reply by its own ID', async t => {
  const current = record(original, { original_note: 'Kept note' })
  const revisionId = crypto.randomUUID()
  const content = { text: 'Edited', note: '  Edited note\r\n' }
  const committed = revisionOf(revisionId, 0, content.text, content.note)
  const calls = []
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init })
    if (init.method === 'POST') throw new TypeError('connection reset')
    return Response.json(committed)
  })
  const updated = await reviseMemory('csrf', current, content, revisionId)
  assert.deepEqual(JSON.parse(calls[0].body), { id: revisionId, expected_version: 0, ...content })
  assert.equal(calls[1].url, `/api/v1/memories/${original.id}/revisions/${revisionId}`)
  assert.deepEqual(updated, committed)

  fetch.mock.mockImplementation(async (url, init) => init.method === 'POST'
    ? Response.json({ detail: 'revision_conflict' }, { status: 409 })
    : Response.json({ detail: 'revision_not_found' }, { status: 404 }))
  await assert.rejects(reviseMemory('csrf', current, content, revisionId), error => error.detail === 'revision_conflict')
  calls.length = 0
  fetch.mock.mockImplementation(async (url, init) => { calls.push(init.method); return Response.json({ detail: 'unauthorized' }, { status: 401 }) })
  await assert.rejects(reviseMemory('csrf', current, content, revisionId), requiresLogin)
  assert.deepEqual(calls, ['POST'])
  fetch.mock.mockImplementation(async () => Response.json(revisionOf(revisionId, 0, 'Different'), { status: 201 }))
  await assert.rejects(reviseMemory('csrf', current, content, revisionId), /acknowledgement/)
  fetch.mock.mockImplementation(async (_url, init) => init.method === 'POST'
    ? new Response(null, { status: 502 }) : Response.json(committed))
  assert.deepEqual(await reviseMemory('csrf', current, content, revisionId), committed)
  fetch.mock.mockImplementation(async (_url, init) => new Response(null, { status: init.method === 'POST' ? 502 : 401 }))
  await assert.rejects(reviseMemory('csrf', current, content, revisionId), requiresLogin)
})

test('journal views share the source row and use only the accepted head for refined content', () => {
  const revision = { ...revisionOf(crypto.randomUUID(), 0, null), kind: 'accepted', provenance: 'owner_acceptance' }
  const synced = { kind: 'synced', record: record(original, { original_note: 'Original note', current_revision: revision, version: 1 }) }
  assert.deepEqual(journalContent(synced, 'original'), { text: original.original_text, note: 'Original note', revision: null })
  assert.deepEqual(journalContent(synced, 'refined'), { text: original.original_text, note: null, revision })
  const media = { kind: 'synced', record: record(original, { original_text: null, original_note: null, current_revision: null }) }
  assert.deepEqual(journalContent(media, 'refined'), { text: '', note: null, revision: null })
  const local = { kind: 'local', row: { owner: 'synthetic', memory: { ...original, initial_review: { text: 'Unsent review' } } } }
  assert.deepEqual(journalContent(local, 'refined'), journalContent(local, 'original'))
})

test('terminal reasons stop only definitive rejections and keep auth and transient failures retryable', () => {
  assert.match(terminalReason(new ApiError(409, 'memory_deleted')), /deleted/)
  assert.match(terminalReason(new ApiError(409, 'memory_id_conflict')), /different entry/)
  assert.match(terminalReason(new ApiError(422, 'media_upload_unavailable')), /rejected/)
  for (const error of [new ApiError(401, 'unauthorized'), new ApiError(403, 'invalid_csrf_token'), new ApiError(503, 'request_failed'),
    new ApiError(429, 'request_failed'), new TypeError('offline'), new Error('Unrecognized memory acknowledgement')]) {
    assert.equal(terminalReason(error), null)
  }
})

test('journal days follow the configured zone at UTC boundaries and merge same-day pending rows in capture order', () => {
  assert.equal(journalDay('2026-11-28T20:59:59.999999Z', 'Europe/Istanbul'), '2026-11-28')
  assert.equal(journalDay('2026-11-28T21:00:00.000000Z', 'Europe/Istanbul'), '2026-11-29')
  assert.equal(journalDay('2026-11-28T21:00:00.000000Z', 'UTC'), '2026-11-28')
  const at = (id, captured_at) => record({ ...original, id, captured_at })
  const synced = [at('00000000-0000-4000-8000-000000000002', '2026-11-28T21:00:00.000001Z'),
    at('00000000-0000-4000-8000-000000000003', '2026-11-29T05:00:00.000000Z')]
  const pending = [
    { owner: 'o', memory: { ...original, id: '00000000-0000-4000-8000-000000000001', captured_at: '2026-11-28T21:00:00.000Z' } },
    { owner: 'o', memory: { ...original, id: '00000000-0000-4000-8000-000000000003', captured_at: '2026-11-29T05:00:00.000Z' } },
    { owner: 'o', memory: { ...original, id: '00000000-0000-4000-8000-000000000009', captured_at: '2026-11-28T20:59:59.999Z' } },
  ]
  const items = dayItems(synced, pending, '2026-11-29', 'Europe/Istanbul')
  assert.deepEqual(items.map(itemId), ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003'])
  assert.deepEqual(items.map(item => item.kind), ['local', 'synced', 'local'])
  const conflict = { ...pending[1], blocked: 'conflict', memory: { ...pending[1].memory, original_text: 'Different original' } }
  assert.equal(dayItems(synced, [conflict], '2026-11-29', 'Europe/Istanbul').at(-1).kind, 'synced')
  assert.equal(validText(' \n'), false)
  assert.equal(validText('🌿'.repeat(10000)), true)
})

test('expired auth and network errors propagate without fallback records', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.equal(init.headers.get('X-CSRF-Token'), 'csrf')
    return Response.json({ detail: 'unauthorized' }, { status: 401 })
  })
  await assert.rejects(() => listDay('csrf', '2026-11-29'), requiresLogin)
  fetch.mock.mockImplementation(async () => { throw new TypeError('offline') })
  await assert.rejects(createMemory('csrf', original), /offline/)
})

test('login exposes only the verified owner and CSRF response', async t => {
  const ownerId = 'a'.repeat(32)
  const csrf = 'b'.repeat(64)
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/v1/auth/login')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.redirect, 'error')
    return Response.json({ csrf_token: csrf, owner_id: ownerId, credential: 'ignored' })
  })
  assert.deepEqual(await login('fixture'), { csrf, ownerId })
  fetch.mock.mockImplementation(async () => Response.json({ csrf_token: csrf }))
  await assert.rejects(() => login('fixture'), /Invalid login response/)
})

test('queue scope survives session rotation and isolates owner, destination and legacy sessions', t => {
  const origin = { origin: 'https://one.example.test' }
  const fakeStorage = () => {
    const entries = new Map()
    return { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value) }
  }
  for (const [key, value] of Object.entries({ location: origin, localStorage: fakeStorage(), sessionStorage: fakeStorage() })) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => { if (saved) Object.defineProperty(globalThis, key, saved); else delete globalThis[key] })
  }
  const ownerId = 'a'.repeat(32)
  const first = openSession({ csrf: 'first', ownerId })
  const rotated = openSession({ csrf: 'second', ownerId })
  assert.equal(first.owner, rotated.owner)
  assert.notEqual(first.generation, rotated.generation)
  assert.deepEqual(readSession(), rotated)
  assert.notEqual(openSession({ csrf: 'second', ownerId: 'b'.repeat(32) }).owner, rotated.owner)
  origin.origin = 'https://two.example.test'
  assert.equal(readSession(), null)
  assert.notEqual(openSession({ csrf: 'second', ownerId }).owner, rotated.owner)
  const activeSession = readSession()
  sessionStorage.setItem('daymote.session', JSON.stringify({ ...activeSession, owner: 'c'.repeat(64) }))
  assert.equal(readSession(), null)
})
