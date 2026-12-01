import { useCallback, useEffect, useRef, useState } from 'react'
import { mediaLimits } from './mediaFormats'
import { beginDraft, type Draft } from './memories'

export const recordingLimitMs = 5 * 60 * 1000
const softByteLimit = 20 * 1024 * 1024
type RecordingState = 'idle' | 'requesting' | 'recording' | 'stopping'
type Attempt = { release?: () => void, stop?: (reason?: string) => void }

export function recordingFormat() {
  if (!isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof globalThis.MediaRecorder?.isTypeSupported !== 'function') return undefined
  return ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/aac']
    .find(type => MediaRecorder.isTypeSupported(type))
}

function microphoneError(error: unknown) {
  if (error instanceof DOMException) {
    if (['NotAllowedError', 'SecurityError'].includes(error.name)) return 'Microphone access was denied. Check site permissions or choose an audio file.'
    if (['NotFoundError', 'NotReadableError', 'AbortError'].includes(error.name)) return 'The microphone is unavailable. Connect or release it, or choose an audio file.'
  }
  return 'The browser could not start recording. Try again or choose an audio file.'
}

export function useAudioRecorder(enabled: boolean, active: () => boolean,
  review: (draft: Draft, audio: Blob, notice: string) => void, report: (message: string) => void) {
  const [state, setState] = useState<RecordingState>('idle')
  const [elapsed, setElapsed] = useState(0)
  const current = useRef<Attempt | null>(null)
  const visible = useRef(enabled)
  visible.current = enabled
  const clear = useCallback(() => {
    const attempt = current.current
    current.current = null
    attempt?.release?.()
  }, [])
  const cancel = useCallback(() => { clear(); setState('idle') }, [clear])
  const stop = useCallback((reason?: string) => {
    const attempt = current.current
    if (attempt?.stop) attempt.stop(reason)
    else if (attempt) cancel()
  }, [cancel])

  useEffect(() => {
    if (!enabled) stop('Recording stopped when you left Capture.')
  }, [enabled, stop])
  useEffect(() => {
    const background = () => stop('Recording stopped when the page left the foreground.')
    const visibility = () => { if (document.hidden) background() }
    window.addEventListener('pagehide', background)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      clear()
      window.removeEventListener('pagehide', background)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [clear, stop])

  async function start() {
    const mime = recordingFormat()
    if (!enabled || !active() || document.hidden || !mime || current.current) return
    const attempt: Attempt = {}
    current.current = attempt
    setElapsed(0)
    setState('requesting')
    const owns = () => current.current === attempt
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      const tracks = stream.getTracks()
      const releaseTracks = () => { for (const track of tracks) { track.onended = null; track.stop() } }
      if (!owns() || !active() || !visible.current || document.hidden) {
        releaseTracks()
        if (owns()) cancel()
        return
      }
      attempt.release = releaseTracks
      if (!stream.getAudioTracks().some(track => track.readyState === 'live')) throw new DOMException('No audio track', 'NotFoundError')
      const recorder = new MediaRecorder(stream, { mimeType: mime })
      const draft = beginDraft()
      const started = performance.now()
      const chunks: Blob[] = []
      let size = 0
      let notice = ''
      let stopping = false
      let tick: number | undefined, deadline: number | undefined, stopTimeout: number | undefined

      function fail(message: string) {
        if (!owns()) return
        cancel()
        if (active()) report(message)
      }
      attempt.release = () => {
        window.clearInterval(tick)
        window.clearTimeout(deadline)
        window.clearTimeout(stopTimeout)
        recorder.ondataavailable = null
        recorder.onerror = null
        recorder.onstop = null
        chunks.length = 0
        try { if (recorder.state !== 'inactive') recorder.stop() }
        catch { /* Capture is already ending. Release the stream even if the recorder refuses. */ }
        finally { releaseTracks() }
      }
      attempt.stop = (reason = '') => {
        if (!owns() || stopping) return
        stopping = true
        notice = reason
        setState('stopping')
        window.clearInterval(tick)
        window.clearTimeout(deadline)
        stopTimeout = window.setTimeout(() => fail('The browser did not finish the recording. Try again or choose an audio file.'), 5000)
        try { if (recorder.state !== 'inactive') recorder.stop() }
        catch { fail('The browser could not finish the recording. Try again or choose an audio file.') }
        finally { releaseTracks() }
      }
      for (const track of tracks) track.onended = () => attempt.stop?.('Recording stopped when the microphone disconnected.')
      recorder.ondataavailable = event => {
        if (!owns() || !event.data.size) return
        if (size + event.data.size > mediaLimits.bytes.audio) {
          fail('The recording exceeded 25 MiB. Record a shorter clip or choose an audio file.')
          return
        }
        size += event.data.size
        chunks.push(event.data)
        if (size >= softByteLimit) attempt.stop?.('Recording reached its size limit.')
      }
      recorder.onerror = () => fail('Recording was interrupted by the browser. Try again or choose an audio file.')
      recorder.onstop = () => {
        if (!owns()) return
        const blob = new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type || mime })
        cancel()
        if (active()) {
          if (blob.size) review(draft, blob, notice)
          else report('The recording was empty. Try again or choose an audio file.')
        }
      }
      recorder.start(500)
      setState('recording')
      tick = window.setInterval(() => setElapsed(Math.floor((performance.now() - started) / 1000)), 250)
      deadline = window.setTimeout(() => attempt.stop?.('Recording reached its five-minute limit.'), recordingLimitMs)
    } catch (error) {
      if (!owns()) return
      cancel()
      if (active()) report(microphoneError(error))
    }
  }

  return { state, elapsed, start, stop, cancel }
}
