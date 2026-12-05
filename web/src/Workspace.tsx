import { useCallback, useEffect, useRef, useState } from 'react'
import { errorMessage, requiresLogin } from './api'
import { Capture } from './Capture'
import { ConfirmDialog } from './ConfirmDialog'
import { dayItems, itemTime, journalContent, matchesQueuedMedia, type TimelineItem } from './day'
import { MediaDelivery, mediaStatusLabel } from './MediaDelivery'
import { dayLabel, journalDay, matchesOriginal, shiftDay, type MemoryRecord } from './memories'
import { archiveLink, calendarDay, journalLink, type Route } from './navigation'
import { deleteMemory } from './records'
import { RefineDay } from './Refine'
import { readSession, type Session } from './session'
import { CopyText, EntryDetail, JournalCards, LocalEntry, QuarantineEntry } from './Timeline'
import { useJournal } from './useJournal'
import { useMediaDelivery } from './useMediaDelivery'
import { usePlaybackAccess } from './usePlaybackAccess'
import { useQueue } from './useQueue'
import { useRefinements } from './useRefinements'

type Props = { route: Route, session: Session, online: boolean, expire: () => void, signOut: () => void, shellMessage: string }
const titles = { today: 'Today', archive: 'Archive', capture: 'Quick capture', entry: 'Entry detail', settings: 'Settings' }

export function Workspace({ route, session, online, expire, signOut, shellMessage }: Props) {
  const [deliveryError, setDeliveryError] = useState('')
  const [entryError, setEntryError] = useState('')
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const back = useRef<HTMLAnchorElement>(null)
  const lastEntryDay = useRef<{ id: string, day: string } | undefined>(undefined)
  const active = useCallback(() => readSession()?.generation === session.generation, [session])
  const playback = usePlaybackAccess(session, active, expire)
  const journal = useJournal(route, session, online, active, expire)
  const fail = useCallback((cause: unknown) => {
    if (!active()) return
    if (requiresLogin(cause)) expire()
    else setDeliveryError(errorMessage(cause))
  }, [active, expire])
  const acknowledge = useCallback((record: MemoryRecord) => {
    setDeliveryError('')
    journal.acknowledge(record)
  }, [journal.acknowledge])
  const { pending, quarantined, ready, syncing, retry, accept, discard, forget } = useQueue(session, acknowledge, fail)
  const refresh = journal.refresh
  // Provider calls happen only after an explicit owner action in Refined Journal, never on load, capture or sync.
  const refinements = useRefinements(session.csrf, active, expire, refresh)
  const media = useMediaDelivery(session, fail, refresh)

  const entryId = route.kind === 'entry' ? route.id : undefined
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    setConfirmSignOut(false)
    setEntryError('')
    window.scrollTo(0, 0)
  }, [route.kind, entryId])

  const { day, today, zone, records, entry, status } = journal
  const view = 'view' in route ? route.view ?? 'original' : 'original'
  const journalRoute = route.kind === 'archive' ? { kind: 'archive' as const, day }
    : route.kind === 'entry' || route.kind === 'today' ? route : undefined
  const items = day ? dayItems(records ?? [], pending, day, zone, media.jobs) : []
  const dayText = items.map(item => journalContent(item, view).text).filter(Boolean).join('\n\n')
  const localDetail = entryId ? pending.find(row => row.memory.id === entryId) : undefined
  const queuedMedia = entryId ? media.jobs.find(job => job.id === entryId) : undefined
  const detail: TimelineItem | undefined = localDetail && (!entry || (!localDetail.blocked && matchesOriginal(entry, localDetail.memory)))
    ? { kind: 'local', row: localDetail } : queuedMedia && (!entry || matchesQueuedMedia(entry, queuedMedia))
      ? { kind: 'media', job: queuedMedia } : entry ? { kind: 'synced', record: entry } : undefined
  const detailTime = detail ? itemTime(detail) : ''
  if (entryId && Number.isFinite(Date.parse(detailTime))) lastEntryDay.current = { id: entryId, day: journalDay(detailTime, zone) }
  const detailDay = lastEntryDay.current?.id === entryId ? lastEntryDay.current?.day ?? today : today
  const entryMissing = route.kind === 'entry' && status === 'missing' && !detail
  useEffect(() => { if (entryMissing) back.current?.focus({ preventScroll: true }) }, [entryMissing])
  const upload = media.jobs.find(job => job.state === 'uploading')
  const progress = upload?.assets.find(asset => asset.state === 'uploading')
  const mediaStates = [...new Set(media.jobs.map(mediaStatusLabel))].join(' · ')
  const previousDay = day && day > '0001-01-01' ? shiftDay(day, -1) : undefined
  const nextDay = day && day < today ? shiftDay(day, 1) : undefined

  function retryAll() {
    setDeliveryError('')
    void retry()
    if (media.jobs.length) void media.transfer.retry().catch(fail)
    refresh()
  }

  function delivery(id: string) {
    const row = pending.find(item => item.memory.id === id)
    return row ? `Saved on this device · ${row.blocked ? 'Needs attention' : 'Pending'}` : 'Entry saved.'
  }

  async function remove(id: string) {
    if (!active()) return
    await deleteMemory(session.csrf, id)
    if (!active()) return
    setEntryError('')
    journal.removeRecord(id)
    refresh()
  }

  return <>
    <h1 ref={heading} tabIndex={-1}>{titles[route.kind]}</h1>
    {(pending.length > 0 || quarantined.length > 0 || media.jobs.length > 0 || deliveryError) && <div className="sync-note">
      <div>
        {pending.length > 0 && <p role="status">{pending.length} {pending.length === 1 ? 'entry' : 'entries'} saved on this device
          {pending.some(row => row.blocked) ? ' · Needs attention' : ' · Pending'}</p>}
        {quarantined.length > 0 && <p role="status">Unreadable copies from an earlier version are kept on this device.</p>}
        {media.jobs.length > 0 && <p role="status">{media.jobs.length} {media.jobs.length === 1 ? 'media entry queued' : 'media entries queued'} on this device · {mediaStates}</p>}
        {route.kind !== 'settings' && progress && <progress className="delivery-progress" aria-label="Current media upload" max={progress.total} value={progress.sent ?? undefined}/>}
        {deliveryError && <p role="alert">{deliveryError}</p>}
      </div>
      {route.kind !== 'settings' && <a className="control" href="#settings">Manage delivery</a>}
    </div>}

    <Capture visible={route.kind === 'capture'} save={accept} delivery={delivery} transfer={media.transfer} active={active}/>

    {journalRoute && <nav className="journal-views" aria-label="Journal view">
      <a className="control" href={journalLink(journalRoute, 'original')} aria-current={view === 'original' ? 'page' : undefined}>Original Timeline</a>
      <a className="control" href={journalLink(journalRoute, 'refined')} aria-current={view === 'refined' ? 'page' : undefined}>Refined Journal</a>
    </nav>}

    {day && <section aria-labelledby="journal-heading journal-date">
      <div className="section-head">
        <div><h2 id="journal-heading">{view === 'refined' ? 'Refined Journal' : 'Original Timeline'}</h2>
          <p id="journal-date" aria-live="polite"><time dateTime={day}>{dayLabel(day)}</time></p>
          <span>{zone}{journal.provisionalZone ? ' · provisional journal zone' : ''}</span></div>
        <button className="outlined" disabled={!online} onClick={refresh}>Refresh</button>
      </div>
      {route.kind === 'archive' && <div className="day-nav">
        <label className="day-pick">Journal day<input type="date" value={day} min="0001-01-01" max={today} required onChange={event => {
          const date = event.currentTarget.value
          if (calendarDay(date) && date <= today) location.hash = archiveLink(date, view)
        }}/></label>
        <a className="control outlined" href={archiveLink(previousDay ?? day, view)} aria-disabled={!previousDay || undefined}
          onClick={event => { if (!previousDay) event.preventDefault() }}>Previous day</a>
        <a className="control outlined" href={archiveLink(nextDay ?? day, view)} aria-disabled={!nextDay || undefined}
          onClick={event => { if (!nextDay) event.preventDefault() }}>Next day</a>
      </div>}
      {!online && <p role="status">{records ? 'Offline. Showing the last loaded copy of this day.' : 'Offline. Only entries pending on this device are available for this day.'}</p>}
      {online && status === 'loading' && <p role="status">Loading this day…</p>}
      {online && status === 'error' && <p role="alert">Could not load this day.{records ? ' Showing the last loaded copy.' : ' Select Refresh to try again.'}</p>}
      {online && status === 'ready' && records && !items.length && ready && media.ready && <div className="panel empty">
        <h3>Nothing captured on this day</h3>
      </div>}
      {items.length > 0 && <>
        <div className="day-actions">
          {view === 'refined' && records && <RefineDay key={day} records={items.flatMap(item => item.kind === 'synced' ? [item.record] : [])}
            zone={zone} refinements={refinements} online={online && status === 'ready'} active={active}/>}
          {dayText && <CopyText text={dayText} label="Copy day"/>}
        </div>
        <JournalCards items={items} zone={zone} access={playback} view={view}/>
      </>}
    </section>}

    {route.kind === 'entry' && <>
      <div className="section-head">
        <a ref={back} className="control outlined" href={detailDay === today ? journalLink({ kind: 'today' }, view) : archiveLink(detailDay, view)}>Back to journal</a>
        <button className="outlined" disabled={!online} onClick={refresh}>Refresh</button>
      </div>
      {!online && <p role="status">{entry ? 'Offline. Showing the last loaded copy of this entry.' : 'Offline. Reconnect to check the server for this entry.'}</p>}
      {online && status === 'loading' && <p role="status">Loading entry…</p>}
      {online && status === 'error' && <p role="alert">Could not load this entry.{entry ? ' Showing the last loaded copy.' : ' Select Refresh to try again.'}</p>}
      {online && entryMissing && <p role="status">This entry is no longer in your journal.</p>}
      {entryError && <p role="alert">{entryError}</p>}
      {detail && <EntryDetail key={route.id} item={detail} zone={zone} access={playback} view={view} refresh={refresh}
        canDelete={online && status === 'ready'} remove={remove} refinements={refinements} onError={cause => {
        if (!active()) return
        if (requiresLogin(cause)) expire()
        else { setEntryError(errorMessage(cause)); refresh() }
      }}/>}
    </>}

    {route.kind === 'settings' && <>
      <section aria-labelledby="delivery" className="panel settings-panel">
        <div className="settings-head"><h2 id="delivery">Delivery</h2>
          <button className="outlined" onClick={retryAll} disabled={!online || syncing}>{syncing ? 'Checking delivery…' : 'Retry sync'}</button></div>
        {ready && !pending.length && !quarantined.length && <p>No pending text entries on this device.</p>}
        {pending.map(row => <LocalEntry key={row.memory.id} row={row} zone={zone} syncing={syncing} discard={discard} onError={fail}/>)}
        {quarantined.map(item => <QuarantineEntry key={String(item.key)} item={item} forget={forget} onError={fail}/>)}
      </section>
      <MediaDelivery jobs={media.jobs} lastSynced={media.lastSynced} ready={media.ready} online={online} zone={zone} transfer={media.transfer}/>
      <section className="panel settings-panel" aria-labelledby="session"><h2 id="session">Owner session</h2>
        <button className="outlined" onClick={() => setConfirmSignOut(true)}>Sign out</button>
        {confirmSignOut && <ConfirmDialog title="Sign out of this workspace?" description="Pending entries stay on this device. Unsent drafts are cleared."
          confirm="Confirm sign out" cancel="Stay signed in" onConfirm={signOut} onCancel={() => setConfirmSignOut(false)}/>}
      </section>
      <details className="help"><summary>Installation and offline capture</summary>
        <p>Open Daymote online once on HTTPS or localhost and use your browser’s install option. On iPhone, use Safari’s Share menu and choose Add to Home Screen.</p>
        <p>Use Send to store an entry on this device until the server confirms it. A new tab or an expired session needs an online sign-in to the same workspace. Clearing site data removes pending entries.</p>
        {shellMessage && <p role="status">{shellMessage}</p>}
      </details>
    </>}
  </>
}
