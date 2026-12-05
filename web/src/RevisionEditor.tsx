import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, requiresLogin } from './api'
import { currentNote, originalOf, validText, type MemoryRecord } from './memories'
import { reviseMemory, type RevisionContent } from './records'

type Draft = { base: MemoryRecord, text: string, note: string, fromProposal?: boolean }
/** Owner-edited AI proposal text. Saving it is a manual revision with owner provenance, never an acceptance. */
export type DraftSeed = { key: string, text: string, note: string }
type Attempt = { id: string, version: number, content: RevisionContent }

export function RevisionEditor({ record, visible, csrf, canSave, active, expire, refresh, seed, onEditing, onSaved }: {
  record: MemoryRecord, visible: boolean, csrf: string, canSave: boolean,
  active: () => boolean, expire: () => void, refresh: () => void,
  seed?: DraftSeed, onEditing?: (editing: boolean) => void, onSaved?: (fromProposal: boolean) => void,
}) {
  const [draft, setDraft] = useState<Draft>()
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const attempt = useRef<Attempt | undefined>(undefined)
  const saving = useRef(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const editing = !!draft
  useLayoutEffect(() => {
    if (visible && editing) editor.current?.focus()
    else if (visible && restoreFocus.current) {
      restoreFocus.current = false
      trigger.current?.focus()
    }
  }, [editing, visible])
  useEffect(() => { onEditing?.(editing) }, [editing, onEditing])
  // Start a draft from a proposal only when no manual draft is open, so unsaved owner text is never replaced.
  useEffect(() => {
    if (!seed || draft) return
    attempt.current = undefined
    setError('')
    setFeedback('')
    setConflict(false)
    setDraft({ base: record, text: seed.text, note: seed.note, fromProposal: true })
  }, [seed?.key])

  function begin(restore = false) {
    attempt.current = undefined
    setError('')
    setFeedback('')
    setConflict(false)
    setDraft({ base: record, text: restore ? originalOf(record) : record.current_revision?.text ?? originalOf(record),
      note: (restore ? record.original_note : currentNote(record)) ?? '' })
  }

  function close() {
    restoreFocus.current = true
    setDraft(undefined)
    setError('')
    setConflict(false)
    attempt.current = undefined
  }

  const changed = !!draft && draft.base.version !== record.version
  const content = { text: draft?.text || null, note: draft?.note || null }
  const prior = attempt.current
  const retry = prior && prior.version === draft?.base.version && prior.content.text === content.text && prior.content.note === content.note
  const valid = (content.text || content.note) && (!content.text || validText(content.text, 40000))
    && (!content.note || validText(content.note, 40000))
  const blocked = !canSave || !valid || ((conflict || changed) && !retry)

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!draft || blocked || saving.current || !active()) return
    const current = retry ? prior : { id: crypto.randomUUID(), version: draft.base.version, content }
    attempt.current = current
    saving.current = true
    setBusy(true)
    setError('')
    try {
      await reviseMemory(csrf, draft.base, current.content, current.id)
      if (!active()) return
      close()
      setFeedback('Revision saved.')
      onSaved?.(!!draft.fromProposal)
      refresh()
    } catch (cause) {
      if (!active()) return
      if (requiresLogin(cause)) { expire(); return }
      if (cause instanceof ApiError && cause.status === 409 && cause.detail === 'revision_conflict') {
        setConflict(true)
        refresh()
      } else if (cause instanceof ApiError && cause.status === 404) {
        setError('This entry is no longer available. Your unsaved revision is still here.')
      } else {
        setError(cause instanceof ApiError && cause.status === 413
          ? 'This revision is too large. Shorten the text or note and try again.'
          : 'Could not confirm the save. Your draft is still here. Retry to check the same revision.')
      }
    } finally {
      saving.current = false
      if (active()) setBusy(false)
    }
  }

  if (!visible) return null
  const sourceText = originalOf(record)
  const canRestore = (sourceText || record.original_note) && record.current_revision
    && (sourceText !== (record.current_revision.text ?? sourceText) || record.original_note !== record.current_revision.note)
  return <section className="revision-editor" aria-label="Revision editor">
    {draft ? <form onSubmit={save}>
      {draft.fromProposal && <p className="ai-notice">You are editing the AI proposal. Saving creates your own manual revision. The original stays unchanged.</p>}
      <label htmlFor="revision-text">Revision text</label>
      <textarea id="revision-text" ref={editor} value={draft.text} readOnly={busy} onChange={event => setDraft({ ...draft, text: event.target.value })}/>
      <label htmlFor="revision-note">Revision note</label>
      <textarea id="revision-note" value={draft.note} readOnly={busy} onChange={event => setDraft({ ...draft, note: event.target.value })}/>
      {!valid && <p>Enter text or a note. Each field accepts up to 40,000 characters.</p>}
      {!canSave && <p role="status">Connect and load the entry to save. Your draft stays open.</p>}
      {(conflict || changed) && <div role="alert">
        <p>A revision changed elsewhere. Your draft is still here. Compare it with the saved entry before using the latest version as the base.</p>
        <button type="button" disabled={busy} onClick={refresh}>Reload latest</button>
        {changed && <button type="button" disabled={busy || !canSave} onClick={() => {
          attempt.current = undefined
          setDraft({ ...draft, base: record })
          setConflict(false)
          setError('')
          editor.current?.focus()
        }}>Use latest version as base</button>}
      </div>}
      {error && <p role="alert">{error}</p>}
      <div className="entry-actions">
        <button className="primary" disabled={busy || blocked}>{busy ? 'Saving revision…' : 'Save revision'}</button>
        <button type="button" disabled={busy} onClick={close}>Cancel edit</button>
      </div>
    </form> : <div className="entry-actions">
      <button ref={trigger} onClick={() => begin()}>Edit revision</button>
      {canRestore && <button onClick={() => begin(true)}>Restore original</button>}
    </div>}
    <span role="status">{feedback}</span>
  </section>
}
