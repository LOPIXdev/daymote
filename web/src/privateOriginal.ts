import { request } from './api.ts'
import { mediaLimits } from './mediaFormats.ts'
import type { AssetMetadata } from './memories.ts'

export const originalPath = (memoryId: string, assetId: string) => `/memories/${memoryId}/assets/${assetId}/content`

export async function readOriginal(csrf: string, memoryId: string, asset: AssetMetadata, signal: AbortSignal) {
  if (asset.size_bytes < 1 || asset.size_bytes > mediaLimits.bytes[asset.kind]) throw new Error('Original exceeds the supported size.')
  const response = await request(originalPath(memoryId, asset.id), 'GET', csrf, undefined, signal,
    { image: 30000, audio: 120000, video: 240000 }[asset.kind])
  if (response.status !== 200 || !response.body || response.headers.get('Content-Type') !== asset.mime_type
    || response.headers.get('Content-Length') !== String(asset.size_bytes)) {
    await response.body?.cancel()
    throw new Error('Original metadata differs from the journal.')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let received = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      received += part.value.byteLength
      if (received > asset.size_bytes) throw new Error('Original is larger than the journal metadata.')
      chunks.push(part.value)
    }
    if (received !== asset.size_bytes) throw new Error('Original transfer was incomplete.')
    return new Blob(chunks, { type: asset.mime_type })
  } finally {
    if (received !== asset.size_bytes) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
