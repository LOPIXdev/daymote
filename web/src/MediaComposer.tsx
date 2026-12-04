import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Icon } from './Icon'
import { droppedMediaKind, inspectMedia, LocalMediaError, pickerFormats, safeFilename, type MediaKind } from './mediaFormats'
import type { MediaDraft, MediaInput } from './mediaProtocol'
import type { MediaTransfer } from './mediaTransfer'
import { assetLabels, beginDraft, validText, type Draft } from './memories'
import { OriginalPlayer } from './OriginalPlayer'
import { recordingFormat, useAudioRecorder } from './useAudioRecorder'

type Selection = { draft: MediaDraft, input: MediaInput }

const editableTarget = (target: EventTarget) => target instanceof HTMLElement
  && (target.isContentEditable || !!target.closest('input, textarea, select'))

function Preview({ input }: { input: MediaInput }) {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const url = URL.createObjectURL(input.blob.slice(0, input.blob.size, input.mime))
    setUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [input])
  if (!url) return null
  if (failed) return <p role="status">This browser cannot preview the file. You can still send the original.</p>
  const fail = () => setFailed(true)
  if (input.kind === 'image') return <img className="capture-preview" src={url} alt="Selected photo preview" onError={fail}/>
  return <OriginalPlayer kind={input.kind} className="capture-preview" src={url}
    label={input.kind === 'video' ? 'Video preview' : 'Audio preview'} onError={fail}/>
}

export function MediaComposer({ visible, active, transfer }: { visible: boolean, active: () => boolean, transfer: MediaTransfer }) {
  const [selection, setSelection] = useState<Selection>()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const locked = useRef(false)
  const alive = useRef(false)
  const target = useRef<HTMLDivElement>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const canStage = isSecureContext && !!globalThis.crypto?.subtle && !!navigator.locks && !!globalThis.indexedDB

  async function select(kind: MediaKind, blob: Blob, name: string, identity: Draft, source?: 'recording' | 'paste' | 'drop', notice = '') {
    if (locked.current || !active()) return
    locked.current = true
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      const { mime, extension } = await inspectMedia(kind, blob)
      if (!alive.current || !active()) return
      const prefix = source === 'paste' ? 'screenshot' : source === 'recording' ? 'recording' : kind
      const input = { id: crypto.randomUUID(), kind, filename: safeFilename(name) ? name : `${prefix}.${extension}`, mime, blob }
      const draft: MediaDraft = source === 'recording' ? { ...identity, capture_method: 'audio_recording', original_audio_asset_id: input.id }
        : { ...identity, capture_method: 'media_import' }
      setSelection({ draft, input })
      setFeedback(notice)
    } catch (cause) {
      if (alive.current && active()) setError(cause instanceof LocalMediaError ? cause.message : 'The browser could not read this file. Choose it again or try another file.')
      if (source === 'drop' || source === 'paste') target.current?.focus()
    } finally {
      locked.current = false
      if (alive.current) setBusy(false)
    }
  }

  const recorderAvailable = canStage && !!recordingFormat()
  const recorder = useAudioRecorder(visible && recorderAvailable, active,
    (identity, blob, notice) => { void select('audio', blob, '', identity, 'recording', notice) }, setError)

  function rejectInput(message: string) {
    setFeedback('')
    setError(message)
    target.current?.focus()
  }

  function picker(kind: MediaKind, label: string, camera = false) {
    return <label className="file-picker control outlined">{label}
      <input type="file" aria-label={label} accept={camera ? `${kind}/*` : pickerFormats(kind)} capture={camera ? 'environment' : undefined}
        disabled={!canStage || busy || recorder.state !== 'idle'} onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void select(kind, file, file.name, beginDraft())
        }}/>
    </label>
  }

  async function send(event: FormEvent) {
    event.preventDefault()
    if (locked.current || !selection || (note && !validText(note)) || !active()) return
    locked.current = true
    setBusy(true)
    setError('')
    try {
      await transfer.stage({ ...selection.draft, original_note: note || undefined }, [selection.input])
      if (!alive.current || !active()) return
      setSelection(undefined)
      setNote('')
      setFeedback('Media saved on this device for delivery.')
    } catch (cause) {
      if (!alive.current || !active()) return
      setError(cause instanceof LocalMediaError ? `${cause.message} Your attachment is still here.`
        : 'Could not save the original on this device. Your attachment and note are still here. Check available storage and try again.')
    } finally {
      locked.current = false
      if (alive.current) setBusy(false)
    }
  }

  if (!visible) return null
  return <form className="panel composer media-composer" onSubmit={send}>
    {!canStage && <p role="alert">Media saving needs HTTPS or localhost and a browser that supports local media storage. You can still use Text or Dictation.</p>}
    {!selection && recorder.state === 'idle' && <>
      {canStage && <div className="capture-target" tabIndex={0} role="group" aria-label="Paste or drop an attachment" aria-describedby="capture-target-hint"
        aria-busy={busy} ref={target} onPaste={event => {
          // A pointer click leaves the browser's caret in this area's text, so a real paste
          // targets a child element rather than the focused area. Accept the area and its
          // non-editable children. Editable fields keep their ordinary paste.
          if (locked.current || editableTarget(event.target)) return
          const data = event.clipboardData
          const items = Array.from(data.items)
          const files = data.files.length ? Array.from(data.files) : items.flatMap(item => {
            const file = item.kind === 'file' ? item.getAsFile() : null
            return file ? [file] : []
          })
          if (!files.length) { rejectInput('No image to paste. Use a text field for text, or choose a file.'); return }
          event.preventDefault()
          if (files.length !== 1 || items.some(item => item.kind === 'string')) {
            rejectInput('Paste one image by itself. You can add text in the note field.'); return
          }
          const file = files[0]
          void select('image', file, /^image\.[a-z]+$/i.test(file.name) ? '' : file.name, beginDraft(), 'paste')
        }} onDragOver={event => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault()
            event.dataTransfer.dropEffect = locked.current ? 'none' : 'copy'
          }
        }} onDrop={event => {
          const data = event.dataTransfer
          if (!data.types.includes('Files') && !data.files.length) return
          event.preventDefault()
          if (locked.current) return
          if (Array.from(data.items).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
            rejectInput('Choose a file. Folders are outside attachment capture.'); return
          }
          if (data.files.length !== 1) { rejectInput('Drop one photo, audio or video file at a time.'); return }
          const file = data.files[0]
          const kind = droppedMediaKind(file)
          if (!kind) { rejectInput('Use a supported photo, audio or video. If the file type is unclear, use its file picker.'); return }
          void select(kind, file, file.name, beginDraft(), 'drop')
        }}>
        <strong>Paste an image or drop a file</strong>
        <p id="capture-target-hint">Focus here to paste one image. Drop one photo, audio or video, or choose a file below.</p>
      </div>}
      <div className="capture-tools" role="group" aria-label="Choose an attachment">
        {picker('image', 'Choose photo')}{picker('video', 'Choose video')}{picker('audio', 'Choose audio')}
        {picker('image', 'Take photo', true)}{picker('video', 'Capture video', true)}
        {recorderAvailable && <button type="button" className="outlined" disabled={busy} onClick={() => {
          setError(''); setFeedback(''); void recorder.start()
        }}>Record audio</button>}
      </div>
      <p>Camera options depend on your browser and device.{canStage && !recorderAvailable && ' Audio recording is unavailable here. You can choose an audio file.'}</p>
    </>}
    {recorder.state !== 'idle' && <div className="recording">
      <p role="status">{recorder.state === 'requesting' ? 'Waiting for microphone permission…' : recorder.state === 'stopping' ? 'Finishing recording…' : 'Recording audio'}</p>
      {recorder.state === 'recording' && <p><output aria-label="Elapsed recording time" aria-live="off">{Math.floor(recorder.elapsed / 60)}:{String(recorder.elapsed % 60).padStart(2, '0')} / 5:00</output></p>}
      {recorder.state === 'recording' && <button type="button" className="primary" onClick={() => recorder.stop()}>Stop recording</button>}
      <button type="button" onClick={() => { recorder.cancel(); setFeedback('Recording cancelled.') }}>Cancel recording</button>
    </div>}
    {selection && <>
      <h2>Review {assetLabels[selection.input.kind].toLowerCase()}</h2>
      <p className="attachment-name">{selection.input.filename} · {selection.input.blob.size.toLocaleString('en-GB')} bytes</p>
      {visible && <Preview key={selection.input.id} input={selection.input}/>}
      <label htmlFor="media-note">Optional note</label>
      <textarea id="media-note" value={note} readOnly={busy} onChange={event => setNote(event.target.value)}/>
      {note && !validText(note) && <p role="alert">Use a note with up to 10,000 characters or leave it empty.</p>}
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => { setSelection(undefined); setError(''); setFeedback('') }}>Remove attachment</button>
        <button className="primary" disabled={busy || (!!note && !validText(note))}>{busy ? 'Saving…' : 'Send'} <Icon name="arrow"/></button>
      </div>
    </>}
    {busy && !selection && <p role="status">Checking the attachment…</p>}
    {error && <p role="alert">{error}</p>}
    {feedback && <p role="status">{feedback}</p>}
  </form>
}
