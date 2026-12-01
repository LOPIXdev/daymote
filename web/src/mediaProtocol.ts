import { ApiError, request } from './api.ts'
import { instant, UUID, type Draft } from './memories.ts'

const MiB = 1024 * 1024
export const mediaLimits = {
  bytes: { image: 15 * MiB, audio: 25 * MiB, video: 80 * MiB },
  perMemory: 160 * MiB, localBytes: 320 * MiB, localJobs: 16, perMemoryCount: 8,
}
const types = {
  image: ['image/jpeg', 'image/png', 'image/webp'],
  audio: ['audio/aac', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm'],
  video: ['video/mp4', 'video/webm'],
}
export type MediaKind = keyof typeof types
export type MediaInput = { id: string, kind: MediaKind, filename: string, mime: string, blob: Blob }
export type MediaDraft = Draft & {
  capture_method: 'media_import' | 'audio_recording'
  original_audio_asset_id?: string
  original_note?: string
}
export type Asset = {
  id: string, kind: MediaKind, display_filename: string, mime_type: string, size_bytes: number, sha256: string
}
export type MediaMemory = MediaDraft & { source: 'web', assets: Asset[] }
export type MediaState = 'pending' | 'uploading' | 'retryable' | 'blocked' | 'auth_paused' | 'cancelled' | 'synced'
export type AssetState = MediaState | 'uploaded'
export type MediaProgress = { id: string, state: AssetState, total: number, sent: number | null }
export type MediaStatus = {
  id: string, capturedAt: string, state: MediaState, assets: MediaProgress[], reason?: string,
}
export class MediaProtocolError extends Error {}
export class LocalMediaError extends Error {}

export async function manifest(draft: MediaDraft, inputs: readonly MediaInput[]): Promise<MediaMemory> {
  const ids = inputs.map(input => input.id)
  if (!UUID.test(draft.id) || !CAPTURE_STAMP.test(draft.captured_at) || !Number.isFinite(Date.parse(draft.captured_at))
    || !inputs.length || inputs.length > mediaLimits.perMemoryCount
    || new Set(ids).size !== ids.length || ids.some(id => !UUID.test(id) || id !== id.toLowerCase())
    || draft.id !== draft.id.toLowerCase()
    || inputs.reduce((total, input) => total + input.blob.size, 0) > mediaLimits.perMemory
    || (draft.capture_method === 'audio_recording' && !draft.original_audio_asset_id)
    || (draft.original_audio_asset_id && !inputs.some(input => input.id === draft.original_audio_asset_id && input.kind === 'audio'))) {
    throw new LocalMediaError('Invalid media draft or attachment limit exceeded.')
  }
  const assets: Asset[] = []
  for (const input of inputs) {
    if (!types[input.kind]?.includes(input.mime) || input.blob.size < 1 || input.blob.size > mediaLimits.bytes[input.kind]
      || !input.filename.trim() || ['.', '..'].includes(input.filename) || Array.from(input.filename).length > 255
      || /[/\\:\p{C}]/u.test(input.filename)) {
      throw new LocalMediaError('Unsupported attachment name, format or size.')
    }
    // SubtleCrypto requires a contiguous buffer. Hash one bounded file at a time.
    const digest = await crypto.subtle.digest('SHA-256', await input.blob.arrayBuffer())
    const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    assets.push({ id: input.id, kind: input.kind, display_filename: input.filename,
      mime_type: input.mime, size_bytes: input.blob.size, sha256 })
  }
  return { id: draft.id, captured_at: draft.captured_at, capture_method: draft.capture_method, source: 'web',
    original_audio_asset_id: draft.original_audio_asset_id, original_note: draft.original_note, assets }
}

const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/
const CAPTURE_STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/
function stamp(value: unknown): value is string {
  if (typeof value !== 'string' || !UTC.test(value)) return false
  const millis = Date.parse(value)
  return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 23) === value.slice(0, 23)
}

function receipt(value: unknown, memory: MediaMemory, ready: boolean, allowReaderRecord = false) {
  const row = value as { id?: string, captured_at?: string, received_at?: string, state?: string,
    capture_method?: string, source?: string, assets?: Array<Partial<Asset> & { state?: string, failure?: unknown }> } | null
  if (!row || row.id !== memory.id || !stamp(row.captured_at) || instant(row.captured_at) !== instant(memory.captured_at)
    || !stamp(row.received_at) || !['ready', 'pending'].includes(row.state ?? '') || (ready && row.state !== 'ready')
    || !Array.isArray(row.assets) || row.assets.length !== memory.assets.length) {
    throw new MediaProtocolError('Invalid memory acknowledgement.')
  }
  // SP3.2 returns the full reader record on an already-ready declaration replay.
  // That record has no digest and is only a hint to proceed directly to finalize.
  const reader = allowReaderRecord && row.state === 'ready' && row.capture_method === memory.capture_method && row.source === memory.source
  const uploaded = new Set<string>()
  for (const asset of memory.assets) {
    const matches = row.assets.filter(entry => entry?.id === asset.id)
    const entry = matches[0]
    if (matches.length !== 1 || entry.size_bytes !== asset.size_bytes
      || (reader ? (entry.sha256 !== undefined || entry.kind !== asset.kind || entry.mime_type !== asset.mime_type
          || entry.display_filename !== asset.display_filename || entry.state !== 'ready')
        : (entry.sha256 !== asset.sha256 || !['ready', 'pending', 'staging', 'failed'].includes(entry.state ?? '')
          || (entry.state === 'failed' ? typeof entry.failure !== 'string' : entry.failure !== null)))) {
      throw new MediaProtocolError('Invalid attachment acknowledgement.')
    }
    if (entry.state === 'ready') uploaded.add(asset.id)
  }
  if ((row.state === 'ready') !== (uploaded.size === memory.assets.length)) {
    throw new MediaProtocolError('Inconsistent attachment acknowledgement.')
  }
  return { uploaded: reader ? new Set<string>() : uploaded, readyReaderRecord: reader }
}

function uploadReceipt(value: unknown, memory: MediaMemory, asset: Asset) {
  const row = value as { memory_id?: string, asset_id?: string, state?: string, size_bytes?: number,
    sha256?: string, memory_state?: string } | null
  if (!row || row.memory_id !== memory.id || row.asset_id !== asset.id || row.state !== 'ready'
    || row.size_bytes !== asset.size_bytes || row.sha256 !== asset.sha256
    || !['ready', 'pending'].includes(row.memory_state ?? '')) throw new MediaProtocolError('Invalid upload acknowledgement.')
}

async function readJson(response: Response, codes: number[]) {
  if (!codes.includes(response.status)) throw new MediaProtocolError('Unexpected acknowledgement status.')
  try { return await response.json() }
  catch { throw new MediaProtocolError('Invalid acknowledgement body.') }
}

export const mediaHttp = {
  async declare(csrf: string, memory: MediaMemory, signal: AbortSignal) {
    const response = await request('/memories', 'POST', csrf, memory, signal)
    return receipt(await readJson(response, [200, 201]), memory, false, response.status === 200)
  },
  async finalize(csrf: string, memory: MediaMemory, signal: AbortSignal) {
    const response = await request('/memories/' + memory.id + '/finalize', 'POST', csrf, undefined, signal, 60000)
    receipt(await readJson(response, [200]), memory, true)
  },
  async upload(csrf: string, memory: MediaMemory, asset: Asset, blob: Blob, signal: AbortSignal,
    progress: (bytes: number) => void) {
    if (blob.size !== asset.size_bytes) throw new LocalMediaError('The saved attachment size changed.')
    const url = new URL('/api/v1/memories/' + memory.id + '/assets/' + asset.id + '/content', location.origin).href
    await new Promise<void>((resolve, reject) => {
      signal.throwIfAborted()
      const xhr = new XMLHttpRequest()
      const abort = () => xhr.abort()
      xhr.open('PUT', url)
      xhr.timeout = { image: 120000, audio: 240000, video: 600000 }[asset.kind]
      xhr.responseType = 'json'
      xhr.setRequestHeader('Content-Type', asset.mime_type)
      xhr.setRequestHeader('X-CSRF-Token', csrf)
      xhr.setRequestHeader('Cache-Control', 'no-store')
      xhr.upload.onprogress = event => progress(Math.min(asset.size_bytes, event.loaded))
      xhr.onload = () => {
        try {
          if (xhr.responseURL !== url) throw new MediaProtocolError('Unexpected upload destination.')
          if (![200, 201].includes(xhr.status)) throw new ApiError(xhr.status, xhr.response?.detail ?? 'request_failed')
          uploadReceipt(xhr.response, memory, asset)
          resolve()
        } catch (error) { reject(error) }
      }
      xhr.onerror = xhr.ontimeout = () => reject(new Error('Upload connection interrupted.'))
      xhr.onabort = () => reject(new DOMException('Upload cancelled.', 'AbortError'))
      xhr.onloadend = () => signal.removeEventListener('abort', abort)
      signal.addEventListener('abort', abort, { once: true })
      try { xhr.send(blob) }
      catch (error) { signal.removeEventListener('abort', abort); reject(error) }
    })
  },
}

export function mediaFailure(error: unknown): { state: MediaState, reason: string } {
  if (error instanceof ApiError) {
    if ([401, 403].includes(error.status)) return { state: 'auth_paused', reason: 'access' }
    if ([408, 425, 429].includes(error.status) || error.status >= 500
      || (error.status === 409 && ['upload_in_progress', 'upload_superseded', 'media_incomplete'].includes(error.detail))) {
      return { state: 'retryable', reason: 'server' }
    }
    return { state: 'blocked', reason: 'rejected' }
  }
  if (error instanceof LocalMediaError) return { state: 'blocked', reason: 'local_original' }
  return { state: 'retryable', reason: error instanceof MediaProtocolError ? 'unconfirmed' : 'interrupted' }
}
