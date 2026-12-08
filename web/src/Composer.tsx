import { useEffect, useRef, useState, type FormEvent } from 'react'
import { beginDraft, textMemory, validText, type Draft, type MemoryCreate } from './memories'
import { Icon } from './Icon'

export function Composer({ visible, save, delivery, dictation = false, onSaved, onDirty }: {
  visible: boolean, save: (memory: MemoryCreate) => Promise<void>, delivery: (id: string) => string, dictation?: boolean,
  onSaved?: (id: string) => void, onDirty?: (dirty: boolean) => void,
}) {
  const [text, setText] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState('')
  const [error, setError] = useState('')
  const editor = useRef<HTMLTextAreaElement>(null)
  const draft = useRef<Draft | undefined>(undefined)
  const submitting = useRef(false)
  const composing = useRef(false)
  const dirty = text !== '' || note !== ''
  useEffect(() => { onDirty?.(dirty) }, [dirty, onDirty])
  useEffect(() => { if (visible) editor.current?.focus({ preventScroll: true }) }, [visible])
  const valid = validText(text) && (note === '' || validText(note))
  const hint = Array.from(text).length > 10000 || Array.from(note).length > 10000
    ? 'Use up to 10,000 characters per field.' : note && !validText(note) ? 'Enter a note or leave it empty.' : ''
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!valid || submitting.current || composing.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const identity = draft.current ?? beginDraft()
      const memory: MemoryCreate = dictation
        ? { ...identity, source: 'web', capture_method: 'dictation', transcript_segments: [text], ...(note ? { original_note: note } : {}) }
        : textMemory(identity, text, note)
      await save(memory)
      setText('')
      setNote('')
      draft.current = undefined
      setSent(memory.id)
      onSaved?.(memory.id)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save on this device. Your draft is still here.') }
    finally {
      submitting.current = false
      setBusy(false)
      editor.current?.focus()
    }
  }
  if (!visible) {
    composing.current = false
    return null
  }
  return <form className="composer lined" data-kind={dictation ? 'dictate' : 'write'} onSubmit={submit} onCompositionStart={() => { composing.current = true }}
    onCompositionEnd={() => { composing.current = false }} onKeyDown={e => {
      if (e.target instanceof HTMLTextAreaElement && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
        && e.key === 'Enter' && !e.repeat && !composing.current && !e.nativeEvent.isComposing && e.keyCode !== 229) {
        e.preventDefault()
        e.currentTarget.requestSubmit()
      }
    }}>
    <label htmlFor="thought" className="paper-label">{dictation ? 'Transcript' : 'Your thought'}</label>
    {dictation && <p id="dictation-help">Focus the transcript and use your device keyboard’s dictation if available. You can also type. Availability and offline support depend on your device.</p>}
    <textarea id="thought" ref={editor} value={text} readOnly={busy} aria-describedby={dictation ? 'dictation-help' : undefined}
      placeholder={dictation ? 'Dictate or type here' : 'What’s on your mind?'} onChange={e => {
      if (!draft.current && e.target.value) draft.current = beginDraft()
      if (!e.target.value) draft.current = undefined
      setText(e.target.value)
      setSent('')
    }}/>
    <details open={note ? true : undefined} className="capture-note"><summary>Optional note</summary>
      <label htmlFor="capture-note">Note</label><textarea id="capture-note" value={note} readOnly={busy} onChange={e => {
        setNote(e.target.value)
        setSent('')
      }}/>
    </details>
    {error && <p role="alert">{error}</p>}
    <div className="actions">
      <span role="status" className={hint || sent ? undefined : 'kbd-hint'}>{hint || (sent ? delivery(sent)
        : <><kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'}</kbd> + <kbd>Enter</kbd> to send</>)}</span>
      <button className="primary stamp-button" disabled={busy || !valid}>{busy ? 'Saving…' : 'Send'} <Icon name="arrow"/></button>
    </div>
  </form>
}
