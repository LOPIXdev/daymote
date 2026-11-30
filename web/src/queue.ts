import type { Capture } from './captures.ts'
import { ApiError, requiresLogin } from './api.ts'

export type Queued = { owner: string, drop: Capture, blocked?: string }

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('daymote.pending', 1)
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore('creates', { keyPath: ['owner', 'drop.id'] })
      store.createIndex('owner', 'owner')
    }
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
}

async function transaction<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('creates', mode)
      const request = work(tx.objectStore('creates'))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error ?? new Error('Local storage transaction failed'))
    })
  } finally { db.close() }
}

export const queue = {
  add: (owner: string, drop: Capture) => transaction('readwrite', store => store.add({ owner, drop })),
  list: (owner: string): Promise<Queued[]> => transaction('readonly', store => store.index('owner').getAll(owner)),
  remove: (row: Queued) => transaction('readwrite', store => store.delete([row.owner, row.drop.id])),
  block: (row: Queued, reason: string) => transaction('readwrite', store => {
    const found = store.get([row.owner, row.drop.id])
    found.onsuccess = () => { if (found.result) store.put({ ...found.result, blocked: reason }) }
    return found
  }),
}

export function terminalReason(error: unknown) {
  if (!(error instanceof ApiError) || requiresLogin(error)) return null
  if (error.status === 409) return error.detail === 'capture_deleted' ? 'This ID was deleted on the server.' : 'Another drop already uses this ID.'
  if ([400, 413, 415, 422].includes(error.status)) return 'The service rejected this capture.'
  return null
}
