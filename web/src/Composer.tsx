import { useRef, useState, type FormEvent } from 'react'
import { beginDraft, textMemory, validText, type Draft, type MemoryCreate } from './memories'
import { Icon } from './Icon'

export type Scratch = { draft?: Draft, text: string, note: string }

export function Composer({ save, scratch, delivery }: {
  save: (memory: MemoryCreate) => Promise<void>, scratch: Scratch, delivery: (id: string) => string
}) {
  const [text, setText] = useState(scratch.text)
  const [note, setNote] = useState(scratch.note)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState('')
  const [error, setError] = useState('')
  const editor = useRef<HTMLTextAreaElement>(null)
  const submitting = useRef(false)
  const composing = useRef(false)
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
      const memory = textMemory(scratch.draft ?? beginDraft(), text, note)
      await save(memory)
      setText('')
      setNote('')
      scratch.draft = undefined
      scratch.text = ''
      scratch.note = ''
      setSent(memory.id)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save on this device. Your draft is still here.') }
    finally {
      submitting.current = false
      setBusy(false)
      editor.current?.focus()
    }
  }
  return <form className="panel composer" onSubmit={submit} onCompositionStart={() => { composing.current = true }}
    onCompositionEnd={() => { composing.current = false }} onKeyDown={e => {
      if (e.target instanceof HTMLTextAreaElement && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
        && e.key === 'Enter' && !e.repeat && !composing.current && !e.nativeEvent.isComposing && e.keyCode !== 229) {
        e.preventDefault()
        e.currentTarget.requestSubmit()
      }
    }}>
    <label htmlFor="thought"><Icon name="capture"/>Your thought</label>
    <textarea id="thought" ref={editor} value={text} readOnly={busy} placeholder="What’s on your mind?" onChange={e => {
      if (!scratch.draft && e.target.value) scratch.draft = beginDraft()
      if (!e.target.value) scratch.draft = undefined
      scratch.text = e.target.value
      setText(e.target.value)
      setSent('')
    }}/>
    <details open={note ? true : undefined} className="capture-note"><summary>Optional note</summary>
      <label htmlFor="capture-note">Note</label><textarea id="capture-note" value={note} readOnly={busy} onChange={e => {
        scratch.note = e.target.value
        setNote(e.target.value)
        setSent('')
      }}/>
    </details>
    {error && <p role="alert">{error}</p>}
    <div className="actions">
      <span role="status">{hint || (sent ? delivery(sent)
        : <><kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'}</kbd> + <kbd>Enter</kbd> to send</>)}</span>
      <button className="primary" disabled={busy || !valid}>{busy ? 'Saving…' : 'Send'} <Icon name="arrow"/></button>
    </div>
  </form>
}
