import { database, MEDIA_ACK, MEDIA_BLOBS, MEDIA_JOBS } from './queue.ts'
import { LocalMediaError, mediaLimits, type MediaMemory, type MediaInput, type MediaStatus } from './mediaProtocol.ts'

export type MediaJob = { owner: string, memory: MediaMemory, status: MediaStatus, authGeneration?: string, attempted?: number }

async function transact<T>(names: string[], mode: IDBTransactionMode, operation: (
  tx: IDBTransaction, result: (value: T) => void, abort: (error: unknown) => void,
) => void): Promise<T> {
  const db = await database()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined)
      let value: T
      let cause: unknown
      tx.oncomplete = () => resolve(value)
      tx.onabort = () => reject(cause ?? tx.error ?? new Error('Could not commit local media storage.'))
      const abort = (error: unknown) => { cause = error; tx.abort() }
      try { operation(tx, result => { value = result }, abort) }
      catch (error) { abort(error) }
    })
  } finally { db.close() }
}

const key = (owner: string, id: string) => [owner, id]

export const mediaStore = {
  async add(owner: string, memory: MediaMemory, inputs: readonly MediaInput[]) {
    return transact<MediaJob>([MEDIA_JOBS, MEDIA_BLOBS], 'readwrite', (tx, result, abort) => {
      const jobs = tx.objectStore(MEDIA_JOBS)
      const existing = jobs.getAll()
      existing.onsuccess = () => {
        const stored: MediaJob[] = existing.result
        const match = stored.find(job => job.owner === owner && job.memory.id === memory.id)
        if (match) {
          if (JSON.stringify(match.memory) !== JSON.stringify(memory)) abort(new LocalMediaError('This capture ID already has a different draft.'))
          else result(match)
          return
        }
        const storedBytes = stored.reduce((total, job) => total + job.memory.assets.reduce((sum, asset) => sum + asset.size_bytes, 0), 0)
        const size = memory.assets.reduce((sum, asset) => sum + asset.size_bytes, 0)
        if (stored.length >= mediaLimits.localJobs || storedBytes + size > mediaLimits.localBytes) {
          abort(new LocalMediaError('Local media queue is full. Retry sync or discard a saved item.'))
          return
        }
        const job: MediaJob = { owner, memory, status: {
          id: memory.id, capturedAt: memory.captured_at, state: 'pending',
          assets: memory.assets.map(asset => ({ id: asset.id, state: 'pending', total: asset.size_bytes, sent: 0 })),
        } }
        try {
          jobs.add(job)
          for (const input of inputs) tx.objectStore(MEDIA_BLOBS).add(input.blob, [owner, memory.id, input.id])
          result(job)
        } catch (error) { abort(error) }
      }
    })
  },

  list(owner: string) {
    return transact<{ jobs: MediaJob[], lastSynced?: MediaStatus }>([MEDIA_JOBS, MEDIA_ACK], 'readonly', (tx, result) => {
      const jobs = tx.objectStore(MEDIA_JOBS).index('owner').getAll(owner)
      const ack = tx.objectStore(MEDIA_ACK).get(owner)
      ack.onsuccess = () => result({ jobs: jobs.result, lastSynced: ack.result })
    })
  },

  blob(job: MediaJob, id: string) {
    return transact<Blob | undefined>([MEDIA_BLOBS], 'readonly', (tx, result) => {
      const item = tx.objectStore(MEDIA_BLOBS).get([job.owner, job.memory.id, id])
      item.onsuccess = () => result(item.result)
    })
  },

  update(job: MediaJob) {
    return transact<void>([MEDIA_JOBS], 'readwrite', (tx, _result, abort) => {
      const store = tx.objectStore(MEDIA_JOBS)
      const found = store.getKey(key(job.owner, job.memory.id))
      found.onsuccess = () => {
        if (found.result) store.put(job)
        else abort(new LocalMediaError('This capture is no longer queued.'))
      }
    })
  },

  async remove(owner: string, id: string, synced?: MediaStatus) {
    await transact<void>([MEDIA_JOBS, MEDIA_BLOBS, MEDIA_ACK], 'readwrite', tx => {
      const jobs = tx.objectStore(MEDIA_JOBS)
      const found = jobs.get(key(owner, id))
      found.onsuccess = () => {
        const job: MediaJob | undefined = found.result
        if (!job) return
        if (synced) tx.objectStore(MEDIA_ACK).put(synced, owner)
        for (const asset of job.memory.assets) tx.objectStore(MEDIA_BLOBS).delete([owner, id, asset.id])
        jobs.delete(key(owner, id))
      }
    })
  },
}
