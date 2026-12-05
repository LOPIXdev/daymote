import test from 'node:test'
import assert from 'node:assert/strict'
import { ApiError } from '../src/api.ts'
import {
  MAX_SOURCE_CHARS, acceptRefinement, aiStatus, eligibility, newAttempt, outcomeMessage, planDay, refinement,
  rejectRefinement, requestProblem, requestRefinement,
} from '../src/refinements.ts'

const stamp = '2026-11-29T10:00:00.231000Z'
function memory(overrides = {}) {
  return { id: crypto.randomUUID(), captured_at: stamp, received_at: stamp, capture_method: 'text', source: 'web',
    capture_offset_minutes: null, capture_zone: null, original_text: '  bugün markete gittim 🧪\r\n', original_transcript: null,
    transcript_segments: [], original_note: 'Private note', original_audio_asset_id: null, assets: [], state: 'ready',
    version: 0, current_revision: null, ...overrides }
}
function stored(attempt, overrides = {}) {
  return { id: attempt.id, memory_id: attempt.memoryId, state: 'proposed', source: 'current', input_version: attempt.version,
    source_revision_id: attempt.headId, provider: 'deepseek', model: 'm', prompt_version: 'daymote-editor-v1', started_at: stamp,
    finished_at: stamp, decided_at: null, failure: null, proposal: { id: crypto.randomUUID(), text: 'Bugün markete gittim 🧪.', note: 'Private note' },
    acceptable: true, accepted_revision_id: null, latency_ms: 5, input_tokens: 1, output_tokens: 1, ...overrides }
}
const head = (text, note = null) => ({ id: crypto.randomUUID(), kind: 'manual', provenance: 'owner_manual', input_version: 0,
  source_revision_id: null, result_version: 1, created_at: stamp, text, note })

test('only text is eligible: media-only, empty and oversized entries are never sent, and the current head text is the source', () => {
  const image = { id: crypto.randomUUID(), kind: 'image', display_filename: 'a.png', mime_type: 'image/png', size_bytes: 3, state: 'ready' }
  const media = memory({ capture_method: 'media_import', original_text: null, original_note: 'Caption only', assets: [image] })
  const noteOnly = memory({ original_text: null, capture_method: 'media_import', assets: [image], version: 1, current_revision: head(null, 'Reviewed') })
  const spaces = memory({ original_text: ' \n\t' })
  const long = memory({ original_text: '🧪'.repeat(MAX_SOURCE_CHARS + 1) })
  const exact = memory({ original_text: '🧪'.repeat(MAX_SOURCE_CHARS) }) // 24,000 UTF-16 units, 12,000 code points
  const revised = memory({ version: 1, current_revision: head('Accepted head text') })
  const transcript = memory({ capture_method: 'dictation', original_text: null, original_transcript: 'Dictated words' })
  assert.deepEqual([media, noteOnly, spaces, long, exact, revised, transcript].map(eligibility),
    ['no_text', 'no_text', 'no_text', 'too_long', 'eligible', 'eligible', 'eligible'])
  const plan = planDay([media, revised, long, transcript, noteOnly])
  assert.deepEqual([plan.eligible, plan.noText, plan.tooLong].map(group => group.map(item => item.id)),
    [[revised.id, transcript.id], [media.id, noteOnly.id], [long.id]])
  const attempt = newAttempt(revised)
  assert.deepEqual([attempt.memoryId, attempt.version, attempt.headId, attempt.text],
    [revised.id, 1, revised.current_revision.id, 'Accepted head text'])
  assert.notEqual(newAttempt(revised).id, attempt.id)
})

test('a request sends only identity, version and source, replays the same ID and validates the stored result', async t => {
  const record = memory()
  const attempt = newAttempt(record)
  const calls = []
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init })
    return Response.json(stored(attempt), { status: 201 })
  })
  const result = await requestRefinement('csrf', attempt)
  assert.equal(result.proposal.text, 'Bugün markete gittim 🧪.')
  assert.equal(calls[0].url, `/api/v1/memories/${record.id}/refinements`)
  assert.deepEqual(JSON.parse(calls[0].init.body), { id: attempt.id, expected_version: 0, source: 'current' })
  assert.equal(calls[0].init.headers.get('X-CSRF-Token'), 'csrf')
  assert.equal(calls[0].init.body.includes('Private note'), false)
  assert.equal(calls[0].init.body.includes('markete'), false, 'The server selects the text. The client never sends it.')
  fetch.mock.mockImplementation(async () => Response.json(stored(attempt, { state: 'pending', proposal: null, finished_at: null,
    acceptable: false }), { status: 202 }))
  assert.equal((await requestRefinement('csrf', attempt)).state, 'pending')
  assert.equal(JSON.parse(calls.at(-1).init.body).id, attempt.id)
  for (const change of [
    { id: crypto.randomUUID() }, { memory_id: crypto.randomUUID() }, { state: 'done' }, { input_version: 3 },
    { proposal: null }, { state: 'failed' }, { state: 'unchanged' }, { acceptable: 'yes' }, { source: 'original' },
    { proposal: { id: 'x', text: 'a', note: null } }, { state: 'rejected', acceptable: true },
  ]) {
    fetch.mock.mockImplementation(async () => Response.json(stored(attempt, change), { status: 200 }))
    await assert.rejects(requestRefinement('csrf', attempt), /Invalid/, JSON.stringify(change))
  }
})

test('accept writes the exact proposal with a fixed revision ID and reconciles a lost reply by reading that revision', async t => {
  const record = memory()
  const attempt = newAttempt(record)
  const result = refinement(stored(attempt), attempt.id, record.id)
  const revisionId = crypto.randomUUID()
  const saved = { id: revisionId, kind: 'accepted', provenance: 'owner_acceptance', input_version: 0, source_revision_id: null,
    result_version: 1, created_at: stamp, text: result.proposal.text, note: result.proposal.note }
  const calls = []
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init })
    return init.method === 'POST' ? new Response('', { status: 502 }) : Response.json(saved)
  })
  assert.deepEqual(await acceptRefinement('csrf', result, revisionId, 0), saved)
  assert.deepEqual(JSON.parse(calls[0].init.body), { revision_id: revisionId, expected_version: 0 })
  assert.equal(calls[1].url, `/api/v1/memories/${record.id}/revisions/${revisionId}`)
  for (const change of [{ kind: 'manual' }, { provenance: 'owner_manual' }, { text: 'Other' }, { result_version: 2 }]) {
    fetch.mock.mockImplementation(async () => Response.json({ ...saved, ...change }, { status: 201 }))
    await assert.rejects(acceptRefinement('csrf', result, revisionId, 0), /acknowledgement/, JSON.stringify(change))
  }
  fetch.mock.mockImplementation(async () => Response.json({ detail: 'revision_conflict' }, { status: 409 }))
  await assert.rejects(acceptRefinement('csrf', result, revisionId, 0), error => error instanceof ApiError && error.status === 409)
  assert.equal(calls.filter(call => call.init.method === 'GET').length, 1, 'A definite conflict is never reconciled as success.')
  fetch.mock.mockImplementation(async () => Response.json(stored(attempt, { state: 'rejected', acceptable: false, decided_at: stamp })))
  assert.equal((await rejectRefinement('csrf', result)).state, 'rejected')
  assert.equal(calls.at(-1).init.body, undefined)
})

test('status, outcome and request problems are classified without implying a change or a cancellation', () => {
  assert.deepEqual(aiStatus({ enabled: false, reason: 'not_configured', provider: null, model: null, prompt_version: 'x' }),
    { enabled: false, reason: 'not_configured', provider: null, model: null })
  assert.throws(() => aiStatus({ enabled: true, reason: 'not_configured', provider: 'p', model: 'm' }))
  assert.throws(() => aiStatus({ enabled: true, reason: 'configured', provider: null, model: null }))
  assert.equal(requestProblem(new TypeError('network')), 'unknown')
  assert.equal(requestProblem(new ApiError(502, 'request_failed')), 'unknown')
  assert.equal(requestProblem(new ApiError(503, 'ai_disabled')), 'disabled')
  assert.equal(requestProblem(new ApiError(409, 'refinement_busy')), 'busy')
  assert.equal(requestProblem(new ApiError(409, 'revision_conflict')), 'conflict')
  assert.equal(requestProblem(new ApiError(422, 'not_refinable')), 'no_text')
  assert.equal(requestProblem(new ApiError(422, 'source_too_large')), 'too_long')
  assert.equal(requestProblem(new ApiError(409, 'refinement_id_conflict')), 'refused')
  const attempt = newAttempt(memory())
  for (const failure of ['risky_output', 'provider_timeout', 'source_changed', 'invalid_output']) {
    const message = outcomeMessage(refinement(stored(attempt, { state: 'failed', failure, proposal: null, acceptable: false }), attempt.id, attempt.memoryId))
    assert.match(message, /Nothing was changed/)
  }
  assert.match(outcomeMessage(refinement(stored(attempt, { state: 'interrupted', proposal: null, acceptable: false }), attempt.id, attempt.memoryId)), /Nothing was changed/)
})
