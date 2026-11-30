import test from 'node:test'
import assert from 'node:assert/strict'
import { beginDraft, payload, sessions, validText } from '../src/captures.ts'
import { createDrop, editDrop, deleteDrop, listDrops } from '../src/records.ts'
import { requiresLogin } from '../src/api.ts'

const original = payload(beginDraft(), '  A thought\n')
const record = { ...original, received_at: new Date().toISOString() }

test('create preserves start time and whitespace, edit sends only display text, delete has no body', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init })
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    return Response.json(init.method === 'PATCH' ? { ...record, text: 'Edited' } : record, { status: init.method === 'POST' ? 201 : 200 })
  })
  assert.deepEqual(await createDrop('csrf', original), record)
  assert.deepEqual(JSON.parse(calls[0].body), original)
  assert.equal(calls[0].headers.get('X-CSRF-Token'), 'csrf')
  const edited = await editDrop('csrf', record, 'Edited')
  assert.equal(edited.raw_text, original.raw_text)
  assert.deepEqual(JSON.parse(calls[1].body), { text: 'Edited' })
  await deleteDrop('csrf', original.id)
  assert.equal(calls[2].body, undefined)
  assert.equal(calls[2].url, '/api/v1/captures/' + original.id)
})

test('groups adjacent captures newest first, breaks only above ten minutes, ties use UUID', () => {
  const item = (id, time) => ({ ...original, id, captured_at: '2026-01-01T' + time + 'Z' })
  const drops = [item('b','10:00:00.000001'), item('z','09:49:59.999999'), item('a','10:00:00.000001'), item('c','10:10:00.000001')]
  assert.deepEqual(sessions(drops).map(group => group.map(d => d.id)), [['c','a','b'],['z']])
  assert.equal(validText(' \n'), false)
  assert.equal(validText('🌿'.repeat(10000)), true)
})

test('expired auth and network errors propagate without fallback records', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ detail: 'unauthorized' }, { status: 401 }))
  await assert.rejects(listDrops, requiresLogin)
  fetch.mock.mockImplementation(async () => { throw new TypeError('offline') })
  await assert.rejects(createDrop('csrf', original), /offline/)
})

test('rejects unrelated acknowledgements and accepts an idempotent response after an edit', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...record, raw_text: 'Other' }))
  await assert.rejects(createDrop('csrf', original), /acknowledgement/)
  fetch.mock.mockImplementation(async () => Response.json({ ...record, text: 'Later edit' }))
  assert.equal((await createDrop('csrf', original)).text, 'Later edit')
})
