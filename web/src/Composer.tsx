import { useRef, useState, type FormEvent } from 'react'
import { beginDraft, textMemory, validText, type MemoryCreate } from './memories'
import type { Scratch } from './App'
import { Icon } from './Icon'

export function Composer({ save, scratch }: { save: (memory: MemoryCreate) => Promise<void>, scratch: Scratch }) {
  const [text, setText] = useState(scratch.text)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const editor = useRef<HTMLTextAreaElement>(null)
  const submitting = useRef(false)
  const size = Array.from(text).length
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!validText(text) || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      await save(textMemory(scratch.draft ?? beginDraft(), text))
      setText('')
      scratch.draft = undefined
      scratch.text = ''
      setFeedback('Saved on this device.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save on this device. Your draft is still here.') }
    finally {
      submitting.current = false
      setBusy(false)
      editor.current?.focus()
    }
  }
  return <form className="panel composer" onSubmit={submit}>
    <label htmlFor="thought"><Icon name="capture"/>Your thought</label>
    <textarea id="thought" ref={editor} value={text} readOnly={busy} placeholder="What’s on your mind?" onChange={e => {
      if (!scratch.draft && e.target.value) scratch.draft = beginDraft()
      if (!e.target.value) scratch.draft = undefined
      scratch.text = e.target.value
      setText(e.target.value)
      setFeedback('')
    }} onKeyDown={e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
        e.preventDefault()
        e.currentTarget.form?.requestSubmit()
      }
    }}/>
    {error && <p role="alert">{error}</p>}
    <div className="actions">
      <span role="status">{size > 10000 ? 'Use up to 10,000 characters.' : feedback || <><kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'}</kbd> + <kbd>Enter</kbd> to save</>}</span>
      <button className="primary" disabled={busy || !validText(text)}>{busy ? 'Saving…' : 'Save entry'} <Icon name="arrow"/></button>
    </div>
  </form>
}
