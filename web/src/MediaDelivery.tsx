import { useState } from 'react'
import { assetLabels, dayLabel, journalDay, localTime } from './memories'
import type { MediaJobStatus, MediaStatus } from './mediaProtocol'
import type { MediaTransfer } from './mediaTransfer'

export function mediaStatusLabel(status: MediaStatus) {
  switch (status.state) {
    case 'pending': return 'Pending'
    case 'uploading': return status.assets.every(asset => asset.state === 'uploaded') ? 'Verifying originals' : 'Uploading'
    case 'retryable': return 'Retry needed'
    case 'blocked': return 'Needs attention'
    case 'auth_paused': return 'Sign-in required'
    case 'cancelled': return 'Paused'
    case 'synced': return 'Synced'
  }
}

const messages: Record<string, string> = {
  access: 'Sign in to this workspace again, then retry.',
  server: 'The service could not complete delivery. The original is still queued. Retry when connected.',
  rejected: 'The service rejected this media. Keep a copy of the source file and check its format, size and workspace access before discarding.',
  unconfirmed: 'Delivery could not be verified. The original is still queued. Retry to confirm it.',
  interrupted: 'The connection was interrupted. The original is still queued. Reconnect and retry.',
  local_original: 'The saved original is unavailable. If you still have the source file, choose it again.',
}

function Job({ job, zone, online, transfer }: { job: MediaJobStatus, zone: string, online: boolean, transfer: MediaTransfer }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function act(action: 'retry' | 'discard') {
    setBusy(true)
    setError('')
    try { await transfer[action](job.id); setConfirm(false) }
    catch { setError('Could not update this local media copy. Try again in the active workspace.') }
    finally { setBusy(false) }
  }
  const label = mediaStatusLabel(job)
  return <article className="entry media-job" data-id={job.id}>
    <div className="metadata"><time dateTime={job.capturedAt}>{dayLabel(journalDay(job.capturedAt, zone))} · {localTime(job.capturedAt, zone)}</time></div>
    <p role="status"><strong>{label}</strong>{job.state === 'pending' && !online && ' · waiting for a connection'}</p>
    <ul className="media-list" aria-label="Saved attachments">{job.memory.assets.map(asset => {
      const progress = job.assets.find(item => item.id === asset.id)
      return <li key={asset.id}><strong>{assetLabels[asset.kind]}</strong><span>{asset.display_filename}</span>
        {progress?.state === 'uploading' && <div className="upload-progress">
          <progress aria-label="Uploaded bytes" max={progress.total} value={progress.sent ?? undefined}/>
          {progress.sent !== null && <span>{progress.sent.toLocaleString('en-GB')} of {progress.total.toLocaleString('en-GB')} bytes</span>}
        </div>}
      </li>
    })}</ul>
    {job.reason && messages[job.reason] && <p>{messages[job.reason]}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="entry-actions">{confirm ? <>
      <strong>Discard this local media copy? A copy already received by the server stays in the journal.</strong>
      <button className="danger" disabled={busy} onClick={() => { void act('discard') }}>Confirm discard media</button>
      <button disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
    </> : <>
      {['retryable', 'auth_paused', 'cancelled', 'pending'].includes(job.state) &&
        <button disabled={!online || busy} onClick={() => { void act('retry') }}>Retry media</button>}
      <button disabled={busy} onClick={() => setConfirm(true)}>Discard media copy</button>
    </>}</div>
  </article>
}

export function MediaDelivery({ jobs, lastSynced, online, ready, zone, transfer }: {
  jobs: MediaJobStatus[], lastSynced?: MediaStatus, online: boolean, ready: boolean, zone: string, transfer: MediaTransfer,
}) {
  return <section className="panel settings-panel" aria-labelledby="media-delivery">
    <h2 id="media-delivery">Media delivery</h2>
    {lastSynced && <p role="status" data-id={lastSynced.id}>Latest media receipt · Synced</p>}
    {ready && !jobs.length && <p>No queued media on this device.</p>}
    {jobs.map(job => <Job key={job.id} job={job} zone={zone} online={online} transfer={transfer}/>)}
    <p>Keep Daymote open and in the foreground to sync media. Browser storage limits and eviction can affect pending originals.</p>
  </section>
}
