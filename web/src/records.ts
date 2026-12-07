import { ApiError, request, requiresLogin } from './api.ts'
import {
  UUID, assetLabels, journalDay, matchesOriginal, methods, sources,
  type AssetMetadata, type MemoryCreate, type MemoryRecord, type Revision,
} from './memories.ts'

const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/
const MAX_DAY_PAGES = 20

function stamp(value: unknown): value is string {
  return typeof value === 'string' && UTC.test(value) && Number.isFinite(Date.parse(value))
}
function optionalText(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}
function version(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}
function id(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

function assetMetadata(value: unknown): value is AssetMetadata {
  const asset = value as Partial<AssetMetadata> | null
  return !!asset && id(asset.id) && typeof asset.kind === 'string' && Object.hasOwn(assetLabels, asset.kind)
    && typeof asset.display_filename === 'string' && typeof asset.mime_type === 'string'
    && version(asset.size_bytes) && asset.state === 'ready'
}

export function revision(value: unknown): Revision {
  const r = value as Partial<Revision> | null
  if (!r || !id(r.id) || !['manual', 'accepted'].includes(r.kind as string) || typeof r.provenance !== 'string'
    || !version(r.input_version) || !version(r.result_version) || !(r.source_revision_id === null || id(r.source_revision_id))
    || !stamp(r.created_at) || !optionalText(r.text) || !optionalText(r.note)) {
    throw new Error('Invalid revision response')
  }
  return r as Revision
}

export function memoryRecord(value: unknown): MemoryRecord {
  const r = value as Partial<MemoryRecord> | null
  if (!r || !id(r.id) || !stamp(r.captured_at) || !stamp(r.received_at)
    || !r.capture_method || !Object.hasOwn(methods, r.capture_method) || !r.source || !Object.hasOwn(sources, r.source)
    || !optionalText(r.original_text) || !optionalText(r.original_transcript) || !optionalText(r.original_note)
    || !Array.isArray(r.transcript_segments) || !r.transcript_segments.every(segment => typeof segment === 'string')
    || !Array.isArray(r.assets) || !r.assets.every(assetMetadata) || r.state !== 'ready' || !version(r.version)
    || !(r.original_audio_asset_id === null || id(r.original_audio_asset_id))) {
    throw new Error('Invalid memory response')
  }
  if (r.current_revision !== null) revision(r.current_revision)
  return r as MemoryRecord
}

/** Accepts only an acknowledgement for this exact identity and original content. */
export async function createMemory(csrf: string, item: MemoryCreate): Promise<MemoryRecord> {
  const response = await request('/memories', 'POST', csrf, item)
  const result = memoryRecord(await response.json())
  if (![200, 201].includes(response.status) || !matchesOriginal(result, item)
    || result.version < (item.initial_review ? 1 : 0)) {
    throw new Error('Unrecognized memory acknowledgement')
  }
  return result
}

async function dayPage(csrf: string, day: string, limit: number, cursor: string | null, signal?: AbortSignal) {
  const query = new URLSearchParams({ day, limit: String(limit) })
  if (cursor) query.set('cursor', cursor)
  const data = await (await request('/memories?' + query, 'GET', csrf, undefined, signal)).json()
  if (!data || typeof data.journal_zone !== 'string' || data.from_day !== day || data.to_day !== day
    || !Array.isArray(data.items) || data.items.length > limit
    || !(data.next_cursor === null || (typeof data.next_cursor === 'string' && data.next_cursor.length > 0))) {
    throw new Error('Invalid journal response')
  }
  const zone: string = data.journal_zone
  journalDay(new Date(), zone) // Reject an unrecognized zone before applying it to the workspace.
  return { zone, items: data.items.map(memoryRecord) as MemoryRecord[], cursor: data.next_cursor as string | null }
}

export async function readJournalZone(csrf: string, day: string, signal: AbortSignal) {
  return (await dayPage(csrf, day, 1, null, signal)).zone
}

/** Read one journal day, with a limit on both page size and page count. */
export async function listDay(csrf: string, day: string, signal?: AbortSignal): Promise<{ zone: string, items: MemoryRecord[] }> {
  const items: MemoryRecord[] = []
  let cursor: string | null = null
  let zone: string | null = null
  for (let page = 0; page < MAX_DAY_PAGES; page++) {
    const result = await dayPage(csrf, day, 100, cursor, signal)
    if (zone !== null && result.zone !== zone) throw new Error('Invalid journal response')
    zone = result.zone
    items.push(...result.items)
    cursor = result.cursor
    if (!cursor) return { zone, items }
  }
  throw new Error('This day has more entries than the journal can show.')
}

const MAX_RANGE_PAGES = 12

/**
 * Read one inclusive range of at most 31 calendar days through the existing `from_day`/`to_day` query.
 * The archive uses it for one month at a time. Reading stops after a bounded number of pages and says so.
 */
export async function listRange(csrf: string, from: string, to: string, signal?: AbortSignal):
  Promise<{ zone: string, items: MemoryRecord[], truncated: boolean }> {
  const items: MemoryRecord[] = []
  let cursor: string | null = null
  let zone: string | null = null
  for (let page = 0; page < MAX_RANGE_PAGES; page++) {
    const query = new URLSearchParams({ from_day: from, to_day: to, limit: '100' })
    if (cursor) query.set('cursor', cursor)
    const data = await (await request('/memories?' + query, 'GET', csrf, undefined, signal)).json()
    if (!data || typeof data.journal_zone !== 'string' || data.from_day !== from || data.to_day !== to
      || !Array.isArray(data.items) || data.items.length > 100
      || !(data.next_cursor === null || (typeof data.next_cursor === 'string' && data.next_cursor.length > 0))) {
      throw new Error('Invalid journal response')
    }
    journalDay(new Date(), data.journal_zone)
    if (zone !== null && data.journal_zone !== zone) throw new Error('Invalid journal response')
    zone = data.journal_zone as string
    items.push(...data.items.map(memoryRecord))
    cursor = data.next_cursor
    if (!cursor) return { zone, items, truncated: false }
  }
  return { zone: zone!, items, truncated: true }
}

export async function readMemory(csrf: string, memoryId: string, signal: AbortSignal) {
  const response = await request(`/memories/${memoryId}`, 'GET', csrf, undefined, signal)
  const record = memoryRecord(await response.json())
  if (record.id !== memoryId) throw new Error('Invalid entry response')
  return record
}

export async function readRevision(csrf: string, memoryId: string, revisionId: string) {
  const response = await request(`/memories/${memoryId}/revisions/${revisionId}`, 'GET', csrf)
  return revision(await response.json())
}

export type RevisionContent = Pick<Revision, 'text' | 'note'>

/** Writes a complete snapshot. Reconcile an ambiguous reply by its fixed revision ID. */
export async function reviseMemory(csrf: string, item: MemoryRecord, content: RevisionContent, revisionId: string): Promise<Revision> {
  const verify = (result: Revision) => {
    if (result.id !== revisionId || result.kind !== 'manual' || result.provenance !== 'owner_manual'
      || result.text !== content.text || result.note !== content.note
      || result.source_revision_id !== (item.current_revision?.id ?? null)
      || result.input_version !== item.version || result.result_version !== item.version + 1) {
      throw new Error('Unrecognized revision acknowledgement')
    }
    return result
  }
  try {
    const response = await request(`/memories/${item.id}/revisions`, 'POST', csrf,
      { id: revisionId, expected_version: item.version, ...content })
    if (response.status !== 201) throw new Error('Invalid revision response')
    return verify(revision(await response.json()))
  } catch (error) {
    const maybeCommitted = !(error instanceof ApiError) || error.status >= 500 || error.status === 408
      || (error.status === 409 && error.detail === 'revision_conflict')
    if (requiresLogin(error) || !maybeCommitted) throw error
    let saved: Revision
    try { saved = await readRevision(csrf, item.id, revisionId) }
    catch (readError) { throw requiresLogin(readError) ? readError : error }
    return verify(saved)
  }
}

export async function deleteMemory(csrf: string, memoryId: string) {
  const response = await request('/memories/' + memoryId, 'DELETE', csrf)
  if (response.status !== 204) throw new Error('Invalid deletion response')
}
