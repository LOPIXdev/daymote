import { ApiError, request, requiresLogin } from './api.ts'
import { UUID, originalOf, type MemoryRecord, type Revision } from './memories.ts'
import { readRevision, revision } from './records.ts'

/** Mirrors the server's source limit, counted in Unicode code points like the server. */
export const MAX_SOURCE_CHARS = 12000
/** Refine day sends at most this many explicitly selected entries, one request at a time. */
export const MAX_DAY_BATCH = 8
/** Longer than the largest provider timeout (120 s) plus the server lease margin (30 s). */
export const REFINE_TIMEOUT_MS = 155000

export type AiStatus = { enabled: boolean, reason: 'configured' | 'not_configured' | 'invalid_configuration', provider: string | null, model: string | null }
export type RefinementState = 'pending' | 'proposed' | 'unchanged' | 'failed' | 'rejected' | 'accepted' | 'interrupted'
export type Proposal = { id: string, text: string | null, note: string | null }
export type Refinement = {
  id: string, memory_id: string, state: RefinementState, source: 'original' | 'current', input_version: number,
  source_revision_id: string | null, failure: string | null, proposal: Proposal | null, acceptable: boolean,
  accepted_revision_id: string | null,
}
/** A client request identity. It is kept and replayed until the stored outcome is known. */
export type Attempt = { id: string, memoryId: string, version: number, headId: string | null, text: string }

const STATES = ['pending', 'proposed', 'unchanged', 'failed', 'rejected', 'accepted', 'interrupted']
const REASONS = ['configured', 'not_configured', 'invalid_configuration']
const TERMINAL = new Set<RefinementState>(['proposed', 'unchanged', 'failed', 'rejected', 'accepted', 'interrupted'])
const nullableId = (value: unknown) => value === null || (typeof value === 'string' && UUID.test(value))
const nullableText = (value: unknown) => value === null || typeof value === 'string'
const nullableName = (value: unknown) => value === null || (typeof value === 'string' && value.length > 0 && value.length <= 64)
export const isTerminal = (state: RefinementState) => TERMINAL.has(state)

/** The text Refine sends: what the Refined Journal shows, the accepted head text or else the original. */
export function refinementSource(record: MemoryRecord) {
  return record.current_revision?.text ?? originalOf(record)
}

export type Eligibility = 'eligible' | 'no_text' | 'too_long'
export function eligibility(record: MemoryRecord): Eligibility {
  const text = refinementSource(record)
  if (!text.trim()) return 'no_text'
  return [...text].length > MAX_SOURCE_CHARS ? 'too_long' : 'eligible'
}

export function newAttempt(record: MemoryRecord): Attempt {
  return { id: crypto.randomUUID(), memoryId: record.id, version: record.version,
    headId: record.current_revision?.id ?? null, text: refinementSource(record) }
}

/** Split a day into explicitly selectable entries and those that are never sent. */
export function planDay(records: MemoryRecord[]) {
  const eligible: MemoryRecord[] = []
  const noText: MemoryRecord[] = []
  const tooLong: MemoryRecord[] = []
  for (const record of records) {
    const result = eligibility(record)
    ;(result === 'eligible' ? eligible : result === 'no_text' ? noText : tooLong).push(record)
  }
  return { eligible, noText, tooLong }
}

export function aiStatus(value: unknown): AiStatus {
  const data = value as Partial<AiStatus> | null
  if (!data || typeof data.enabled !== 'boolean' || !REASONS.includes(data.reason as string)
    || !nullableName(data.provider) || !nullableName(data.model) || data.enabled !== (data.reason === 'configured')
    || (data.enabled && (!data.provider || !data.model))) {
    throw new Error('Invalid AI status response')
  }
  return { enabled: data.enabled, reason: data.reason!, provider: data.provider ?? null, model: data.model ?? null }
}

export function refinement(value: unknown, requestId: string, memoryId: string): Refinement {
  const r = value as Partial<Refinement> | null
  const proposal = r?.proposal as Partial<Proposal> | null | undefined
  const proposalValid = proposal === null || (!!proposal && typeof proposal.id === 'string' && UUID.test(proposal.id)
    && nullableText(proposal.text) && nullableText(proposal.note))
  if (!r || r.id !== requestId || r.memory_id !== memoryId || !STATES.includes(r.state as string)
    || !['original', 'current'].includes(r.source as string) || !Number.isSafeInteger(r.input_version)
    || !nullableId(r.source_revision_id) || !nullableText(r.failure) || !proposalValid
    || typeof r.acceptable !== 'boolean' || !nullableId(r.accepted_revision_id)
    || ((r.state === 'proposed' || r.state === 'rejected' || r.state === 'accepted') !== (proposal !== null))
    || (r.state === 'failed') !== (typeof r.failure === 'string')
    || (r.acceptable && r.state !== 'proposed')) {
    throw new Error('Invalid refinement response')
  }
  return r as Refinement
}

export async function readAiStatus(csrf: string, signal?: AbortSignal) {
  return aiStatus(await (await request('/ai/status', 'GET', csrf, undefined, signal)).json())
}

/** Starts or replays one request. A replay of a known ID never calls the provider again. */
export async function requestRefinement(csrf: string, attempt: Attempt, signal?: AbortSignal) {
  const response = await request(`/memories/${attempt.memoryId}/refinements`, 'POST', csrf,
    { id: attempt.id, expected_version: attempt.version, source: 'current' }, signal, REFINE_TIMEOUT_MS)
  if (![200, 201, 202].includes(response.status)) throw new Error('Invalid refinement response')
  const result = refinement(await response.json(), attempt.id, attempt.memoryId)
  if (result.input_version !== attempt.version || result.source !== 'current') throw new Error('Invalid refinement response')
  return result
}

export async function readRefinement(csrf: string, memoryId: string, requestId: string, signal?: AbortSignal) {
  const response = await request(`/memories/${memoryId}/refinements/${requestId}`, 'GET', csrf, undefined, signal)
  return refinement(await response.json(), requestId, memoryId)
}

/** Accept the exact stored proposal. Reconcile an ambiguous reply by the fixed revision ID. */
export async function acceptRefinement(csrf: string, result: Refinement, revisionId: string, expectedVersion: number): Promise<Revision> {
  const proposal = result.proposal
  if (!proposal) throw new Error('Nothing to accept')
  const verify = (saved: Revision) => {
    if (saved.id !== revisionId || saved.kind !== 'accepted' || saved.provenance !== 'owner_acceptance'
      || saved.text !== proposal.text || saved.note !== proposal.note || saved.input_version !== expectedVersion
      || saved.result_version !== expectedVersion + 1 || saved.source_revision_id !== result.source_revision_id) {
      throw new Error('Unrecognized acceptance acknowledgement')
    }
    return saved
  }
  try {
    const response = await request(`/memories/${result.memory_id}/refinements/${result.id}/accept`, 'POST', csrf,
      { revision_id: revisionId, expected_version: expectedVersion })
    if (![200, 201].includes(response.status)) throw new Error('Invalid acceptance response')
    return verify(revision(await response.json()))
  } catch (error) {
    const maybeCommitted = !(error instanceof ApiError) || error.status >= 500 || error.status === 408
    if (!maybeCommitted) throw error
    let saved: Revision
    try { saved = await readRevision(csrf, result.memory_id, revisionId) }
    catch (readError) { throw requiresLogin(readError) ? readError : error }
    return verify(saved)
  }
}

export async function rejectRefinement(csrf: string, result: Refinement) {
  const response = await request(`/memories/${result.memory_id}/refinements/${result.id}/reject`, 'POST', csrf)
  const rejected = refinement(await response.json(), result.id, result.memory_id)
  if (rejected.state !== 'rejected') throw new Error('Invalid rejection response')
  return rejected
}

export function outcomeMessage(result: Refinement) {
  if (result.state === 'unchanged') return 'No clearly safe edits were found. Your text is unchanged.'
  if (result.state === 'interrupted') return 'The request stopped before it finished, for example after a server restart. Nothing was changed.'
  if (result.state === 'rejected') return 'You kept the current text. The proposal was not applied.'
  if (result.state === 'accepted') return 'Proposal accepted. The Refined Journal shows it now. The original is unchanged.'
  if (result.state !== 'failed') return ''
  switch (result.failure) {
    case 'source_changed': return 'The entry changed while the proposal was prepared. Nothing was changed. Request a new proposal.'
    case 'provider_unavailable': return 'The AI provider could not be reached. Nothing was changed. You can try again.'
    case 'provider_throttled': return 'The AI provider is busy. Nothing was changed. Try again later.'
    case 'provider_timeout': return 'The AI provider did not answer in time. It may have received the text. Nothing was changed.'
    case 'provider_rejected': return 'The AI provider declined this request. Nothing was changed.'
    case 'risky_output': return 'The proposal changed too much, such as numbers, negations or wording, so it is not shown. Nothing was changed.'
    default: return 'The proposal could not be used. Nothing was changed.'
  }
}

export type RequestProblem = 'busy' | 'conflict' | 'disabled' | 'no_text' | 'too_long' | 'missing' | 'refused' | 'unknown'
/** Classify a request error. `unknown` means the outcome is ambiguous and the same ID must be replayed. */
export function requestProblem(error: unknown): RequestProblem {
  if (!(error instanceof ApiError) || (error.status >= 500 && error.detail !== 'ai_disabled') || error.status === 408) return 'unknown'
  if (error.detail === 'refinement_busy') return 'busy'
  if (error.detail === 'revision_conflict') return 'conflict'
  if (error.detail === 'ai_disabled') return 'disabled'
  if (error.detail === 'not_refinable') return 'no_text'
  if (error.detail === 'source_too_large') return 'too_long'
  if (error.status === 404) return 'missing'
  return 'refused'
}

export const problemMessages: Record<RequestProblem, string> = {
  busy: 'Another proposal is still being prepared. Try again when it finishes.',
  conflict: 'This entry changed elsewhere. Nothing was sent. Reload and try again.',
  disabled: 'AI suggestions are not configured on this server. Reading and manual editing work as usual.',
  no_text: 'This entry has no text to refine. Photos, video and audio are never sent.',
  too_long: 'This text is longer than 12,000 characters, so it cannot be refined.',
  missing: 'This entry is no longer in your journal.',
  refused: 'The server refused this request. Nothing was changed. You can try again.',
  unknown: 'Could not confirm the request. Check again uses the same request, so the provider is not called twice.',
}
