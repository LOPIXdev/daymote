import { chronological, displayText, journalDay, type MemoryCreate, type MemoryRecord } from './memories.ts'
import type { Queued } from './queue.ts'

export type TimelineItem = { kind: 'synced', record: MemoryRecord } | { kind: 'local', row: Queued }

const memoryOf = (item: TimelineItem): MemoryCreate | MemoryRecord => item.kind === 'synced' ? item.record : item.row.memory
export const itemId = (item: TimelineItem) => memoryOf(item).id
export const itemTime = (item: TimelineItem) => memoryOf(item).captured_at
export const itemText = (item: TimelineItem) => displayText(memoryOf(item))
export const archiveStatus = (record: MemoryRecord) => record.assets.length ? 'In journal' : 'Synced'

/** Server records for the day, with unacknowledged local rows from the same journal day taking their place. */
export function dayItems(records: MemoryRecord[], pending: Queued[], day: string, zone: string): TimelineItem[] {
  const local = pending.filter(row => journalDay(row.memory.captured_at, zone) === day)
  const ids = new Set(local.map(row => row.memory.id))
  const items: TimelineItem[] = [
    ...records.filter(record => !ids.has(record.id)).map(record => ({ kind: 'synced' as const, record })),
    ...local.map(row => ({ kind: 'local' as const, row })),
  ]
  return chronological(items, itemTime, itemId)
}
