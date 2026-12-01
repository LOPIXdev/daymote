import test from 'node:test'
import assert from 'node:assert/strict'
import { beginDraft, payload, sessions, validText } from '../src/captures.ts'
import { createDrop, editDrop, deleteDrop, listDrops } from '../src/records.ts'
import { login, requiresLogin } from '../src/api.ts'
import { openSession, readSession } from '../src/session.ts'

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
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.equal(init.headers.get('X-CSRF-Token'), 'csrf')
    return Response.json({ detail: 'unauthorized' }, { status: 401 })
  })
  await assert.rejects(() => listDrops('csrf'), requiresLogin)
  fetch.mock.mockImplementation(async () => { throw new TypeError('offline') })
  await assert.rejects(createDrop('csrf', original), /offline/)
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

test('rejects unrelated acknowledgements and accepts an idempotent response after an edit', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...record, raw_text: 'Other' }))
  await assert.rejects(createDrop('csrf', original), /acknowledgement/)
  fetch.mock.mockImplementation(async () => Response.json({ ...record, text: 'Later edit' }))
  assert.equal((await createDrop('csrf', original)).text, 'Later edit')
})
