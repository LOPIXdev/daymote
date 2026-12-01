export const sources = { web: 'Web', android: 'Android', wear: 'Wear OS', ios_shortcut: 'iOS Shortcut', windows: 'Windows' } as const
export const methods = { text: 'Text', dictation: 'Dictation', media_import: 'Media import', audio_recording: 'Audio recording' } as const
export type Source = keyof typeof sources
export type Method = keyof typeof methods

/** Canonical POST /api/v1/memories payload for text and dictation. The draft identity never changes. */
export type MemoryCreate = {
  id: string
  capture_method: 'text' | 'dictation'
  source: Source
  captured_at: string
  original_text?: string
  original_transcript?: string
  transcript_segments?: string[]
  original_note?: string
  initial_review?: { text?: string, note?: string }
}

export type Revision = {
  id: string
  kind: 'manual' | 'accepted'
  provenance: string
  input_version: number
  source_revision_id: string | null
  result_version: number
  created_at: string
  text: string | null
  note: string | null
}

export const assetLabels = { image: 'Photo', audio: 'Audio', video: 'Video' } as const
export type AssetMetadata = {
  id: string
  kind: keyof typeof assetLabels
  display_filename: string
  mime_type: string
  size_bytes: number
  state: 'ready'
}

export type MemoryRecord = {
  id: string
  captured_at: string
  received_at: string
  capture_method: Method
  source: Source
  capture_offset_minutes: number | null
  capture_zone: string | null
  original_text: string | null
  original_transcript: string | null
  transcript_segments: string[]
  original_note: string | null
  original_audio_asset_id: string | null
  assets: AssetMetadata[]
  state: 'ready'
  version: number
  current_revision: Revision | null
}

export type Draft = Pick<MemoryCreate, 'id' | 'captured_at'>
export const DEFAULT_JOURNAL_ZONE = 'Europe/Istanbul'
export const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i

export function beginDraft(): Draft {
  return { id: crypto.randomUUID(), captured_at: new Date().toISOString() }
}

export function textMemory(draft: Draft, text: string, note = ''): MemoryCreate {
  return { ...draft, capture_method: 'text', source: 'web', original_text: text, ...(note ? { original_note: note } : {}) }
}

export function transcriptOf(memory: MemoryCreate): string | undefined {
  return memory.transcript_segments?.length ? memory.transcript_segments.join('\n') : memory.original_transcript
}

/** The exact original the server must preserve: typed text or the accepted transcript. */
export function originalOf(memory: MemoryCreate | MemoryRecord): string {
  if ('received_at' in memory) return memory.original_text ?? memory.original_transcript ?? ''
  return memory.original_text ?? transcriptOf(memory) ?? ''
}

export function currentNote(record: MemoryRecord): string | null {
  return record.current_revision ? record.current_revision.note : record.original_note
}

export function validText(text: string, limit = 10000) {
  return /[^\p{White_Space}\u001c-\u001f]/u.test(text) && !/[\ud800-\udfff]/u.test(text) && Array.from(text).length <= limit
}

// Keep the API's microsecond ordering when records share a millisecond.
export function instant(stamp: string) {
  const fraction = /\.(\d+)/.exec(stamp)?.[1] ?? ''
  return BigInt(Date.parse(stamp)) * 1000n + BigInt(fraction.padEnd(6, '0').slice(3, 6))
}

export function matchesOriginal(record: MemoryRecord, item: MemoryCreate) {
  const segments = item.transcript_segments ?? []
  return record.id === item.id && Number.isFinite(Date.parse(item.captured_at))
    && instant(record.captured_at) === instant(item.captured_at) && record.capture_method === item.capture_method
    && record.source === item.source && record.original_text === (item.original_text ?? null)
    && record.original_transcript === (transcriptOf(item) ?? null) && record.original_note === (item.original_note ?? null)
    && record.transcript_segments.length === segments.length && segments.every((value, i) => record.transcript_segments[i] === value)
}

export function chronological<T>(items: T[], at: (item: T) => string, id: (item: T) => string): T[] {
  return items.map(item => ({ item, at: instant(at(item)) })).sort((a, b) =>
    a.at === b.at ? (id(a.item) < id(b.item) ? -1 : id(a.item) > id(b.item) ? 1 : 0) : a.at < b.at ? -1 : 1).map(entry => entry.item)
}

const formatters = new Map<string, Intl.DateTimeFormat[]>()
function format(zone: string) {
  let found = formatters.get(zone)
  if (!found) {
    found = [
      new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }),
      new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }),
      new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
    ]
    formatters.set(zone, found)
  }
  return found
}

/** The journal date of an instant in the selected journal zone, as YYYY-MM-DD. */
export function journalDay(at: string | Date, zone = DEFAULT_JOURNAL_ZONE) {
  const parts = Object.fromEntries(format(zone)[0].formatToParts(typeof at === 'string' ? new Date(at) : at).map(part => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

export function shiftDay(day: string, days: number) {
  const date = new Date(day + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function dayLabel(day: string) {
  return format('UTC')[2].format(new Date(day + 'T00:00:00Z'))
}

export function localTime(stamp: string, zone = DEFAULT_JOURNAL_ZONE) {
  return format(zone)[1].format(new Date(stamp))
}

const LEGACY_KEYS = new Set(['id', 'raw_text', 'text', 'captured_at', 'source', 'input_type'])

/**
 * Converts one pre-SP2.4 pending capture row into the canonical create payload.
 * Returns null for anything that is not exactly the inherited capture shape, so the caller can quarantine it.
 */
export function legacyToMemory(drop: unknown): MemoryCreate | null {
  if (!drop || typeof drop !== 'object' || Array.isArray(drop)) return null
  const row = drop as Record<string, unknown>
  if (Object.keys(row).some(key => !LEGACY_KEYS.has(key))) return null
  const { id, raw_text: raw, text, captured_at: capturedAt, source, input_type: inputType } = row
  if (typeof id !== 'string' || !UUID.test(id) || typeof raw !== 'string' || typeof capturedAt !== 'string'
    || typeof source !== 'string' || !Object.hasOwn(sources, source) || (inputType !== 'text' && inputType !== 'voice')
    || (text !== undefined && typeof text !== 'string')) return null
  const voice = inputType === 'voice'
  const memory: MemoryCreate = { id, capture_method: voice ? 'dictation' : 'text', source: source as Source, captured_at: capturedAt }
  if (voice) memory.original_transcript = raw
  else memory.original_text = raw
  if (typeof text === 'string' && text !== raw) memory.initial_review = { text }
  return memory
}
