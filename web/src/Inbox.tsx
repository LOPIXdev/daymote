import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { localTime, sessions, sources, validText, type Capture, type RecordDrop } from './captures'
import { Icon } from './Icon'
import type { Queued } from './queue'

type InboxItem = RecordDrop | (Capture & { local: Queued })
export function mergeInbox(records: RecordDrop[], pending: Queued[]): InboxItem[] {
  const ids = new Set(pending.map(row => row.drop.id))
  return [...records.filter(record => !ids.has(record.id)), ...pending.map(local => ({ ...local.drop, local }))]
}

type Actions = {
  connected: boolean
  edits: Map<string, string>
  discard: (row: Queued) => Promise<void>
  edit: (item: RecordDrop, text: string) => Promise<void>
  remove: (item: RecordDrop) => Promise<void>
  onError: (cause: unknown) => void
}
function CopyText({ text, inbox = false }: { text: string, inbox?: boolean }) {
  const [feedback, setFeedback] = useState('')
  async function copy() {
    try { await navigator.clipboard.writeText(text); setFeedback('Copied.') }
    catch { setFeedback('Select the text to copy it manually.') }
  }
  return <span className="copy-action"><button onClick={copy}>{inbox && <Icon name="copy"/>}{inbox ? 'Copy inbox' : 'Copy'}</button><span role="status">{feedback}</span></span>
}

function Entry({ item, edit, remove, onError, connected, edits }: Actions & { item: RecordDrop }) {
  const [mode, setMode] = useState<'read' | 'edit' | 'delete'>(edits.has(item.id) ? 'edit' : 'read')
  const [text, setText] = useState(edits.get(item.id) ?? item.text)
  const [busy, setBusy] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  function startEdit() {
    edits.set(item.id, item.text)
    // Mount and focus during the tap so iOS Safari can open the software keyboard.
    flushSync(() => {
      setText(item.text)
      setMode('edit')
    })
    editor.current?.focus()
  }
  async function apply() {
    if (busy || !connected) return
    setBusy(true)
    try {
      if (mode === 'edit') await edit(item, text)
      else await remove(item)
      edits.delete(item.id)
      setMode('read')
    } catch (cause) { onError(cause) }
    finally { setBusy(false) }
  }
  return <article className="entry">
    <div className="metadata"><time dateTime={item.captured_at}>{localTime(item.captured_at)}</time><span>{sources[item.source]} · {item.input_type === 'voice' ? 'Voice' : 'Text'}</span><span className="status"><Icon name="check"/>Synced</span></div>
    {mode === 'edit' ? <label>Edit text<textarea ref={editor} value={text} onChange={e => { setText(e.target.value); edits.set(item.id, e.target.value) }} readOnly={!connected || busy}/></label> : <p className="drop-text">{item.text}</p>}
    <details><summary>Original {item.input_type === 'voice' ? 'transcript' : 'text'}</summary><p className="original">{item.raw_text}</p></details>
    {mode === 'read' ? <div className="entry-actions">
      <button disabled={!connected} onClick={startEdit}>Edit</button>
      <CopyText text={item.text}/>
      <button disabled={!connected} className="destructive" onClick={() => setMode('delete')}>Delete</button>
    </div> : <div className="entry-actions">
      {mode === 'delete' && <strong>Delete this drop and its original?</strong>}
      <button className={mode === 'delete' ? 'danger' : 'primary'} disabled={!connected || busy || (mode === 'edit' && !validText(text))} onClick={apply}>{mode === 'edit' ? 'Save changes' : 'Delete permanently'}</button>
      <button disabled={busy} onClick={() => { edits.delete(item.id); setMode('read') }}>Cancel</button>
    </div>}
  </article>
}

function LocalEntry({ row, discard, onError }: Pick<Actions, 'discard' | 'onError'> & { row: Queued }) {
  const [confirm, setConfirm] = useState(false)
  return <article className="entry">
    <div className="metadata"><time dateTime={row.drop.captured_at}>{localTime(row.drop.captured_at)}</time><span>Web · Text</span>
      <span className="status pending"><Icon name="clock"/>{row.blocked ? 'Needs attention' : 'Pending'}</span></div>
    <p className="drop-text">{row.drop.text}</p>
    <CopyText text={row.drop.text}/>
    {row.blocked && <><p role="alert">{row.blocked} Automatic retry stopped. Copy the text before discarding this local copy.</p>
      {confirm ? <><button className="danger" onClick={() => discard(row).catch(onError)}>Confirm discard</button><button onClick={() => setConfirm(false)}>Cancel</button></> :
        <button onClick={() => setConfirm(true)}>Discard local copy</button>}</>}
  </article>
}

export function Inbox({ drops, ...actions }: Actions & { drops: InboxItem[] }) {
  const groups = sessions(drops)
  return <>
    <div className="section-head"><span>{drops.length} {drops.length === 1 ? 'drop' : 'drops'} · Istanbul time</span>
      <CopyText text={groups.flat().map(item => item.text).join('\n\n')} inbox/>
    </div>
    {groups.map(group => <section className="panel cluster" key={group[group.length - 1].id} aria-label={'Captures around ' + localTime(group[0].captured_at)}>
      {group.map(item => 'local' in item ? <LocalEntry key={item.id} row={item.local} discard={actions.discard} onError={actions.onError}/> : <Entry key={item.id} item={item} {...actions}/>)}
    </section>)}
  </>
}
