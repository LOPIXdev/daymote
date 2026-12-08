import { HandRefresh } from '../Hand'
import type { ReactNode } from 'react'
import { itemId, journalContent, memoryOf, type TimelineItem } from '../day'
import { mediaStatusLabel } from '../MediaDelivery'
import { assetLabels, dayLabel, localTime, methods, sources } from '../memories'
import { entryLink, type JournalView } from '../navigation'
import { PrivateMedia } from '../PrivateMedia'
import { CopyText } from '../Timeline'
import type { PlaybackAccess } from '../usePlaybackAccess'
import { MONTHS, weekdayShort } from './calendar'
import { Cassette, FilmFrame, Polaroid } from './Frames'
import type { Mode } from './geometry'
import { measureLines } from './measure'
import type { Atom } from './pages'

export type Tone = 'ok' | 'wait' | 'warn'
export type AssetView = { id: string, kind: 'image' | 'audio' | 'video', node: (stamp: string) => ReactNode }
export type EntryView = {
  id: string, time: string, href?: string, where: string, tone: Tone, status: string, tag?: string,
  text: string, note: string | null, assets: AssetView[], fresh?: boolean,
}

function EntryHead({ entry }: { entry: EntryView }) {
  return <div className="head">
    {entry.href ? <a className="when" href={entry.href} aria-label={`Open entry from ${entry.time}`}>{entry.time}<i aria-hidden="true">↗</i></a>
      : <span className="when">{entry.time}</span>}
    <span className="where">{entry.where}</span>
    {entry.tag && <span className="tag">{entry.tag}</span>}
    <span className="stamp" data-tone={entry.tone} role="status">{entry.status}</span>
  </div>
}

export function entryAtoms(entry: EntryView, mode: Mode): Atom[] {
  const atoms: Atom[] = []
  const id = entry.id
  const text = entry.text.trim() ? entry.text : ''
  atoms.push({ key: id + ':head', lines: 1, keep: true, render: () => <EntryHead entry={entry}/> })
  const images = entry.assets.filter(asset => asset.kind === 'image')
  const others = entry.assets.filter(asset => asset.kind !== 'image')
  const fresh = entry.fresh ? ' fresh' : ''
  // One attachment with a short text sits beside it, like a snapshot with a caption written next to it.
  const sole = entry.assets.length === 1 ? entry.assets[0] : undefined
  // Phones use the compact variants of the same objects (about 80% size), so they take fewer lines and more memories share a page.
  const compact = mode === 'single'
  const lines = { image: compact ? 8 : 10, audio: compact ? 8 : 9, video: compact ? 8 : 10 }
  const soleLines = sole ? lines[sole.kind] : 0
  const narrow = compact ? 188 : sole?.kind === 'image' ? 290 : 250
  const beside = !!sole && !!text && (mode === 'spread' ? text.length <= 260 : sole.kind === 'image' && text.length <= 110)
    && measureLines('t-hand', text, narrow) <= soleLines
  if (beside && sole) {
    atoms.push({ key: id + ':row', lines: soleLines, render: () => <div className={'photo-row' + fresh} data-kind={sole.kind}>
      <p className="t-hand narrow">{text}</p>{sole.node(entry.time)}</div> })
  } else {
    if (text) atoms.push({ key: id + ':text', text, cls: 't-hand', render: ({ chunk, part }) => <p className={'t-hand' + (part ? ' continued' : '') + fresh}>{chunk}</p> })
    if (mode === 'spread') {
      for (let i = 0; i < images.length; i += 2) {
        const pair = images.slice(i, i + 2)
        atoms.push({ key: id + ':prints:' + pair[0].id, lines: 10, render: () => <div className={'prints' + (pair.length === 2 ? ' duo' : '') + fresh}>{pair.map(a => <div key={a.id}>{a.node(entry.time)}</div>)}</div> })
      }
    } else {
      for (const a of images) atoms.push({ key: id + ':print:' + a.id, lines: lines.image, render: () => <div className={'prints' + fresh}>{a.node(entry.time)}</div> })
    }
    for (const a of others) {
      atoms.push({ key: id + ':' + a.kind + ':' + a.id, lines: lines[a.kind], render: () => <div className={'reel-slot ' + a.kind + fresh}>{a.node(entry.time)}</div> })
    }
  }
  if (entry.note) {
    atoms.push({ key: id + ':note', text: entry.note, cls: 't-note', render: ({ chunk, part }) => <p className="t-note">{part === 0 && <b>note — </b>}{chunk}</p> })
  }
  const last = atoms[atoms.length - 1]
  last.gap = 1
  return atoms
}

function QueuedMedia({ kind, label, status }: { kind: 'image' | 'audio' | 'video', label: string, status: string }) {
  const seed = kind + label
  const note = <p className="queued" role="status">{status}</p>
  if (kind === 'image') return <Polaroid seed={seed} caption={label} state="queued"><div className="queued-print">{note}</div></Polaroid>
  if (kind === 'audio') return <Cassette seed={seed} label={label} sub="queued" state="queued">{note}</Cassette>
  return <FilmFrame seed={seed} label={label} state="queued"><div className="queued-film">{note}</div></FilmFrame>
}

/** Builds the presentation-only view of one timeline item. Playback and delivery states are unchanged. */
export function toEntry(item: TimelineItem, view: JournalView, zone: string, access: PlaybackAccess, freshFrom?: number): EntryView {
  const memory = memoryOf(item)
  const content = journalContent(item, view)
  const stamped = Number.isFinite(Date.parse(memory.captured_at))
  const time = stamped ? localTime(memory.captured_at, zone) : '—'
  const blocked = item.kind === 'local' && !!item.row.blocked
  const status = item.kind === 'media' ? mediaStatusLabel(item.job) : item.kind === 'local' ? (blocked ? 'Needs attention' : 'Pending')
    : item.record.assets.length ? 'In journal' : 'Synced'
  const tone: Tone = item.kind === 'synced' ? 'ok' : blocked || (item.kind === 'media' && ['retryable', 'auth_paused', 'blocked', 'cancelled'].includes(item.job.state)) ? 'warn' : 'wait'
  const rev = content.revision
  const tag = rev ? (rev.kind === 'accepted' ? 'Accepted AI proposal' : 'Manual revision') + ' · v' + rev.result_version : undefined
  const assets: AssetView[] = item.kind === 'synced'
    ? item.record.assets.map(asset => ({ id: asset.id, kind: asset.kind, node: stamp => <ul className="media-ul" aria-label={assetLabels[asset.kind]}>
      <PrivateMedia memoryId={item.record.id} asset={asset} access={access} detail={false}
        skin={{ caption: asset.kind === 'image' ? stamp : asset.kind === 'audio' ? 'Voice memory' : `Clip · ${stamp}` }} stamp={stamp}/></ul> }))
    : item.kind === 'media'
      ? item.job.memory.assets.map(asset => ({ id: asset.id, kind: asset.kind, node: () => <QueuedMedia kind={asset.kind} label={assetLabels[asset.kind]}
        status={mediaStatusLabel(item.job) + ' · ' + asset.display_filename}/> }))
      : []
  return {
    id: itemId(item), time, href: entryLink(itemId(item), view), where: `${sources[memory.source]} · ${methods[memory.capture_method]}`, tone, status, tag,
    text: content.text, note: content.note, assets, fresh: freshFrom !== undefined && stamped && Date.parse(memory.captured_at) >= freshFrom,
  }
}

function DayHeader({ day, zone, view, count, online, refresh, copy, provisional }: {
  day: string, zone: string, view: JournalView, count: number, online: boolean, refresh: () => void, copy: string, provisional: boolean,
}) {
  const [y, m, d] = day.split('-').map(Number)
  return <header className="day-head">
    <p className="t-caps"><span>{weekdayShort(day)} · {view === 'refined' ? 'Refined' : 'Original'}</span>
      <button className="mini-link hand-link" disabled={!online} onClick={refresh}><HandRefresh/><span>Refresh</span></button></p>
    <h2 className="t-title" id="journal-heading"><time dateTime={day} aria-label={dayLabel(day)}>{d} {MONTHS[m - 1]}</time></h2>
    <p className="meta"><span>{y} · {zone}{provisional ? ' (provisional)' : ''} · {count} {count === 1 ? 'memory' : 'memories'}</span>
      {copy && <CopyText text={copy} label="Copy day"/>}</p>
  </header>
}

export type JournalInput = {
  day: string, items: TimelineItem[], view: JournalView, zone: string, access: PlaybackAccess, mode: Mode, online: boolean,
  status: 'loading' | 'ready' | 'error' | 'missing', hasRecords: boolean, ready: boolean, mediaReady: boolean, refresh: () => void,
  copy: string, provisional: boolean, today: string, freshFrom?: number,
}

const say = (key: string, text: string, extra: Partial<Atom> = {}): Atom => ({
  key, text, cls: 't-note', ...extra, render: ({ chunk }) => <p className="t-note say" role={extra.keep ? 'alert' : 'status'}>{chunk}</p>,
})

/** All atoms of one day. The header is the first atom, then entries in the order they happened. */
export function journalAtoms(input: JournalInput): Atom[] {
  const { day, items, view, zone, access, mode, online, status } = input
  const atoms: Atom[] = [{
    key: 'day:' + day, lines: mode === 'single' ? 6 : 5, render: () => <DayHeader day={day} zone={zone} view={view} count={items.length} online={online}
      refresh={input.refresh} copy={input.copy} provisional={input.provisional}/>,
  }]
  if (!online) atoms.push(say('say:offline', input.hasRecords ? 'Offline. Showing the last loaded copy of this day.' : 'Offline. Only entries pending on this device are available for this day.', { gap: 1 }))
  if (online && status === 'loading') atoms.push(say('say:loading', 'Loading this day…', { gap: 1 }))
  if (online && status === 'error') atoms.push(say('say:error', `Could not load this day.${input.hasRecords ? ' Showing the last loaded copy.' : ' Select Refresh to try again.'}`, { gap: 1 }))
  if (online && status === 'ready' && input.hasRecords && !items.length && input.ready && input.mediaReady) {
    atoms.push({ key: 'empty', lines: 6, render: () => <div className="empty-day">
      <p className="t-hand">Nothing captured on this day</p>
      {input.day === input.today ? <p className="t-note">A blank page, waiting. Write, record or add a photo from the tray below.</p>
        : <p className="t-note">A quiet day. Nothing was filed here.</p>}</div> })
  }
  for (const item of items) atoms.push(...entryAtoms(toEntry(item, view, zone, access, input.freshFrom), mode))
  return atoms
}

