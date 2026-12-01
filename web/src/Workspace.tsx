import { useCallback, useEffect, useRef, useState } from 'react'
import type { Scratch, View } from './App'
import { errorMessage, requiresLogin } from './api'
import { localTime, sessions, type RecordDrop } from './captures'
import { deleteDrop, editDrop, listDrops } from './records'
import { Composer } from './Composer'
import { Inbox, mergeInbox } from './Inbox'
import { Icon } from './Icon'
import { readSession, type Session } from './session'
import { useQueue } from './useQueue'

type Props = { view: View, session: Session, scratch: Scratch, online: boolean, expire: () => void, goInbox: () => void }
export function Workspace({ view, session, scratch, online, expire, goInbox }: Props) {
  const [drops, setDrops] = useState<RecordDrop[]>([])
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
      const records = await listDrops(session.csrf)
      if (run === version.current && current()) { setDrops(records); setListState('ready'); setListError('') }
    } catch (cause) {
      if (run === version.current && current()) {
        setListState('error')
        if (requiresLogin(cause)) expire()
        else setListError('Could not load the server inbox.')
      }
    }
  }, [current, expire])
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
  const upsert = useCallback((item: RecordDrop) => {
    setDrops(current => [item, ...current.filter(other => other.id !== item.id)])
    setActionError('')
    void refresh()
  }, [refresh])
  const { pending, ready, syncing, retry, accept, discard } = useQueue(session, upsert, fail)
  const items = mergeInbox(drops, pending)
  const latest = sessions(items)[0]?.[0]
  function retryAll() {
    setActionError('')
    void retry()
    void refresh()
  }
  return <>
    <div hidden={view !== 'Capture'}><Composer save={accept} scratch={scratch}/></div>
    {(!online || pending.length > 0 || listError || actionError) && <div className="sync-note">
      <div>{!online && <p>Offline · You can still save a thought. Server edits and deletes need a connection.</p>}
        {pending.length > 0 && <p role="status">{pending.length} {pending.length === 1 ? 'drop' : 'drops'} saved on this device{pending.some(row => row.blocked) ? ' · Check your inbox for delivery issues.' : ' · Pending'}</p>}
        {(actionError || listError) && <p role="alert">{[actionError, listError].filter(Boolean).join(' ')}</p>}</div>
      {online && <button onClick={retryAll} disabled={syncing}>{syncing ? 'Syncing…' : 'Retry sync'}</button>}
    </div>}
    {view === 'Capture' && <div className="section-head"><h2>Latest drop</h2><button onClick={goInbox}>Open inbox <Icon name="arrow"/></button></div>}
    {online && listState === 'loading' && <p role="status">Loading your inbox…</p>}
    {online && listState === 'ready' && ready && !items.length && <section className="panel empty"><span className="icon-tile"><Icon name="inbox"/></span><div><h2>Your inbox is empty</h2><p>Your first saved thought will appear here.</p></div></section>}
    {!online && ready && !items.length && <p>No pending drops on this device. Reconnect to load your inbox.</p>}
    {view === 'Capture' && latest && <article className="panel latest"><time dateTime={latest.captured_at}>{localTime(latest.captured_at)} · Istanbul</time><span className="latest-state">{'local' in latest ? latest.local.blocked ? 'Needs attention' : 'Pending' : 'Synced'}</span><p className="drop-text">{latest.text}</p></article>}
    <div hidden={view !== 'Inbox'}>{items.length > 0 && <Inbox drops={items} edits={scratch.edits} connected={online && listState !== 'error'} discard={discard} onError={fail} edit={async (item, text) => {
      upsert(await editDrop(session.csrf, item, text))
    }} remove={async item => {
      await deleteDrop(session.csrf, item.id)
      setDrops(current => current.filter(other => other.id !== item.id))
      void refresh()
    }}/>}</div>
  </>
}
