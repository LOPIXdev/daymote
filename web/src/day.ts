import { chronological, journalDay, matchesOriginal, originalOf, type MemoryCreate, type MemoryRecord } from './memories.ts'
import type { Queued } from './queue.ts'

export type TimelineItem = { kind: 'synced', record: MemoryRecord } | { kind: 'local', row: Queued }

export const memoryOf = (item: TimelineItem): MemoryCreate | MemoryRecord => item.kind === 'synced' ? item.record : item.row.memory
export const itemId = (item: TimelineItem) => memoryOf(item).id
export const itemTime = (item: TimelineItem) => memoryOf(item).captured_at
export const itemText = (item: TimelineItem) => originalOf(memoryOf(item))

/** Show one journal card per ID. A rejected local copy is still available in Settings. */
export function dayItems(records: MemoryRecord[], pending: Queued[], day: string, zone: string): TimelineItem[] {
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
  return chronological([...items.values()], itemTime, itemId)
}
