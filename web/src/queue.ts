import { legacyToMemory, type MemoryCreate } from './memories.ts'
import { ApiError, requiresLogin } from './api.ts'

export type Queued = { owner: string, memory: MemoryCreate, blocked?: string }
export type Quarantined = { key: IDBValidKey, row: { owner?: unknown, drop?: unknown } }

const PENDING = 'memories'
const QUARANTINE = 'quarantine'
export const MEDIA_JOBS = 'mediaJobs'
export const MEDIA_BLOBS = 'mediaBlobs'
export const MEDIA_ACK = 'mediaAcknowledgements'

/**
 * Version 2 stores canonical Memory API payloads. The upgrade converts version 1 capture rows inside the
 * versionchange transaction, keeping owner scope and any blocked reason. Rows that are not exactly the inherited
 * shape move verbatim to an isolated quarantine store and are never transmitted.
 */
function upgrade(open: IDBOpenDBRequest, oldVersion: number) {
  const db = open.result
  db.createObjectStore(MEDIA_JOBS, { keyPath: ['owner', 'memory.id'] }).createIndex('owner', 'owner')
  db.createObjectStore(MEDIA_BLOBS)
  db.createObjectStore(MEDIA_ACK)
  if (oldVersion >= 2) return
  const pending = db.createObjectStore(PENDING, { keyPath: ['owner', 'memory.id'] })
  pending.createIndex('owner', 'owner')
  const quarantine = db.createObjectStore(QUARANTINE, { autoIncrement: true })
  if (oldVersion < 1 || !db.objectStoreNames.contains('creates')) return
  const legacy = open.transaction!.objectStore('creates').getAll()
  legacy.onsuccess = () => {
    for (const row of legacy.result) {
      const memory = typeof row?.owner === 'string' ? legacyToMemory(row.drop) : null
      if (memory) pending.put({ owner: row.owner, memory, ...(typeof row.blocked === 'string' ? { blocked: row.blocked } : {}) })
      else quarantine.add(row)
    }
    db.deleteObjectStore('creates')
  }
}

export async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('daymote.pending', 3)
    let blocked = false
    open.onupgradeneeded = event => upgrade(open, event.oldVersion)
    open.onblocked = () => {
      blocked = true
      reject(new DOMException('Another tab is holding an older local queue open.', 'InvalidStateError'))
    }
    open.onsuccess = () => {
      open.result.onversionchange = () => open.result.close()
      if (blocked) open.result.close()
      else resolve(open.result)
    }
    open.onerror = () => reject(open.error)
  })
}

async function transaction<T>(name: string, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(name, mode)
      const request = work(tx.objectStore(name))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error ?? new Error('Local storage transaction failed'))
    })
  } finally { db.close() }
}

export const queue = {
  add: (owner: string, memory: MemoryCreate) => transaction(PENDING, 'readwrite', store => store.add({ owner, memory })),
  list: (owner: string): Promise<Queued[]> => transaction(PENDING, 'readonly', store => store.index('owner').getAll(owner)),
  remove: (row: Queued) => transaction(PENDING, 'readwrite', store => store.delete([row.owner, row.memory.id])),
  block: (row: Queued, reason: string) => transaction(PENDING, 'readwrite', store => {
    const found = store.get([row.owner, row.memory.id])
    found.onsuccess = () => { if (found.result) store.put({ ...found.result, blocked: reason }) }
    return found
  }),
  quarantined: async (owner: string): Promise<Quarantined[]> => {
    const db = await database()
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(QUARANTINE, 'readonly')
        const store = tx.objectStore(QUARANTINE)
        const keys = store.getAllKeys()
        const rows = store.getAll()
        tx.oncomplete = () => resolve(rows.result.flatMap((row, index) => row?.owner === owner ? [{ key: keys.result[index], row }] : []))
        tx.onabort = () => reject(tx.error ?? new Error('Local storage transaction failed'))
      })
    } finally { db.close() }
  },
  forget: (item: Quarantined) => transaction(QUARANTINE, 'readwrite', store => store.delete(item.key)),
}

export function terminalReason(error: unknown) {
  if (!(error instanceof ApiError) || requiresLogin(error)) return null
  if (error.status === 409) return error.detail === 'memory_deleted' ? 'This entry was deleted on the server.' : 'The server already has a different entry with this ID.'
  if ([400, 413, 415, 422].includes(error.status)) return 'The service rejected this entry.'
  return null
}
