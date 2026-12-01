import { chronological, currentNote, instant, journalDay, matchesOriginal, originalOf, type MemoryRecord } from './memories.ts'
import type { JournalView } from './navigation.ts'
import type { MediaJobStatus } from './mediaProtocol.ts'
import type { Queued } from './queue.ts'

export type TimelineItem = { kind: 'synced', record: MemoryRecord } | { kind: 'local', row: Queued } | { kind: 'media', job: MediaJobStatus }

export const memoryOf = (item: TimelineItem) => item.kind === 'synced' ? item.record : item.kind === 'media' ? item.job.memory : item.row.memory
export const itemId = (item: TimelineItem) => memoryOf(item).id
export const itemTime = (item: TimelineItem) => memoryOf(item).captured_at
export function journalContent(item: TimelineItem, view: JournalView) {
  const revision = item.kind === 'synced' && view === 'refined' ? item.record.current_revision : null
  const original = item.kind === 'media' ? '' : originalOf(item.kind === 'synced' ? item.record : item.row.memory)
  const note = item.kind === 'synced' && view === 'refined' ? currentNote(item.record) : memoryOf(item).original_note
  return { text: revision?.text ?? original, note: note ?? null, revision }
}

export function matchesQueuedMedia(record: MemoryRecord, job: MediaJobStatus) {
  const { memory } = job
  return record.id === memory.id && instant(record.captured_at) === instant(memory.captured_at)
    && record.source === memory.source && record.capture_method === memory.capture_method
    && record.original_audio_asset_id === (memory.original_audio_asset_id ?? null) && record.original_note === (memory.original_note ?? null)
    && record.assets.length === memory.assets.length && memory.assets.every(asset => record.assets.some(found =>
      found.id === asset.id && found.kind === asset.kind && found.size_bytes === asset.size_bytes
      && found.mime_type === asset.mime_type && found.display_filename === asset.display_filename))
}

/** Show one journal card per ID. A rejected local copy is still available in Settings. */
export function dayItems(records: MemoryRecord[], pending: Queued[], day: string, zone: string, media: MediaJobStatus[] = []): TimelineItem[] {
  const items = new Map<string, TimelineItem>()
  for (const record of records) {
    if (journalDay(record.captured_at, zone) === day) items.set(record.id, { kind: 'synced', record })
  }
  for (const row of pending) {
    if (!Number.isFinite(Date.parse(row.memory.captured_at)) || journalDay(row.memory.captured_at, zone) !== day) continue
    const existing = items.get(row.memory.id)
    if (!existing || (existing.kind === 'synced' && !row.blocked && matchesOriginal(existing.record, row.memory))) {
      items.set(row.memory.id, { kind: 'local', row })
    }
  }
  for (const job of media) {
    if (journalDay(job.capturedAt, zone) !== day) continue
    const existing = items.get(job.id)
    if (!existing || (existing.kind === 'synced' && matchesQueuedMedia(existing.record, job))) items.set(job.id, { kind: 'media', job })
  }
  return chronological([...items.values()], itemTime, itemId)
}
