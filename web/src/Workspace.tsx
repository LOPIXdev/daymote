import { useCallback, useEffect, useRef, useState } from 'react'
import type { Scratch, View } from './App'
import { ApiError, errorMessage, requiresLogin } from './api'
import { DEFAULT_JOURNAL_ZONE, chronological, dayLabel, journalDay, localTime, shiftDay, type MemoryRecord } from './memories'
import { deleteMemory, listDay, reviseMemory } from './records'
import { Composer } from './Composer'
import { CopyText, LocalEntry, QuarantineEntry, Timeline } from './Timeline'
import { archiveStatus, dayItems, itemId, itemText, itemTime, type TimelineItem } from './day'
import { Icon } from './Icon'
import { readSession, type Session } from './session'
import { useQueue } from './useQueue'
import { MediaTransfer } from './mediaTransfer'

type Props = { view: View, session: Session, scratch: Scratch, online: boolean, expire: () => void, goTimeline: () => void }
export function Workspace({ view, session, scratch, online, expire, goTimeline }: Props) {
  const [zone, setZone] = useState(DEFAULT_JOURNAL_ZONE)
  const [day, setDay] = useState(() => journalDay(new Date(), DEFAULT_JOURNAL_ZONE))
  const [records, setRecords] = useState<MemoryRecord[]>([])
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [listError, setListError] = useState('')
  const [actionError, setActionError] = useState('')
  const version = useRef(0)
  const current = useCallback(() => readSession()?.generation === session.generation, [session])
  const fail = useCallback((cause: unknown) => {
    if (!current()) return
    if (requiresLogin(cause)) expire()
    else setActionError(errorMessage(cause))
  }, [current, expire])
  const refresh = useCallback(async () => {
    const run = ++version.current
    if (!navigator.onLine || !current()) return
    setListState('loading')
    try {
      const page = await listDay(session.csrf, day)
      if (run !== version.current || !current()) return
      if (page.zone !== zone) {
        // The server's journal zone defines day boundaries. Re-anchor "today" if it differs from the default.
        setZone(page.zone)
        if (day === journalDay(new Date(), zone)) { setDay(journalDay(new Date(), page.zone)); return }
      }
      setRecords(page.items)
      setListState('ready')
      setListError('')
    } catch (cause) {
      if (run === version.current && current()) {
        setListState('error')
        if (requiresLogin(cause)) expire()
        else setListError('Could not load this day from the server.')
      }
    }
  }, [current, expire, session, day, zone])
  useEffect(() => {
    void refresh()
    const resume = () => { if (!document.hidden) void refresh() }
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pageshow', resume)
    window.addEventListener('focus', resume)
    return () => {
      version.current++
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('focus', resume)
    }
  }, [refresh, view, online])
  const upsert = useCallback((record: MemoryRecord) => {
    setRecords(rows => journalDay(record.captured_at, zone) === day
      ? [...rows.filter(other => other.id !== record.id), record] : rows.filter(other => other.id !== record.id))
    setActionError('')
    void refresh()
  }, [refresh, zone, day])
  const { pending, quarantined, ready, syncing, retry, accept, discard, forget } = useQueue(session, upsert, fail)
  const mediaCallbacks = useRef({ fail, refresh })
  mediaCallbacks.current = { fail, refresh }
  const mediaTransfer = useRef<MediaTransfer | null>(null)
  useEffect(() => {
    const transport = new MediaTransfer(session, error => mediaCallbacks.current.fail(error), () => { void mediaCallbacks.current.refresh() })
    mediaTransfer.current = transport
    const stop = transport.start()
    return () => { mediaTransfer.current = null; stop() }
  }, [session])
  const items = dayItems(records, pending, day, zone)
  const elsewhere = chronological(pending.filter(row => journalDay(row.memory.captured_at, zone) !== day),
    row => row.memory.captured_at, row => row.memory.id)
  const latest = chronological<TimelineItem>([...items, ...elsewhere.map(row => ({ kind: 'local' as const, row }))], itemTime, itemId).at(-1)
  const today = journalDay(new Date(), zone)
  function retryAll() {
    setActionError('')
    void retry()
    void mediaTransfer.current?.retry().catch(fail)
    void refresh()
  }
  return <>
    <div hidden={view !== 'Capture'}><Composer save={accept} scratch={scratch}/></div>
    {(!online || pending.length > 0 || quarantined.length > 0 || listError || actionError) && <div className="sync-note">
      <div>{!online && <p>Offline · You can still save a thought. Server edits and deletes need a connection.</p>}
        {pending.length > 0 && <p role="status">{pending.length} {pending.length === 1 ? 'entry' : 'entries'} saved on this device{pending.some(row => row.blocked) ? ' · Check the timeline for delivery issues.' : ' · Pending'}</p>}
        {quarantined.length > 0 && <p role="status">{quarantined.length} unreadable earlier {quarantined.length === 1 ? 'entry is' : 'entries are'} kept on this device.</p>}
        {(actionError || listError) && <p role="alert">{[actionError, listError].filter(Boolean).join(' ')}</p>}</div>
      {online && <button onClick={retryAll} disabled={syncing}>{syncing ? 'Syncing…' : 'Retry sync'}</button>}
    </div>}
    {view === 'Capture' && <div className="section-head"><h2>Latest entry</h2><button onClick={goTimeline}>Open timeline <Icon name="arrow"/></button></div>}
    {view === 'Capture' && latest && <article className="panel latest"><time dateTime={itemTime(latest)}>{localTime(itemTime(latest), zone)} · {zone}</time>
      <span className="latest-state">{latest.kind === 'local' ? latest.row.blocked ? 'Needs attention' : 'Pending' : archiveStatus(latest.record)}</span><p className="drop-text">{itemText(latest)}</p></article>}
    <div hidden={view !== 'Timeline'}>
      <div className="section-head day-nav">
        <button onClick={() => setDay(shiftDay(day, -1))}>Previous day</button>
        <h2 aria-live="polite">{dayLabel(day)}</h2>
        <button onClick={() => setDay(today)} disabled={day === today}>Today</button>
        <button onClick={() => setDay(shiftDay(day, 1))} disabled={day >= today}>Next day</button>
        <label className="day-pick">Journal day<input type="date" value={day} max={today} required
          onChange={e => { if (/^\d{4}-\d\d-\d\d$/.test(e.target.value) && e.target.value <= today) setDay(e.target.value) }}/></label>
      </div>
      {online && listState === 'loading' && <p role="status">Loading this day…</p>}
      {items.length > 0 && <div className="section-head"><span>{items.length} {items.length === 1 ? 'entry' : 'entries'} · {zone} time</span>
        <CopyText text={items.map(itemText).join('\n\n')} label="Copy day"/></div>}
      {online && listState === 'ready' && ready && !items.length && <section className="panel empty"><span className="icon-tile"><Icon name="inbox"/></span><div><h2>Nothing captured on this day</h2><p>Saved thoughts appear here in capture order.</p></div></section>}
      {!online && ready && !items.length && <p>No pending entries for this day on this device. Reconnect to load the server timeline.</p>}
      {items.length > 0 && <Timeline items={items} zone={zone} edits={scratch.edits} connected={online && listState !== 'error'} discard={discard} onError={fail} edit={async (item, text) => {
        const prior = scratch.revisions.get(item.id)
        // Reuse the revision ID only for an identical retry, so a lost reply can be confirmed by reading it back.
        const revisionId = prior && prior.text === text && prior.version === item.version ? prior.id : crypto.randomUUID()
        scratch.revisions.set(item.id, { id: revisionId, text, version: item.version })
        try {
          upsert(await reviseMemory(session.csrf, item, text, revisionId))
          scratch.revisions.delete(item.id)
        } catch (cause) {
          if (cause instanceof ApiError && cause.detail === 'revision_conflict') { scratch.revisions.delete(item.id); void refresh() }
          throw cause
        }
      }} remove={async item => {
        await deleteMemory(session.csrf, item.id)
        setRecords(rows => rows.filter(other => other.id !== item.id))
        void refresh()
      }}/>}
      {elsewhere.length > 0 && <section className="panel cluster" aria-label="Pending from other days"><h2>Saved on this device from other days</h2>
        {elsewhere.map(row => <LocalEntry key={row.memory.id} row={row} zone={zone} discard={discard} onError={fail}/>)}</section>}
      {quarantined.length > 0 && <section className="panel cluster" aria-label="Unreadable local entries">
        {quarantined.map(item => <QuarantineEntry key={String(item.key)} item={item} forget={forget} onError={fail}/>)}</section>}
    </div>
  </>
}
