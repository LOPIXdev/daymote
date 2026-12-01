import { ApiError, request, requiresLogin } from './api.ts'
import {
  UUID, currentNote, instant, methods, sources, transcriptOf, type MemoryCreate, type MemoryRecord, type Revision,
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
    || !Array.isArray(r.assets) || r.state !== 'ready' || !version(r.version)
    || !(r.original_audio_asset_id === null || id(r.original_audio_asset_id))) {
    throw new Error('Invalid memory response')
  }
  if (r.current_revision !== null) revision(r.current_revision)
  return r as MemoryRecord
}

function sameList(left: string[], right: string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/** Accepts only an acknowledgement for this exact identity and original content. */
export async function createMemory(csrf: string, item: MemoryCreate): Promise<MemoryRecord> {
  const response = await request('/memories', 'POST', csrf, item)
  const result = memoryRecord(await response.json())
  if (![200, 201].includes(response.status) || result.id !== item.id || instant(result.captured_at) !== instant(item.captured_at)
    || result.capture_method !== item.capture_method || result.source !== item.source
    || result.original_text !== (item.original_text ?? null) || result.original_transcript !== (transcriptOf(item) ?? null)
    || !sameList(result.transcript_segments, item.transcript_segments ?? []) || result.original_note !== (item.original_note ?? null)
    || result.version < (item.initial_review ? 1 : 0)) {
    throw new Error('Unrecognized memory acknowledgement')
  }
  return result
}

/** Reads every page of one journal day. The server bounds each page; the client bounds the page count. */
export async function listDay(csrf: string, day: string): Promise<{ zone: string, items: MemoryRecord[] }> {
  const items: MemoryRecord[] = []
  let cursor: string | null = null
  let zone: string | null = null
  for (let page = 0; page < MAX_DAY_PAGES; page++) {
    const query = new URLSearchParams({ day, limit: '100' })
    if (cursor) query.set('cursor', cursor)
    const data = await (await request('/memories?' + query, 'GET', csrf)).json()
    if (!data || typeof data.journal_zone !== 'string' || (zone !== null && data.journal_zone !== zone)
      || data.from_day !== day || data.to_day !== day || !Array.isArray(data.items)
      || !(data.next_cursor === null || typeof data.next_cursor === 'string')) {
      throw new Error('Invalid timeline response')
    }
    zone = data.journal_zone as string
    items.push(...data.items.map(memoryRecord))
    cursor = data.next_cursor
    if (!cursor) return { zone, items }
  }
  throw new Error('This day has more entries than the timeline can show.')
}

export async function readRevision(csrf: string, memoryId: string, revisionId: string) {
  const response = await request(`/memories/${memoryId}/revisions/${revisionId}`, 'GET', csrf)
  return revision(await response.json())
}

/**
 * Writes a complete manual display snapshot at the current version and carries the current note forward.
 * After a lost or unverifiable reply, the revision is read back by its own ID before reporting failure.
 */
export async function reviseMemory(csrf: string, item: MemoryRecord, text: string, revisionId: string): Promise<MemoryRecord> {
  const note = currentNote(item)
  let result: Revision
  try {
    const response = await request(`/memories/${item.id}/revisions`, 'POST', csrf,
      { id: revisionId, expected_version: item.version, text, ...(note === null ? {} : { note }) })
    result = revision(await response.json())
    if (response.status !== 201) throw new Error('Invalid revision response')
  } catch (error) {
    const maybeCommitted = !(error instanceof ApiError) || (error.status === 409 && error.detail === 'revision_conflict')
    if (requiresLogin(error) || !maybeCommitted) throw error
    try { result = await readRevision(csrf, item.id, revisionId) } catch { throw error }
  }
  if (result.id !== revisionId || result.text !== text || result.note !== note
    || result.input_version !== item.version || result.result_version !== item.version + 1) {
    throw new Error('Unrecognized revision acknowledgement')
  }
  return { ...item, version: result.result_version, current_revision: result }
}

export async function deleteMemory(csrf: string, memoryId: string) {
  const response = await request('/memories/' + memoryId, 'DELETE', csrf)
  if (response.status !== 204) throw new Error('Invalid deletion response')
}
