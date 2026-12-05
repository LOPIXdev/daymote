import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { currentNote, localTime, type MemoryRecord } from './memories'
import { entryLink } from './navigation'
import {
  MAX_DAY_BATCH, eligibility, outcomeMessage, planDay, problemMessages, refinementSource, type Proposal,
} from './refinements'
import type { EntryJob, Refinements } from './useRefinements'

const NOTICE_KEY = 'daymote.aiNotice.v1'
const running = (job?: EntryJob) => job?.phase === 'sending' || job?.phase === 'checking'
const anyRunning = (refinements: Refinements) => [...refinements.jobs.values()].some(running)
/** A proposal is only acceptable against the exact version and head it was prepared from. */
const outdated = (job: EntryJob | undefined, record: MemoryRecord) => job?.result?.state === 'proposed'
  && (!job.result.acceptable || record.version !== job.result.input_version
    || (record.current_revision?.id ?? null) !== job.result.source_revision_id)
const OUTDATED = 'The entry changed after this proposal was prepared, so it can no longer be accepted.'

function noticeSeen() {
  try { return localStorage.getItem(NOTICE_KEY) === 'seen' } catch { return false }
}
function rememberNotice() {
  try { localStorage.setItem(NOTICE_KEY, 'seen') } catch { /* The full notice keeps showing. */ }
}

/** First-use explanation, then a one-line reminder. Shown before any explicit send. */
function Disclosure({ refinements, full }: { refinements: Refinements, full: boolean }) {
  const { ai } = refinements
  if (ai.state !== 'ready') return ai.state === 'error'
    ? <p role="alert">Could not check AI availability. Reading and manual editing work as usual.</p>
    : <p role="status">Checking whether AI suggestions are available…</p>
  if (!ai.status.enabled) return <p role="status">{ai.status.reason === 'invalid_configuration'
    ? 'AI suggestions are off because the server configuration is incomplete. Reading and manual editing work as usual.'
    : problemMessages.disabled}</p>
  const provider = `${ai.status.provider} · ${ai.status.model}`
  return full ? <p className="ai-notice">AI suggestions are optional. When you select Send, Daymote sends only the selected text to the
    AI provider configured on your server ({provider}). Notes, photos, videos and audio recordings are not sent or analyzed.
    You review each proposal. Nothing changes unless you accept it, and the original always stays unchanged.</p>
    : <p className="ai-notice">Only the selected text goes to {provider} when you select Send. Nothing changes unless you accept.</p>
}

function JobStatus({ job, record }: { job?: EntryJob, record: MemoryRecord }) {
  if (!job) return null
  if (outdated(job, record)) return <>{OUTDATED}</>
  if (running(job)) return <>Preparing a proposal… Closing does not cancel the request. The result will appear on this entry.</>
  if (job.phase === 'problem') return <>{problemMessages[job.problem ?? 'unknown']}</>
  if (job.result?.state === 'proposed') return <>A proposal is ready to review.</>
  return job.result ? <>{outcomeMessage(job.result)}</> : null
}

function Comparison({ job, record }: { job: EntryJob, record: MemoryRecord }) {
  const proposal = job.result!.proposal as Proposal
  const sourceLabel = job.attempt.headId && record.current_revision?.id === job.attempt.headId && record.current_revision.text !== null
    ? 'Current refined text' : 'Current text'
  return <>
    <div className="compare">
      <section aria-label={sourceLabel}><h3>{sourceLabel}</h3><p className="original">{job.attempt.text}</p></section>
      <section aria-label="Proposal"><h3>Proposal</h3><p className="original">{proposal.text}</p></section>
    </div>
    <p>{proposal.note === currentNote(record) ? 'The note stays the same.' : 'The note shown with this entry is kept with the proposal.'}</p>
  </>
}

/** Modal review for one entry. It never starts a request on its own. */
export function ReviewDialog({ record, refinements, online, onClose, onEdit, editBlocked = false }: {
  record: MemoryRecord, refinements: Refinements, online: boolean, onClose: () => void,
  onEdit?: (proposal: Proposal) => void, editBlocked?: boolean,
}) {
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const focusTarget = useRef<HTMLDivElement>(null)
  const [fullNotice] = useState(() => !noticeSeen())
  const job = refinements.jobs.get(record.id)
  const result = job?.result
  const deciding = !!job?.decision
  const eligible = eligibility(record)
  const enabled = refinements.ai.state === 'ready' && refinements.ai.status.enabled
  const otherRunning = anyRunning(refinements) && !running(job)
  const acceptable = result?.state === 'proposed' && !outdated(job, record)

  useLayoutEffect(() => {
    const previous = document.activeElement
    const element = dialog.current!
    element.showModal()
    focusTarget.current?.focus()
    return () => {
      element.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  // Move focus with each state so a removed button never leaves focus outside the dialog content.
  const stage = `${job?.attempt.id}:${job?.phase}:${result?.state}:${job?.decision}`
  useEffect(() => { focusTarget.current?.focus({ preventScroll: true }) }, [stage])

  function send(replay = false) {
    if (!online || !enabled || eligible !== 'eligible' || otherRunning) return
    rememberNotice()
    void refinements.start(record, replay)
  }
  function close() {
    if (deciding) return
    if (job && !running(job) && result?.state !== 'proposed' && !(job.phase === 'problem' && job.problem === 'unknown')) refinements.dismiss(record.id)
    onClose()
  }

  const blocked = !online ? 'Connect to send.' : eligible === 'no_text' ? problemMessages.no_text
    : eligible === 'too_long' ? problemMessages.too_long : otherRunning ? problemMessages.busy : ''
  const sendButton = (label: string, replay = false) => <button className="primary" disabled={!!blocked || !enabled}
    onClick={() => send(replay)}>{label}</button>
  return <dialog className="confirm-dialog review-dialog panel" ref={dialog} aria-labelledby={titleId}
    aria-busy={running(job) || deciding} onCancel={event => { event.preventDefault(); close() }}>
    <h2 id={titleId}>AI suggestion</h2>
    <div ref={focusTarget} tabIndex={-1} className="review-body">
      {!job && <>
        <Disclosure refinements={refinements} full={fullNotice}/>
        <h3>Selected text</h3>
        <p className="original source-preview">{refinementSource(record) || 'This entry has no text.'}</p>
      </>}
      {job && <p role="status" className="review-status"><JobStatus job={job} record={record}/></p>}
      {running(job) && <progress aria-label="Preparing a proposal"/>}
      {result?.state === 'proposed' && <Comparison job={job!} record={record}/>}
      {result?.state === 'proposed' && !acceptable && <p role="alert">{OUTDATED} Nothing was changed.</p>}
      {job?.decisionError && <p role="alert">{job.decisionError}</p>}
      {blocked && (!job || job.phase !== 'sending') && !acceptable && <p>{blocked}</p>}
    </div>
    <div className="entry-actions">
      {!job && sendButton('Send text for a proposal')}
      {job?.phase === 'problem' && job.problem === 'unknown' && sendButton('Check again', true)}
      {job?.phase === 'problem' && job.problem !== 'unknown' && job.problem !== 'disabled' && job.problem !== 'missing'
        && sendButton('Try again')}
      {job?.phase === 'done' && (result?.state === 'failed' || result?.state === 'interrupted') && sendButton('Try again')}
      {result?.state === 'proposed' && (acceptable ? <>
        <button className="primary" disabled={deciding || !online} onClick={() => void refinements.accept(record)}>
          {job?.decision === 'accepting' ? 'Accepting…' : job?.acceptId ? 'Retry accept' : 'Accept proposal'}</button>
        <button className="outlined" disabled={deciding || !online} onClick={() => void refinements.reject(record.id)}>
          {job?.decision === 'rejecting' ? 'Keeping current text…' : 'Keep current text'}</button>
        {onEdit ? <button className="outlined" disabled={deciding || editBlocked} onClick={() => onEdit(result.proposal!)}>Edit proposal</button>
          : <a className="control outlined" href={entryLink(record.id, 'refined')}>Open entry to edit</a>}
      </> : sendButton('Request a new proposal'))}
      <button className="outlined" disabled={deciding} onClick={close}>Close</button>
    </div>
    {onEdit && editBlocked && result?.state === 'proposed' && <p>Finish or cancel your open manual edit before editing the proposal.</p>}
  </dialog>
}

/** Refined Journal entry action. Secondary to reading and manual editing. */
export function RefineEntry({ record, refinements, online, editing, onEdit }: {
  record: MemoryRecord, refinements: Refinements, online: boolean, editing: boolean, onEdit: (proposal: Proposal) => void,
}) {
  const [open, setOpen] = useState(false)
  const job = refinements.jobs.get(record.id)
  const label = running(job) ? 'View AI request' : job?.result?.state === 'proposed' ? 'Review AI proposal' : 'Suggest edits with AI'
  return <div className="refine-entry">
    <button className="outlined" onClick={() => { setOpen(true); void refinements.loadStatus() }}>{label}</button>
    <span role="status">{!open && <JobStatus job={job} record={record}/>}</span>
    {open && <ReviewDialog record={record} refinements={refinements} online={online} editBlocked={editing}
      onClose={() => setOpen(false)} onEdit={proposal => { setOpen(false); onEdit(proposal) }}/>}
  </div>
}

type Row = 'queued' | 'not_sent' | 'skipped'

/** Optional convenience over the entry operation: explicitly selected entries, sent one at a time. */
export function RefineDay({ records, zone, refinements, online, active }: {
  records: MemoryRecord[], zone: string, refinements: Refinements, online: boolean, active: () => boolean,
}) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [rows, setRows] = useState<Record<string, Row>>({})
  const [batchRunning, setBatchRunning] = useState(false)
  const [review, setReview] = useState<string>()
  const stop = useRef(false)
  const latest = useRef(records)
  latest.current = records
  const heading = useRef<HTMLHeadingElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const { eligible, noText, tooLong } = planDay(records)
  const enabled = refinements.ai.state === 'ready' && refinements.ai.status.enabled
  const listId = useId()
  useEffect(() => () => { stop.current = true }, [])
  useLayoutEffect(() => { if (open) heading.current?.focus() }, [open])

  async function run(ids: string[]) {
    if (batchRunning || !ids.length) return
    rememberNotice()
    stop.current = false
    setBatchRunning(true)
    // Clear finished outcomes so each row shows this batch. An ambiguous request keeps its ID for a replay.
    for (const id of ids) {
      const job = refinements.peek(id)
      if (job && job.result?.state !== 'proposed' && !(job.phase === 'problem' && job.problem === 'unknown')) refinements.dismiss(id)
    }
    setRows(old => ({ ...old, ...Object.fromEntries(ids.map(id => [id, 'queued' as Row])) }))
    for (const [index, id] of ids.entries()) {
      if (stop.current || !active()) {
        setRows(old => ({ ...old, ...Object.fromEntries(ids.slice(index).map(rest => [rest, 'not_sent' as Row])) }))
        break
      }
      const record = latest.current.find(item => item.id === id)
      if (!record || eligibility(record) !== 'eligible') { setRows(old => ({ ...old, [id]: 'skipped' })); continue }
      if (refinements.peek(id)?.result?.state === 'proposed') continue // Already waiting for a decision. Never re-billed.
      const job = await refinements.start(record, true)
      // The entry's own outcome replaces the batch placeholder from here on.
      setRows(old => { const next = { ...old }; delete next[id]; return next })
      if (job?.phase === 'problem' && (job.problem === 'busy' || job.problem === 'disabled')) stop.current = true
    }
    setBatchRunning(false)
  }
  function close() {
    setOpen(false)
    // A finished selection is never reused implicitly. A running batch keeps its rows until it ends.
    if (!batchRunning) { setSelected([]); setRows({}) }
    requestAnimationFrame(() => trigger.current?.focus())
  }

  const failed = selected.filter(id => {
    const job = refinements.jobs.get(id)
    return (job?.phase === 'problem' && job.problem !== 'disabled') || job?.result?.state === 'failed'
      || job?.result?.state === 'interrupted' || rows[id] === 'not_sent'
  })
  const choosable = eligible.slice(0, MAX_DAY_BATCH)
  const reviewRecord = review ? records.find(item => item.id === review) : undefined
  const rowStatus = (record: MemoryRecord) => {
    const id = record.id
    const job = refinements.jobs.get(id)
    if (running(job)) return 'Preparing a proposal…'
    if (outdated(job, record)) return OUTDATED
    if (job?.phase === 'problem') return problemMessages[job.problem ?? 'unknown']
    if (job?.result?.state === 'proposed') return 'Proposal ready to review'
    if (job?.result) return outcomeMessage(job.result)
    return rows[id] === 'queued' ? 'Waiting to send' : rows[id] === 'not_sent' ? 'Not sent' : rows[id] === 'skipped' ? 'Skipped: no text to refine' : ''
  }
  return <div className="refine-day">
    <button ref={trigger} className="outlined" aria-expanded={open} aria-controls={listId}
      onClick={() => { if (open) close(); else { setOpen(true); void refinements.loadStatus() } }}>Suggest edits for this day</button>
    {open && <section id={listId} className="panel refine-panel" aria-labelledby={listId + '-title'}
      onKeyDown={event => { if (event.key === 'Escape' && !review) { event.stopPropagation(); close() } }}>
      <h3 id={listId + '-title'} ref={heading} tabIndex={-1}>AI suggestions for this day</h3>
      <Disclosure refinements={refinements} full={!noticeSeen()}/>
      <p role="status">{eligible.length} {eligible.length === 1 ? 'entry has' : 'entries have'} text.
        {noText.length > 0 && ` ${noText.length} media-only or empty ${noText.length === 1 ? 'entry is' : 'entries are'} skipped and never sent.`}
        {tooLong.length > 0 && ` ${tooLong.length} too long to refine.`}
        {eligible.length > MAX_DAY_BATCH && ` Only the first ${MAX_DAY_BATCH} can be selected at once.`}</p>
      {eligible.length === 0 ? <p>There is no text to refine on this day. Every entry stays readable as it is.</p> : <>
        <p>Each selected entry is sent on its own, one at a time, and gets its own proposal to accept or keep.</p>
        <fieldset disabled={batchRunning}><legend>Entries to send (up to {MAX_DAY_BATCH})</legend>
          <ul className="refine-list">{choosable.map(record => {
            const text = refinementSource(record)
            return <li key={record.id} data-id={record.id}>
              <label><input type="checkbox" checked={selected.includes(record.id)} onChange={event => {
                const checked = event.currentTarget.checked
                setSelected(old => checked ? [...old, record.id].slice(0, MAX_DAY_BATCH) : old.filter(id => id !== record.id))
              }}/><span><time dateTime={record.captured_at}>{localTime(record.captured_at, zone)}</time> {text.length > 90 ? text.slice(0, 90) + '…' : text}</span></label>
              <span className="row-status" role="status">{rowStatus(record)}</span>
              {refinements.jobs.get(record.id)?.result?.state === 'proposed' && <button type="button" className="outlined"
                onClick={() => setReview(record.id)}>Review</button>}
            </li>
          })}</ul>
        </fieldset>
        <div className="entry-actions">
          <button className="primary" disabled={!online || !enabled || batchRunning || !selected.length || anyRunning(refinements)}
            onClick={() => void run(choosable.filter(record => selected.includes(record.id)).map(record => record.id))}>
            Send {selected.length} selected</button>
          {batchRunning && <button className="outlined" onClick={() => { stop.current = true }}>Stop after current entry</button>}
          {!batchRunning && failed.length > 0 && <button className="outlined" disabled={!online || !enabled}
            onClick={() => void run(failed)}>Retry {failed.length} not completed</button>}
          <button className="outlined" onClick={close}>Close</button>
        </div>
        {batchRunning && <p>Stopping never cancels a request already sent. Its result still appears on that entry.</p>}
      </>}
    </section>}
    {reviewRecord && <ReviewDialog record={reviewRecord} refinements={refinements} online={online} onClose={() => setReview(undefined)}/>}
  </div>
}
