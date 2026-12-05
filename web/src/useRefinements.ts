import { useCallback, useRef, useState } from 'react'
import { ApiError, requiresLogin } from './api'
import type { MemoryRecord } from './memories'
import {
  acceptRefinement, isTerminal, newAttempt, readAiStatus, readRefinement, rejectRefinement, requestProblem, requestRefinement,
  type AiStatus, type Attempt, type Refinement, type RequestProblem,
} from './refinements'

const POLL_MS = 2000
const POLL_LIMIT = 90

/** One entry's request. Results are keyed by entry and request ID, so a late reply only reaches its own entry. */
export type EntryJob = {
  attempt: Attempt
  phase: 'sending' | 'checking' | 'done' | 'problem'
  result?: Refinement
  problem?: RequestProblem
  decision?: 'accepting' | 'rejecting'
  decisionError?: string
  acceptId?: string
}
export type AiRead = { state: 'idle' | 'loading' | 'error' } | { state: 'ready', status: AiStatus }

export function useRefinements(csrf: string, active: () => boolean, expire: () => void, changed: () => void) {
  const [jobs, setJobs] = useState<ReadonlyMap<string, EntryJob>>(new Map())
  const [ai, setAi] = useState<AiRead>({ state: 'idle' })
  const current = useRef(new Map<string, EntryJob>())
  const running = useRef(new Map<string, Promise<EntryJob | undefined>>())

  const write = useCallback((memoryId: string, job: EntryJob | undefined) => {
    const next = new Map(current.current)
    if (job) next.set(memoryId, job)
    else next.delete(memoryId)
    current.current = next
    setJobs(next)
  }, [])
  /** Apply a change only while the session and this exact request are still current. */
  const update = useCallback((attempt: Attempt, patch: (job: EntryJob) => EntryJob) => {
    const job = current.current.get(attempt.memoryId)
    if (!active() || job?.attempt.id !== attempt.id) return undefined
    const next = patch(job)
    write(attempt.memoryId, next)
    return next
  }, [active, write])
  const lost = useCallback((cause: unknown) => {
    if (!requiresLogin(cause)) return false
    if (active()) expire()
    return true
  }, [active, expire])

  const loadStatus = useCallback(async () => {
    setAi(old => old.state === 'ready' ? old : { state: 'loading' })
    try {
      const status = await readAiStatus(csrf)
      if (active()) setAi({ state: 'ready', status })
    } catch (cause) {
      if (!lost(cause) && active()) setAi({ state: 'error' })
    }
  }, [active, csrf, lost])

  const send = useCallback(async (attempt: Attempt) => {
    let result: Refinement
    try {
      result = await requestRefinement(csrf, attempt)
      for (let poll = 0; result.state === 'pending' && poll < POLL_LIMIT; poll++) {
        if (!update(attempt, job => ({ ...job, phase: 'checking', result }))) return undefined
        await new Promise(resolve => setTimeout(resolve, POLL_MS))
        if (current.current.get(attempt.memoryId)?.attempt.id !== attempt.id || !active()) return undefined
        result = await readRefinement(csrf, attempt.memoryId, attempt.id)
      }
    } catch (cause) {
      if (lost(cause)) return undefined
      const problem = requestProblem(cause)
      if (problem === 'disabled') setAi({ state: 'ready', status: { enabled: false, reason: 'not_configured', provider: null, model: null } })
      if (problem === 'conflict') changed()
      return update(attempt, job => ({ ...job, phase: 'problem', problem }))
    }
    if (!isTerminal(result.state)) return update(attempt, job => ({ ...job, phase: 'problem', problem: 'unknown', result }))
    if (result.state === 'failed' && result.failure === 'source_changed') changed()
    return update(attempt, job => ({ ...job, phase: 'done', result, problem: undefined }))
  }, [active, changed, csrf, lost, update])

  /** Start a new request, or return the one already running for this entry. Repeated clicks never send twice. */
  const start = useCallback((record: MemoryRecord, replay = false) => {
    const existing = running.current.get(record.id)
    if (existing) return existing
    const previous = current.current.get(record.id)
    if (!active() || previous?.decision) return Promise.resolve(previous)
    const attempt = replay && previous?.phase === 'problem' && previous.problem === 'unknown' ? previous.attempt : newAttempt(record)
    write(record.id, { attempt, phase: 'sending' })
    const promise = send(attempt).finally(() => {
      if (running.current.get(record.id) === promise) running.current.delete(record.id)
    })
    running.current.set(record.id, promise)
    return promise
  }, [active, send, write])

  const accept = useCallback(async (record: MemoryRecord) => {
    const job = current.current.get(record.id)
    const result = job?.result
    if (!job || job.decision || result?.state !== 'proposed' || record.version !== result.input_version
      || (record.current_revision?.id ?? null) !== result.source_revision_id) return
    const acceptId = job.acceptId ?? crypto.randomUUID()
    const attempt = job.attempt
    update(attempt, old => ({ ...old, decision: 'accepting', decisionError: undefined, acceptId }))
    try {
      await acceptRefinement(csrf, result, acceptId, record.version)
      update(attempt, old => ({ ...old, decision: undefined, acceptId: undefined,
        result: { ...result, state: 'accepted', acceptable: false, accepted_revision_id: acceptId } }))
      changed()
    } catch (cause) {
      if (lost(cause)) return
      const conflict = cause instanceof ApiError && cause.status === 409
      update(attempt, old => ({ ...old, decision: undefined, acceptId: conflict ? undefined : acceptId,
        result: conflict ? { ...result, acceptable: false } : result,
        decisionError: conflict ? 'This entry changed after the proposal was prepared, so it was not applied. Nothing was changed.'
          : 'Could not confirm the acceptance. Retry checks the same acceptance, so it is never applied twice.' }))
      if (conflict) changed()
    }
  }, [changed, csrf, lost, update])

  const reject = useCallback(async (memoryId: string) => {
    const job = current.current.get(memoryId)
    const result = job?.result
    if (!job || job.decision || result?.state !== 'proposed') return
    update(job.attempt, old => ({ ...old, decision: 'rejecting', decisionError: undefined }))
    try {
      const rejected = await rejectRefinement(csrf, result)
      update(job.attempt, old => ({ ...old, decision: undefined, result: rejected }))
    } catch (cause) {
      if (lost(cause)) return
      update(job.attempt, old => ({ ...old, decision: undefined, decisionError: 'Could not confirm. Your journal is unchanged. Try again.' }))
    }
  }, [csrf, lost, update])

  /** Forget a finished outcome on this device. A running request or a pending decision is never forgotten. */
  const dismiss = useCallback((memoryId: string) => {
    const job = current.current.get(memoryId)
    if (job && !running.current.has(memoryId) && !job.decision) write(memoryId, undefined)
  }, [write])

  const peek = useCallback((memoryId: string) => current.current.get(memoryId), [])
  return { jobs, ai, loadStatus, start, accept, reject, dismiss, peek }
}

export type Refinements = ReturnType<typeof useRefinements>
