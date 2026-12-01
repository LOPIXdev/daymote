import assert from 'node:assert/strict'
import test from 'node:test'
import { readOriginal } from '../src/privateOriginal.ts'
import { mediaLimits } from '../src/mediaFormats.ts'

const asset = { id: '7a05ac27-233a-498f-b761-2fe0b70634cb', kind: 'image', mime_type: 'image/png', size_bytes: 12 }
const memory = '727ecf46-db24-48e1-ab20-302fa79553c3'
const headers = { 'Content-Length': '12', 'Content-Type': 'image/png' }
const signal = () => new AbortController().signal

test('bounded original reads authenticate and retain exact bytes', async t => {
  const original = Uint8Array.from({ length: 12 }, (_, index) => index)
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, `/api/v1/memories/${memory}/assets/${asset.id}/content`)
    assert.equal(init.headers.get('X-CSRF-Token'), 'csrf')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.redirect, 'error')
    return new Response(original, { headers })
  })
  assert.deepEqual(new Uint8Array(await (await readOriginal('csrf', memory, asset, signal())).arrayBuffer()), original)
})

test('oversized declarations, mismatched headers and truncated or overflowing responses never produce an original', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('Invalid declarations must fail before fetch'))
  await assert.rejects(readOriginal('csrf', memory, { ...asset, size_bytes: mediaLimits.bytes.image + 1 }, signal()), /supported size/)
  fetch.mock.mockImplementation(async () => new Response(new Uint8Array(12), { headers: { ...headers, 'Content-Type': 'text/html' } }))
  await assert.rejects(readOriginal('csrf', memory, asset, signal()), /metadata/)
  fetch.mock.mockImplementation(async () => new Response(new Uint8Array(11), { headers }))
  await assert.rejects(readOriginal('csrf', memory, asset, signal()), /incomplete/)
  let cancelled = false
  fetch.mock.mockImplementation(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(13)) },
    cancel() { cancelled = true },
  }), { headers }))
  await assert.rejects(readOriginal('csrf', memory, asset, signal()), /larger/)
  assert.equal(cancelled, true)
})
