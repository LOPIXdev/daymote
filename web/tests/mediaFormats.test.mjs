import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { inspectMedia, mediaLimits, pickerFormats, safeFilename } from '../src/mediaFormats.ts'
import { manifest } from '../src/mediaProtocol.ts'

const fixture = name => readFile(new URL('../../backend/tests/fixtures/sp34/' + name, import.meta.url))

test('picker types and bounded byte inspection accept the original PNG, WAV and MP4 fixtures', async () => {
  for (const [kind, name, mime, declaration] of [
    ['image', 'photo.png', 'image/png', ''], ['audio', 'tone.wav', 'audio/wav', 'audio/x-wav'],
    ['video', 'clip.mp4', 'video/mp4', 'application/octet-stream'],
  ]) {
    const bytes = await fixture(name)
    assert.equal((await inspectMedia(kind, new Blob([bytes], { type: declaration }))).mime, mime)
    assert.ok(pickerFormats(kind).includes(mime))
  }
  assert.equal(safeFilename('synthetic original.png'), true)
  for (const name of ['../photo.png', 'C:\\photo.png', '.']) assert.equal(safeFilename(name), false)
})

test('empty or oversized media fails before reading bytes and mislabeled and unsupported containers fail the signature check', async () => {
  for (const [kind, declared, content] of [
    ['image', 'image/png', '<html>not a photo</html>'], ['image', 'image/svg+xml', '<svg></svg>'],
    ['video', 'video/mp4', '\u0000\u0000\u0000\u0018ftypqt  more contents'], ['image', 'image/heic', '....ftypheic'],
    ['video', 'video/webm', Buffer.from('1a45dfa36d6174726f736b61', 'hex')],
  ]) {
    await assert.rejects(inspectMedia(kind, new Blob([content], { type: declared })), /Unsupported format/)
  }
  await assert.rejects(inspectMedia('audio', new Blob()), /empty/)
  await assert.rejects(inspectMedia('image', { size: mediaLimits.bytes.image + 1, slice: () => assert.fail('read oversized input') }), /15 MiB/)
})

test('staging validates the declared format and hashes the original bytes without rewriting the draft', async () => {
  const bytes = await fixture('tone.wav')
  const draft = { id: randomUUID(), captured_at: '2026-02-09T17:45:12.345Z', capture_method: 'media_import', original_note: '  note\n' }
  const input = { id: randomUUID(), kind: 'audio', mime: 'audio/wav', filename: 'original.wav', blob: new Blob([bytes]) }
  const staged = await manifest(draft, [input])
  assert.equal(staged.captured_at, draft.captured_at)
  assert.equal(staged.original_note, draft.original_note)
  assert.deepEqual(staged.assets, [{ id: input.id, kind: 'audio', display_filename: input.filename,
    mime_type: 'audio/wav', size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }])
  await assert.rejects(manifest(draft, [{ ...input, mime: 'audio/mpeg' }]), /Unsupported format/)
})
