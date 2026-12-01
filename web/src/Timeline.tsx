import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { displayText, localTime, methods, originalOf, sources, validText, type MemoryCreate, type MemoryRecord } from './memories'
import { archiveStatus, itemId, type TimelineItem } from './day'
import { Icon } from './Icon'
import type { Quarantined, Queued } from './queue'

type Actions = {
  zone: string
  connected: boolean
  edits: Map<string, string>
  discard: (row: Queued) => Promise<void>
  edit: (item: MemoryRecord, text: string) => Promise<void>
  remove: (item: MemoryRecord) => Promise<void>
  onError: (cause: unknown) => void
}

export function CopyText({ text, label = 'Copy' }: { text: string, label?: string }) {
  const [feedback, setFeedback] = useState('')
  async function copy() {
    try { await navigator.clipboard.writeText(text); setFeedback('Copied.') }
    catch { setFeedback('Select the text to copy it manually.') }
  }
  return <span className="copy-action"><button onClick={copy}>{label !== 'Copy' && <Icon name="copy"/>}{label}</button><span role="status">{feedback}</span></span>
}

function Provenance({ memory }: { memory: MemoryCreate | MemoryRecord }) {
  return <span>{sources[memory.source]} · {methods[memory.capture_method]}</span>
}

function Original({ memory }: { memory: MemoryCreate | MemoryRecord }) {
  return <details><summary>Original {memory.capture_method === 'dictation' ? 'transcript' : 'text'}</summary>
    <p className="original">{originalOf(memory)}</p></details>
}

function Entry({ item, zone, edit, remove, onError, connected, edits }: Omit<Actions, 'discard'> & { item: MemoryRecord }) {
  const text = displayText(item)
  const [mode, setMode] = useState<'read' | 'edit' | 'delete'>(edits.has(item.id) ? 'edit' : 'read')
  const [draft, setDraft] = useState(edits.get(item.id) ?? text)
  const [busy, setBusy] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  function startEdit() {
    edits.set(item.id, text)
    // Mount and focus during the tap so iOS Safari can open the software keyboard.
    flushSync(() => {
      setDraft(text)
      setMode('edit')
    })
    editor.current?.focus()
  }
  async function apply() {
    if (busy || !connected) return
    setBusy(true)
    try {
      if (mode === 'edit') await edit(item, draft)
      else await remove(item)
      edits.delete(item.id)
      setMode('read')
    } catch (cause) { onError(cause) }
    finally { setBusy(false) }
  }
  return <article className="entry" data-id={item.id}>
    <div className="metadata"><time dateTime={item.captured_at}>{localTime(item.captured_at, zone)}</time><Provenance memory={item}/>
      <span className="status"><Icon name={item.assets.length ? 'inbox' : 'check'}/>{archiveStatus(item)}</span></div>
    {mode === 'edit' ? <label>Edit text<textarea ref={editor} value={draft} onChange={e => { setDraft(e.target.value); edits.set(item.id, e.target.value) }} readOnly={!connected || busy}/></label> : <p className="drop-text">{text}</p>}
    <Original memory={item}/>
    {mode === 'read' ? <div className="entry-actions">
      <button disabled={!connected} onClick={startEdit}>Edit</button>
      <CopyText text={text}/>
      <button disabled={!connected} className="destructive" onClick={() => setMode('delete')}>Delete</button>
    </div> : <div className="entry-actions">
      {mode === 'delete' && <strong>Delete this entry and its original?</strong>}
      <button className={mode === 'delete' ? 'danger' : 'primary'} disabled={!connected || busy || (mode === 'edit' && !validText(draft))} onClick={apply}>{mode === 'edit' ? 'Save changes' : 'Delete permanently'}</button>
      <button disabled={busy} onClick={() => { edits.delete(item.id); setMode('read') }}>Cancel</button>
    </div>}
  </article>
}

export function LocalEntry({ row, zone, discard, onError }: Pick<Actions, 'discard' | 'onError' | 'zone'> & { row: Queued }) {
  const [confirm, setConfirm] = useState(false)
  const text = displayText(row.memory)
  return <article className="entry" data-id={row.memory.id}>
    <div className="metadata"><time dateTime={row.memory.captured_at}>{localTime(row.memory.captured_at, zone)}</time><Provenance memory={row.memory}/>
      <span className="status pending"><Icon name="clock"/>{row.blocked ? 'Needs attention' : 'Pending'}</span></div>
    <p className="drop-text">{text}</p>
    {text !== originalOf(row.memory) && <Original memory={row.memory}/>}
    <CopyText text={text}/>
    {row.blocked && <><p role="alert">{row.blocked} Automatic retry stopped. Copy the text before discarding this local copy.</p>
      {confirm ? <><button className="danger" onClick={() => discard(row).catch(onError)}>Confirm discard</button><button onClick={() => setConfirm(false)}>Cancel</button></> :
        <button onClick={() => setConfirm(true)}>Discard local copy</button>}</>}
  </article>
}

export function QuarantineEntry({ item, forget, onError }: { item: Quarantined, forget: (item: Quarantined) => Promise<void>, onError: (cause: unknown) => void }) {
  const [confirm, setConfirm] = useState(false)
  return <article className="entry quarantine">
    <p role="alert">An entry saved by an earlier version could not be converted. It stays on this device and is never sent.</p>
    <CopyText text={JSON.stringify(item.row.drop ?? item.row)} label="Copy saved data"/>
    {confirm ? <><button className="danger" onClick={() => forget(item).catch(onError)}>Confirm removal</button><button onClick={() => setConfirm(false)}>Cancel</button></> :
      <button onClick={() => setConfirm(true)}>Remove unreadable copy</button>}
  </article>
}

export function Timeline({ items, discard, ...actions }: Actions & { items: TimelineItem[] }) {
  return <section className="panel cluster" aria-label="Day timeline">
    {items.map(item => item.kind === 'local'
      ? <LocalEntry key={itemId(item)} row={item.row} zone={actions.zone} discard={discard} onError={actions.onError}/>
      : <Entry key={itemId(item)} item={item.record} {...actions}/>)}
  </section>
}
