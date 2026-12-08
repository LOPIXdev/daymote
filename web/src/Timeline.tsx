import { useCallback, useRef, useState } from 'react'
import { errorMessage } from './api'
import { ConfirmDialog } from './ConfirmDialog'
import { assetLabels, dayLabel, journalDay, localTime, methods, originalOf, sources } from './memories'
import { itemId, journalContent, memoryOf, type TimelineItem } from './day'
import { Icon } from './Icon'
import { mediaStatusLabel } from './MediaDelivery'
import { PrivateMedia } from './PrivateMedia'
import type { PlaybackAccess } from './usePlaybackAccess'
import { entryLink, type JournalView } from './navigation'
import { RefineEntry } from './Refine'
import { RevisionEditor, type DraftSeed } from './RevisionEditor'
import type { Refinements } from './useRefinements'
import type { Quarantined, Queued } from './queue'

export function CopyText({ text, label = 'Copy' }: { text: string, label?: string }) {
  const [feedback, setFeedback] = useState('')
  async function copy() {
    try { await navigator.clipboard.writeText(text); setFeedback('Copied.') }
    catch { setFeedback('Select the text to copy it manually.') }
  }
  return <span className="copy-action"><button className="hand-link" onClick={copy}><Icon name="copy"/>{label}</button><span role="status">{feedback}</span></span>
}

function Metadata({ item, zone, includeDay = false }: { item: TimelineItem, zone: string, includeDay?: boolean }) {
  const memory = memoryOf(item)
  const hasCaptureTime = Number.isFinite(Date.parse(memory.captured_at))
  return <div className="metadata">
    {hasCaptureTime ? <time dateTime={memory.captured_at}>{includeDay && `${dayLabel(journalDay(memory.captured_at, zone))} · `}
      {localTime(memory.captured_at, zone)}</time> : <span>Capture time unavailable</span>}
    <span>{sources[memory.source]} · {methods[memory.capture_method]}</span>
    <span className={'status' + (item.kind === 'synced' ? '' : ' pending')}>
      <Icon name={item.kind === 'synced' ? 'check' : 'clock'}/>
      {item.kind === 'media' ? mediaStatusLabel(item.job) : item.kind === 'local' ? item.row.blocked ? 'Needs attention' : 'Pending'
        : item.record.assets.length ? 'In journal' : 'Synced'}
    </span>
  </div>
}

function EntryContent({ item, access, detail = false, view = 'original' }: {
  item: TimelineItem, access?: PlaybackAccess, detail?: boolean, view?: JournalView,
}) {
  const { text, note, revision } = journalContent(item, view)
  return <>
    {revision && <p className="revision-label">{revision.kind === 'accepted' ? revision.provenance === 'owner_acceptance'
      ? 'Accepted AI proposal' : 'Accepted revision' : revision.provenance === 'legacy_capture_import'
      ? 'Imported manual revision' : 'Manual revision'} · Version {revision.result_version}</p>}
    {text && <p className="original">{text}</p>}
    {note && <div className="original-note"><strong>Note</strong><p className="original">{note}</p></div>}
    {item.kind === 'synced' && access && item.record.assets.length > 0 && <ul className="journal-assets" aria-label="Original attachments">
      {item.record.assets.map(asset => <PrivateMedia key={asset.id} memoryId={item.record.id} asset={asset} access={access} detail={detail}/>)}
    </ul>}
    {item.kind === 'media' && <ul className="media-list" aria-label="Saved attachments">{item.job.memory.assets.map(asset =>
      <li key={asset.id}><strong>{assetLabels[asset.kind]}</strong><span>{asset.display_filename}</span></li>)}</ul>}
  </>
}

export function JournalCards({ items, zone, access, view }: { items: TimelineItem[], zone: string, access: PlaybackAccess, view: JournalView }) {
  return <div className="journal-cards" aria-label="Journal entries">{items.map(item =>
    <article key={itemId(item)} className="panel entry summary-card" data-id={itemId(item)}>
      <Metadata item={item} zone={zone}/><EntryContent item={item} access={access} view={view}/>
      <a className="control" href={entryLink(itemId(item), view)}>Open entry <Icon name="arrow"/></a>
    </article>)}
  </div>
}

export function EntryDetail({ item, zone, access, view, canDelete, refresh, remove, onError, refinements }: {
  item: TimelineItem, zone: string, access: PlaybackAccess, view: JournalView, canDelete: boolean, refresh: () => void,
  remove: (id: string) => Promise<void>, onError: (cause: unknown) => void, refinements: Refinements,
}) {
  const [confirm, setConfirm] = useState(false)
  const [editing, setEditing] = useState(false)
  const [seed, setSeed] = useState<DraftSeed>()
  const { dismiss } = refinements
  const id = itemId(item)
  const saved = useCallback((fromProposal: boolean) => { if (fromProposal) dismiss(id) }, [dismiss, id])
  const [busy, setBusy] = useState(false)
  const [dialogError, setDialogError] = useState('')
  const deleting = useRef(false)
  const { text, revision } = journalContent(item, view)
  async function confirmDelete() {
    if (!canDelete || deleting.current) return
    deleting.current = true
    setBusy(true)
    setDialogError('')
    try { await remove(itemId(item)); setConfirm(false) }
    catch (cause) { setDialogError(errorMessage(cause)); onError(cause) }
    finally { deleting.current = false; setBusy(false) }
  }
  return <article className="panel entry detail" data-id={itemId(item)}>
    <Metadata item={item} zone={zone}/>
    <dl className="entry-times">
      <dt>Captured</dt><dd>{Number.isFinite(Date.parse(memoryOf(item).captured_at)) ? <time dateTime={memoryOf(item).captured_at}>
        {dayLabel(journalDay(memoryOf(item).captured_at, zone))} · {localTime(memoryOf(item).captured_at, zone)} · {zone}
      </time> : 'Capture time unavailable'}</dd>
      {item.kind === 'synced' && <><dt>Received</dt><dd><time dateTime={item.record.received_at}>
        {dayLabel(journalDay(item.record.received_at, zone))} · {localTime(item.record.received_at, zone)}
      </time></dd></>}
    </dl>
    <h2 className="entry-heading">{view === 'refined' && revision ? 'Refined' : 'Original'}</h2>
    <EntryContent item={item} access={access} detail view={view}/>
    {item.kind === 'synced' && <RevisionEditor record={item.record} visible={view === 'refined'} csrf={access.csrf} canSave={canDelete}
      active={access.active} expire={access.expire} refresh={refresh} seed={seed} onEditing={setEditing} onSaved={saved}/>}
    {item.kind === 'synced' && view === 'refined' && <RefineEntry record={item.record} refinements={refinements} online={canDelete}
      editing={editing} onEdit={proposal => setSeed({ key: crypto.randomUUID(), text: proposal.text ?? '', note: proposal.note ?? '' })}/>}
    <div className="entry-actions">
      {text && <CopyText text={text} label={revision ? 'Copy refined text' : 'Copy original'}/>}
      {item.kind !== 'synced' ? <a className="control" href="#settings">Manage delivery</a> : <>
        <button className="destructive" disabled={!canDelete} onClick={() => { setDialogError(''); setConfirm(true) }}>Delete entry</button>
        {confirm && <ConfirmDialog title="Delete this entry?" description="This permanently removes the entry and its originals from the journal."
          confirm="Delete permanently" busy={busy} disabled={!canDelete} error={dialogError} onConfirm={confirmDelete} onCancel={() => setConfirm(false)}/>}
      </>}
    </div>
  </article>
}

export function LocalEntry({ row, zone, syncing, discard, onError }: {
  row: Queued, zone: string, syncing: boolean, discard: (row: Queued) => Promise<void>, onError: (cause: unknown) => void
}) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const item = { kind: 'local' as const, row }
  return <article className="entry" data-id={row.memory.id}>
    <Metadata item={item} zone={zone} includeDay/>
    <EntryContent item={item}/>
    {row.memory.initial_review?.text !== undefined && <details><summary>Saved review</summary>
      <p className="original">{row.memory.initial_review.text}</p><CopyText text={row.memory.initial_review.text} label="Copy saved review"/>
    </details>}
    {row.blocked && <p role="alert">{row.blocked} Automatic retry stopped.</p>}
    <div className="entry-actions"><CopyText text={originalOf(row.memory)} label="Copy original"/>
      {confirm ? <><strong>Remove this copy from this device’s delivery queue? A copy already received by the server stays in the journal.</strong>
        <button className="danger" disabled={syncing || busy} onClick={async () => {
          setBusy(true)
          try { await discard(row) } catch (cause) { onError(cause) } finally { setBusy(false) }
        }}>Confirm discard</button><button onClick={() => setConfirm(false)} disabled={busy}>Cancel</button></>
        : <button onClick={() => setConfirm(true)} disabled={syncing}>Discard local copy</button>}
    </div>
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
