import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { errorMessage, requiresLogin } from './api'
import { Capture } from './Capture'
import { ConfirmDialog } from './ConfirmDialog'
import { dayItems, itemTime, journalContent, matchesQueuedMedia, type TimelineItem } from './day'
import { Archive } from './diary/Archive'
import { dayNumber, monthColor, monthKey, shortDate } from './diary/calendar'
import { chooseMode, fitScale } from './diary/geometry'
import { aboutAtoms, howToAtoms } from './diary/Intro'
import { journalAtoms } from './diary/Journal'
import { useElementSize, useMediaQuery } from './diary/motion'
import { Notebook, type Retreat } from './diary/Notebook'
import { useBook, type Atom } from './diary/pages'
import { sampleAtoms } from './diary/Sample'
import { Tray } from './diary/Tray'
import { useArchive } from './diary/useArchive'
import { Brand } from './Icon'
import { HandArrow, HandRefresh } from './Hand'
import { MediaDelivery } from './MediaDelivery'
import { journalDay, matchesOriginal, shiftDay, type MemoryRecord } from './memories'
import {
  archiveLink, journalLink, sectionLink, type CaptureTool, type CoverSection, type JournalView, type Route,
} from './navigation'
import { deleteMemory, listDay } from './records'
import { RefineDay } from './Refine'
import { readSession, type Session } from './session'
import { EntryDetail, LocalEntry, QuarantineEntry } from './Timeline'
import { useJournal } from './useJournal'
import { useMediaDelivery } from './useMediaDelivery'
import { usePlaybackAccess } from './usePlaybackAccess'
import { useQueue } from './useQueue'
import { useRefinements } from './useRefinements'

type Props = { route: Route, session: Session, online: boolean, expire: () => void, signOut: () => void, shellMessage: string }
type Target = { kind: 'cover' } | { kind: CoverSection } | { kind: 'day', day: string }
/** A greeting and date for the closed cover, in the journal's time zone. */
function greeting(zone: string) {
  const now = new Date()
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(now))
  const date = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long' }).format(now)
  return { line: hour < 5 ? 'Still up?' : hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.', date }
}

const titles = { cover: 'Daymote diary', about: 'About Daymote', howto: 'How to use Daymote', sample: 'Sample diary', today: 'Today', archive: 'Archive',
  capture: 'Quick capture', entry: 'Entry detail', settings: 'Settings' }
const sectionOrder: Record<CoverSection, number> = { about: -3, howto: -2, sample: -1 }
const sectionColor: Record<CoverSection, string> = { about: '#e9a23b', howto: '#e0605a', sample: '#7a5aa6' }
const sectionLabel: Record<CoverSection, string> = { about: 'About', howto: 'How to use', sample: 'Sample diary' }
const sectionAfter: Partial<Record<CoverSection, CoverSection>> = { about: 'howto', howto: 'sample' }
const sectionBefore: Partial<Record<CoverSection, CoverSection>> = { howto: 'about', sample: 'howto' }

/** Keeps a surface mounted for a moment after it closes, so it can slide away instead of vanishing. */
function useLinger(open: boolean, ms: number) {
  const [shown, setShown] = useState(open)
  useEffect(() => {
    if (open) { setShown(true); return }
    const timer = window.setTimeout(() => setShown(false), ms)
    return () => clearTimeout(timer)
  }, [open, ms])
  return open || shown
}

/** The day behind a panel (capture, settings, entry) so the retreated notebook never shows stale or missing pages. */
function useBackdrop(session: Session, online: boolean, day: string | undefined, active: () => boolean) {
  const [state, setState] = useState<{ day: string, records: MemoryRecord[] }>()
  useEffect(() => {
    if (!day || !online) return
    const controller = new AbortController()
    listDay(session.csrf, day, controller.signal).then(page => {
      if (!controller.signal.aborted && active()) setState({ day, records: page.items })
    }).catch(() => undefined)
    return () => controller.abort()
  }, [active, day, online, session.csrf])
  return state && state.day === day ? state.records : undefined
}

export function Workspace({ route, session, online, expire, signOut, shellMessage }: Props) {
  const [deliveryError, setDeliveryError] = useState('')
  const [entryError, setEntryError] = useState('')
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const narrow = useMediaQuery('(max-width: 860px)')
  const drawerOpen = archiveOpen && narrow
  const toggle = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const drawerClose = useCallback(() => { restoreFocus.current = true; setArchiveOpen(false) }, [])
  useEffect(() => {
    if (drawerOpen || !restoreFocus.current) return
    restoreFocus.current = false
    toggle.current?.focus({ preventScroll: true })
  }, [drawerOpen])
  useEffect(() => {
    if (!drawerOpen) return
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') drawerClose() }
    window.addEventListener('keydown', key)
    const raf = requestAnimationFrame(() => document.querySelector<HTMLElement>('.archive-close')?.focus({ preventScroll: true }))
    return () => { window.removeEventListener('keydown', key); cancelAnimationFrame(raf) }
  }, [drawerOpen, drawerClose])
  const [nudge, setNudge] = useState(0)
  const [swap, setSwap] = useState('')
  const [fly, setFly] = useState<{ id: number, rect: DOMRect, text: string, color: string } | null>(null)
  const [draftDirty, setDraftDirty] = useState(false)
  const [freshFrom, setFreshFrom] = useState<number | undefined>()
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
  const archive = useArchive(session, online, active, expire)

  const entryId = route.kind === 'entry' ? route.id : undefined
  const panel = route.kind === 'capture' || route.kind === 'settings' || route.kind === 'entry'
  const lastView = useRef<JournalView>('original')
  // A journal address without a view is the original timeline. Panels and the cover keep the view they came from.
  const view: JournalView = route.kind === 'today' || route.kind === 'archive' || route.kind === 'entry' ? route.view ?? 'original' : lastView.current
  if (route.kind === 'today' || route.kind === 'archive' || route.kind === 'entry') lastView.current = view
  const shownView = useRef(view)
  useEffect(() => {
    if (shownView.current === view) return
    shownView.current = view
    setSwap(value => value === 'a' ? 'b' : 'a')
  }, [view])

  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    setConfirmSignOut(false)
    setEntryError('')
  }, [route.kind, entryId])
  // An unfinished draft must survive navigation inside the app, and the browser must warn before it is lost.
  useEffect(() => {
    if (!draftDirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [draftDirty])
  useEffect(() => {
    if (freshFrom === undefined) return
    const timer = window.setTimeout(() => setFreshFrom(undefined), 9000)
    return () => clearTimeout(timer)
  }, [freshFrom])

  const { today, zone } = journal
  const live: Target | undefined = route.kind === 'cover' ? { kind: 'cover' }
    : route.kind === 'about' || route.kind === 'howto' || route.kind === 'sample' ? { kind: route.kind }
      : (route.kind === 'today' || route.kind === 'archive') && journal.day ? { kind: 'day', day: journal.day } : undefined
  const lastTarget = useRef<Target>({ kind: 'cover' })
  if (live) lastTarget.current = live
  const target: Target = live ?? lastTarget.current
  const day = target.kind === 'day' ? target.day : undefined
  const backdrop = useBackdrop(session, online, panel ? day : undefined, active)
  const records = live ? journal.records : backdrop
  const items = day ? dayItems(records ?? [], pending, day, zone, media.jobs) : []

  // Entry detail (the loose sheet) reuses the established detail logic unchanged.
  const localDetail = entryId ? pending.find(row => row.memory.id === entryId) : undefined
  const queuedMedia = entryId ? media.jobs.find(job => job.id === entryId) : undefined
  const entry = journal.entry
  const detail: TimelineItem | undefined = localDetail && (!entry || (!localDetail.blocked && matchesOriginal(entry, localDetail.memory)))
    ? { kind: 'local', row: localDetail } : queuedMedia && (!entry || matchesQueuedMedia(entry, queuedMedia))
      ? { kind: 'media', job: queuedMedia } : entry ? { kind: 'synced', record: entry } : undefined
  const detailTime = detail ? itemTime(detail) : ''
  if (entryId && Number.isFinite(Date.parse(detailTime))) lastEntryDay.current = { id: entryId, day: journalDay(detailTime, zone) }
  const detailDay = lastEntryDay.current?.id === entryId ? lastEntryDay.current?.day ?? today : today
  const entryMissing = route.kind === 'entry' && journal.status === 'missing' && !detail
  useEffect(() => { if (entryMissing) back.current?.focus({ preventScroll: true }) }, [entryMissing])

  const upload = media.jobs.find(job => job.state === 'uploading')
  const progress = upload?.assets.find(asset => asset.state === 'uploading')
  const mediaStates = [...new Set(media.jobs.map(job => job.state))].join(' · ')

  // ----- the notebook -----
  const [setStage, stage] = useElementSize<HTMLDivElement>()
  const measured = stage.w > 0 && stage.h > 0
  const mode = measured ? chooseMode(stage.w, stage.h) : 'spread'
  const scale = measured ? fitScale(mode, stage.w, stage.h) : 0.5
  const dayText = items.map(item => dayTextOf(item, view)).filter(Boolean).join('\n\n')
  const atoms: Atom[] = target.kind === 'about' ? aboutAtoms(mode) : target.kind === 'howto' ? howToAtoms(mode)
    : target.kind === 'sample' ? sampleAtoms(mode)
      : target.kind === 'day' ? journalAtoms({
        day: target.day, items, view, zone, access: playback, mode, online, status: live ? journal.status : 'ready', hasRecords: !!records,
        ready, mediaReady: media.ready, refresh, copy: dayText, provisional: journal.provisionalZone, today, freshFrom,
      }) : []
  const book = useBook(atoms, mode)
  const chapter = target.kind === 'day' ? 'day:' + target.day : target.kind
  const order = target.kind === 'day' ? dayNumber(target.day) : target.kind === 'cover' ? -10 : sectionOrder[target.kind]
  const perView = mode === 'spread' ? 2 : 1
  const [position, setPosition] = useState({ chapter: '', index: 0 })
  const arrival = useRef<'start' | 'end'>('start')
  const lastIndex = mode === 'spread' ? Math.max(0, book.pageCount - 1) & ~1 : Math.max(0, book.pageCount - 1)
  const rawIndex = position.chapter === chapter ? position.index : 0
  const index = Math.min(mode === 'spread' ? rawIndex & ~1 : rawIndex, lastIndex)
  const settled = target.kind !== 'day' || (live ? journal.status === 'ready' && !!journal.records : true)
  useLayoutEffect(() => {
    if (arrival.current === 'end' && book.ready && settled && chapter !== 'cover') {
      arrival.current = 'start'
      setPosition({ chapter, index: lastIndex })
    }
  }, [chapter, book.ready, settled, lastIndex])

  const hasPrevPage = index > 0
  const hasNextPage = index + perView < book.pageCount
  const previousDay = day && day > '0001-01-01' ? shiftDay(day, -1) : undefined
  const nextDay = day && day < today ? shiftDay(day, 1) : undefined
  const dayLink = (value: string) => value === today ? journalLink({ kind: 'today' }, view) : archiveLink(value, view)
  function next() {
    if (hasNextPage) { setPosition({ chapter, index: index + perView }); return }
    arrival.current = 'start'
    if (target.kind === 'day' && nextDay) location.hash = dayLink(nextDay)
    else if (target.kind === 'about' || target.kind === 'howto') location.hash = sectionLink(sectionAfter[target.kind]!)
  }
  function prev() {
    if (hasPrevPage) { setPosition({ chapter, index: Math.max(0, index - perView) }); return }
    arrival.current = 'end'
    if (target.kind === 'day' && previousDay) location.hash = dayLink(previousDay)
    else if (target.kind === 'howto' || target.kind === 'sample') location.hash = sectionLink(sectionBefore[target.kind]!)
    else arrival.current = 'start'
  }
  const canNext = hasNextPage || (target.kind === 'day' ? !!nextDay : target.kind === 'about' || target.kind === 'howto')
  const canPrev = hasPrevPage || (target.kind === 'day' ? !!previousDay : target.kind === 'howto' || target.kind === 'sample')
  const turnRef = useRef({ next, prev })
  turnRef.current = { next, prev }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      const el = event.target as HTMLElement | null
      if (el?.closest('input, textarea, select, audio, video, [contenteditable], dialog, summary')) return
      if (document.querySelector('dialog[open]') || window.getSelection()?.toString()) return
      if (!document.querySelector('.book-wrap[data-retreat="none"][data-state="open"]')) return
      if (event.key === 'ArrowRight') turnRef.current.next(); else turnRef.current.prev()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const retreat: Retreat = route.kind === 'capture' ? 'capture' : panel ? 'panel' : 'none'
  const pages = book.pages
  const journalRoute = target.kind === 'day' ? (route.kind === 'archive' || route.kind === 'entry' || target.day !== today
    ? { kind: 'archive' as const, day: target.day } : { kind: 'today' as const }) : undefined
  const bookmark = target.kind === 'day' ? { text: shortDate(target.day), color: monthColor(monthKey(target.day)), token: target.day }
    : target.kind === 'cover' ? null : { text: sectionLabel[target.kind], color: sectionColor[target.kind], token: target.kind }

  function openToday() { location.hash = journalLink({ kind: 'today' }, view) }
  function pick(picked: string, origin: HTMLElement) {
    setArchiveOpen(false)
    if (target.kind === 'day' && target.day === picked && !panel) return
    arrival.current = 'start'
    setNudge(value => value + 1)
    setFly({ id: Date.now(), rect: origin.getBoundingClientRect(), text: shortDate(picked), color: monthColor(monthKey(picked)) })
    location.hash = dayLink(picked)
  }
  const captureDone = useCallback(() => {
    setFreshFrom(Date.now() - 1500)
    arrival.current = 'end'
    location.hash = journalLink({ kind: 'today' }, 'original')
  }, [])
  const closeHref = target.kind === 'day' ? dayLink(target.day) : target.kind === 'cover' ? '#cover' : sectionLink(target.kind)
  const captureTool: CaptureTool = route.kind === 'capture' ? route.tool ?? 'write' : 'write'
  const captureShown = useLinger(route.kind === 'capture', 520)
  const sheetShown = useLinger(route.kind === 'settings' || route.kind === 'entry', 420)
  const sheetKind = route.kind === 'settings' ? 'settings' : route.kind === 'entry' ? 'entry' : undefined
  const lastSheet = useRef<'settings' | 'entry'>('settings')
  if (sheetKind) lastSheet.current = sheetKind

  // Archive month data follows the diary: a month that was opened is read again when its entries change.
  const refreshMonth = archive.refresh
  const currentMonth = monthKey(today)
  const recordsStamp = journal.records?.length ?? -1
  const isLive = live !== undefined
  useEffect(() => { if (day && isLive && journal.status === 'ready') refreshMonth(monthKey(day)) }, [recordsStamp, day, isLive, journal.status, refreshMonth])
  useEffect(() => { if (pending.length === 0 && media.jobs.length === 0) refreshMonth(currentMonth) }, [pending.length, media.jobs.length, refreshMonth, currentMonth])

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

  const cover = <nav className="cover-labels" aria-label="Introduction">
    <a className="cover-label" data-n="1" href={sectionLink('about')}><span>About</span></a>
    <a className="cover-label" data-n="2" href={sectionLink('howto')}><span>How to use</span></a>
    <a className="cover-label" data-n="3" href={sectionLink('sample')}><span>Sample diary</span></a>
  </nav>
  const hello = greeting(zone)
  const coverHint = <div className="open-me" aria-hidden="true"><span><b>{hello.line}</b><small>{hello.date}</small><em>psst… open me</em></span>
    <svg viewBox="0 0 120 60" width="110" height="55" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M112 8C86 4 52 12 26 40"/><path d="M24 26c0 8 1 12 2 16 6-1 12-3 17-5"/></svg></div>

  const sideTabs = journalRoute ? <>
    <a className="ribbon original" href={journalLink(journalRoute, 'original')} aria-current={view === 'original' ? 'page' : undefined} aria-label="Original Timeline"><span>Original</span></a>
    <a className="ribbon refined" href={journalLink(journalRoute, 'refined')} aria-current={view === 'refined' ? 'page' : undefined} aria-label="Refined Journal"><span>Refined</span></a>
  </> : null
  const refineItems = items.flatMap(item => item.kind === 'synced' ? [item.record] : [])

  return <main className="desk" data-route={route.kind} data-mode={mode} data-archive={archiveOpen || undefined}>
    <h1 ref={heading} tabIndex={-1} className="visually-hidden">{titles[route.kind]}</h1>

    <a className="brand" href="#cover" inert={drawerOpen} aria-label="Daymote. Close the diary and return to the cover" title="Close the diary">
      <Brand/>
    </a>
    <div className="desk-tools" inert={drawerOpen}>
      <span className={'connection ' + (online ? '' : 'offline')} role="status">{online ? 'Online' : 'Offline'}</span>
      {target.kind !== 'cover' && !panel && <a className="tool-link hand-link" href="#cover"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="6" y="3" width="12" height="18" rx="2"/><path d="M6 15h12"/></svg>Close diary</a>}
      <a className="tool-link hand-link" href="#settings" aria-current={route.kind === 'settings' ? 'page' : undefined}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg>Settings</a>
    </div>

    <button ref={toggle} className="archive-toggle" aria-expanded={archiveOpen} inert={drawerOpen} onClick={() => setArchiveOpen(value => !value)}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg><span>Archive</span></button>
    <Archive className={archiveOpen ? 'open' : ''} drawer={narrow} onClose={drawerClose} today={today} selected={target.kind === 'day' ? target.day : undefined} zone={zone}
      months={archive.months} ensure={archive.ensure} retry={archive.retry} online={online} onPick={pick}/>
    <button className="archive-scrim" data-open={drawerOpen || undefined} tabIndex={-1} aria-hidden="true" onClick={drawerClose}/>

    {(pending.length > 0 || quarantined.length > 0 || media.jobs.length > 0 || deliveryError) && <aside className="sync-slip" aria-label="Delivery" inert={drawerOpen}>
      <div>
        {pending.length > 0 && <p role="status">{pending.length} {pending.length === 1 ? 'entry' : 'entries'} saved on this device
          {pending.some(row => row.blocked) ? ' · Needs attention' : ' · Pending'}</p>}
        {quarantined.length > 0 && <p role="status">Unreadable copies from an earlier version are kept on this device.</p>}
        {media.jobs.length > 0 && <p role="status">{media.jobs.length} {media.jobs.length === 1 ? 'media entry queued' : 'media entries queued'} on this device · {mediaStates}</p>}
        {route.kind !== 'settings' && progress && <progress className="delivery-progress" aria-label="Current media upload" max={progress.total} value={progress.sent ?? undefined}/>}
        {deliveryError && <p role="alert">{deliveryError}</p>}
      </div>
      {route.kind !== 'settings' && <a className="mini-link hand-link" href="#settings">Manage delivery</a>}
    </aside>}

    <section className="stage" aria-label="Diary desk" inert={drawerOpen}>
      <div className="stage-inner" ref={setStage}>
        {measured && <Notebook state={target.kind === 'cover' ? 'closed' : 'open'} layout={mode} scale={scale} chapter={chapter} order={order}
          index={index} pages={pages} cover={cover} coverHint={coverHint} onOpen={openToday} label="Daymote diary" bookmark={bookmark}
          sideTabs={sideTabs} retreat={retreat} nudge={nudge} swap={swap} folioStart={1}
          onPrev={canPrev ? prev : undefined} onNext={canNext ? next : undefined}
          prevLabel={hasPrevPage ? 'back' : target.kind === 'day' ? 'earlier day' : 'back'} nextLabel={hasNextPage ? 'next' : target.kind === 'day' ? 'later day' : 'next'}
          endNote={<p className="t-note end">· end of the pages ·</p>}/>}
        {measured && target.kind !== 'cover' && !panel && <p className="pager" aria-live="polite">
          {book.pageCount > 1 ? `${mode === 'spread' ? `pages ${index + 1}–${Math.min(index + 2, book.pageCount)}` : `page ${index + 1}`} of ${book.pageCount}` : ''}</p>}
      </div>

      {view === 'refined' && target.kind === 'day' && !panel && records && <div className="refine-slot">
        <RefineDay key={target.day} records={refineItems} zone={zone} refinements={refinements} online={online && journal.status === 'ready'} active={active}/>
      </div>}

      <div className="capture-sheet" data-open={route.kind === 'capture' || undefined} inert={route.kind !== 'capture'}>
        <Capture tool={captureTool} visible={captureShown} save={accept} delivery={delivery} transfer={media.transfer} active={active}
          onSaved={captureDone} onDirty={setDraftDirty} closeHref={closeHref}/>
      </div>

      {sheetShown && <section className="loose-sheet" data-kind={lastSheet.current} data-open={sheetKind ? true : undefined} inert={!sheetKind}
        aria-label={lastSheet.current === 'entry' ? 'Entry detail' : 'Settings'}>
        {lastSheet.current === 'entry' && <>
          <div className="sheet-bar">
            <a ref={back} className="sheet-close hand-link" href={detailDay === today ? journalLink({ kind: 'today' }, view) : archiveLink(detailDay, view)}><HandArrow/><span>Back to journal</span></a>
            <button className="mini-link hand-link" disabled={!online} onClick={refresh}><HandRefresh/><span>Refresh</span></button>
          </div>
          {!online && <p role="status">{entry ? 'Offline. Showing the last loaded copy of this entry.' : 'Offline. Reconnect to check the server for this entry.'}</p>}
          {online && journal.status === 'loading' && <p role="status">Loading entry…</p>}
          {online && journal.status === 'error' && <p role="alert">Could not load this entry.{entry ? ' Showing the last loaded copy.' : ' Select Refresh to try again.'}</p>}
          {online && entryMissing && <p role="status">This entry is no longer in your journal.</p>}
          {entryError && <p role="alert">{entryError}</p>}
          {detail && entryId && <EntryDetail key={entryId} item={detail} zone={zone} access={playback} view={view} refresh={refresh}
            canDelete={online && journal.status === 'ready'} remove={remove} refinements={refinements} onError={cause => {
            if (!active()) return
            if (requiresLogin(cause)) expire()
            else { setEntryError(errorMessage(cause)); refresh() }
          }}/>}
        </>}
        {lastSheet.current === 'settings' && <>
          <div className="sheet-bar"><h2>Settings</h2><a className="sheet-close hand-link" href={closeHref}><HandArrow/><span>Back to the diary</span></a></div>
          <section aria-labelledby="delivery" className="settings-block">
            <div className="settings-head"><h3 id="delivery">Delivery</h3>
              <button className="outlined" onClick={retryAll} disabled={!online || syncing}>{syncing ? 'Checking delivery…' : 'Retry sync'}</button></div>
            {ready && !pending.length && !quarantined.length && <p>No pending text entries on this device.</p>}
            {pending.map(row => <LocalEntry key={row.memory.id} row={row} zone={zone} syncing={syncing} discard={discard} onError={fail}/>)}
            {quarantined.map(item => <QuarantineEntry key={String(item.key)} item={item} forget={forget} onError={fail}/>)}
          </section>
          <MediaDelivery jobs={media.jobs} lastSynced={media.lastSynced} ready={media.ready} online={online} zone={zone} transfer={media.transfer}/>
          <section className="settings-block" aria-labelledby="session"><h3 id="session">Owner session</h3>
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
      </section>}
    </section>

    {route.kind !== 'capture' && <Tray current={undefined} inert={drawerOpen}/>}
    {fly && <FlyTab key={fly.id} fly={fly} scale={scale} onDone={() => setFly(null)}/>}
  </main>
}

const dayTextOf = (item: TimelineItem, view: JournalView) => journalContent(item, view).text

/** A paper tab flies from the chosen archive slip to the bookmark of the diary, joining cause and effect. */
function FlyTab({ fly, scale, onDone }: { fly: { rect: DOMRect, text: string, color: string }, scale: number, onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = ref.current
    const book = document.querySelector('.book')
    if (!node || !book || matchMedia('(prefers-reduced-motion: reduce)').matches) { onDone(); return }
    const to = book.getBoundingClientRect()
    const dx = to.left + scale * 130 - fly.rect.left
    const dy = to.top - scale * 6 - fly.rect.top
    const animation = node.animate([
      { transform: 'translate(0, 0) rotate(0deg)', offset: 0 },
      { transform: `translate(${dx * 0.3}px, ${dy * 0.3 - 18}px) rotate(-6deg)`, offset: 0.35 },
      { transform: `translate(${dx}px, ${dy}px) rotate(1.5deg) scale(1.05)`, opacity: 1, offset: 0.9 },
      { transform: `translate(${dx}px, ${dy}px) rotate(0deg)`, opacity: 0, offset: 1 },
    ], { duration: 640, easing: 'cubic-bezier(.3,.1,.2,1)', fill: 'forwards' })
    animation.onfinish = onDone
    animation.oncancel = onDone
    return () => animation.cancel()
  }, [])
  const style = { left: fly.rect.left, top: fly.rect.top, width: fly.rect.width, height: Math.max(34, fly.rect.height), '--tab': fly.color } as CSSProperties
  return <div className="fly-tab" ref={ref} style={style} aria-hidden="true">{fly.text}</div>
}

