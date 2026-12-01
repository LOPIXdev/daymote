import { useCallback, useEffect, useRef, useState } from 'react'
import type { MemoryCreate, MemoryRecord } from './memories'
import { ApiError } from './api'
import { createMemory } from './records'
import { queue, terminalReason, type Quarantined, type Queued } from './queue'
import { readSession, type Session } from './session'

export function useQueue(session: Session, acknowledge: (record: MemoryRecord) => void, fail: (error: unknown) => void) {
  const [pending, setPending] = useState<Queued[]>([])
  const [quarantined, setQuarantined] = useState<Quarantined[]>([])
  const [ready, setReady] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const backoff = useRef(2000)
  const running = useRef(false)
  const discarding = useRef(false)
  const rerun = useRef(false)
  const alive = useRef(true)
  const revision = useRef(0)
  const active = useCallback(() => alive.current && readSession()?.generation === session.generation, [session])
  const load = useCallback(async () => {
    const version = ++revision.current
    const rows = await queue.list(session.owner)
    const isolated = await queue.quarantined(session.owner)
    if (active() && version === revision.current) { setPending(rows); setQuarantined(isolated); setReady(true) }
    return rows
  }, [active, session])

  const retry = useCallback(async function deliver(): Promise<void> {
    window.clearTimeout(timer.current)
    if (running.current || discarding.current) { rerun.current = true; return }
    running.current = true
    setSyncing(true)
    try {
      do {
        rerun.current = false
        const rows = await load()
        for (const row of rows) {
          if (!active() || !navigator.onLine) return
          if (row.blocked) continue
          let result: MemoryRecord
          try { result = await createMemory(session.csrf, row.memory) }
          catch (error) {
            if (!active()) return
            const reason = terminalReason(error)
            if (!reason) throw error
            await queue.block(row, reason)
            continue
          }
          if (!active()) return
          await queue.remove(row)
          if (active()) acknowledge(result)
        }
      } while (rerun.current && active())
      backoff.current = 2000
    } catch (error) {
      if (active()) {
        fail(error)
        if (navigator.onLine && !document.hidden && (!(error instanceof ApiError) || error.status >= 500 || error.status === 429)) {
          timer.current = window.setTimeout(deliver, backoff.current)
          backoff.current = Math.min(backoff.current * 2, 60000)
        }
      }
    }
    finally {
      running.current = false
      if (active()) {
        setSyncing(false)
        await load().catch(fail)
      }
    }
  }, [session, active, load, acknowledge, fail])

  useEffect(() => {
    alive.current = true
    void retry()
    const resume = () => { if (!document.hidden) void retry() }
    window.addEventListener('online', retry)
    window.addEventListener('pageshow', resume)
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      alive.current = false
      window.clearTimeout(timer.current)
      window.removeEventListener('online', retry)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('focus', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [retry])

  async function accept(memory: MemoryCreate) {
    if (!active()) throw new Error('Session ended')
    // Only this committed transaction permits the composer to clear its draft.
    try { await queue.add(session.owner, memory) }
    catch { throw new Error('Could not save on this device. Your draft is still here. Check browser storage and try again.') }
    if (active()) {
      revision.current++
      setPending(rows => [...rows.filter(row => row.memory.id !== memory.id), { owner: session.owner, memory }])
      void retry()
    }
  }
  return { pending, quarantined, ready, syncing, retry, accept, discard: async (row: Queued) => {
    if (!active() || row.owner !== session.owner) return
    if (running.current || discarding.current) throw new Error('Wait for the current delivery check, then try discarding again.')
    discarding.current = true
    setSyncing(true)
    try { await queue.remove(row); await load() }
    finally {
      discarding.current = false
      if (active()) {
        setSyncing(false)
        if (rerun.current) void retry()
      }
    }
  }, forget: async (item: Quarantined) => {
    if (active()) { await queue.forget(item); await load() }
  } }
}
