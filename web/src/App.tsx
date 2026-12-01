import { useCallback, useEffect, useRef, useState } from 'react'
import { logout, requiresLogin, type Login } from './api'
import { Icon, Mark } from './Icon'
import { SignIn } from './SignIn'
import { Workspace } from './Workspace'
import { forgetSession, openSession, readSession, watchSession } from './session'
import type { Draft } from './memories'

export type View = 'Capture' | 'Timeline'
export type RevisionAttempt = { id: string, text: string, version: number }
export type Scratch = { owner?: string, draft?: Draft, text: string, edits: Map<string, string>, revisions: Map<string, RevisionAttempt> }
const clean = (): Scratch => ({ text: '', edits: new Map(), revisions: new Map() })

export function App() {
  const [view, setView] = useState<View>('Capture')
  const [session, setSession] = useState(readSession)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [shellMessage, setShellMessage] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const scratch = useRef<Scratch>({ ...clean(), owner: session?.owner })
  const current = useRef(session)
  current.current = session
  const expire = useCallback(() => {
    if (current.current) forgetSession(current.current)
    current.current = null
    setSession(null)
    setConfirm(false)
    setNotice('Your session ended. Sign in again to resume.')
  }, [])
  useEffect(() => session ? watchSession(session, expire) : undefined, [session, expire])
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update) }
  }, [])
  useEffect(() => {
    if (!import.meta.env.PROD) return
    if (!('serviceWorker' in navigator)) { setShellMessage('Offline reopening is unavailable in this browser context.'); return }
    navigator.serviceWorker.register('/sw.js')
      .then(() => navigator.serviceWorker.ready)
      .then(() => setShellMessage('The offline app shell is ready on this device.'))
      .catch(() => setShellMessage('The offline app shell could not be installed. Open Daymote online and reload to try again.'))
  }, [])
  function connect(login: Login) {
    const next = openSession(login)
    if (scratch.current.owner !== next.owner) scratch.current = clean()
    scratch.current.owner = next.owner
    setSession(next)
    setNotice('')
  }
  async function signOut() {
    if (!session || busy) return
    setBusy(true)
    try {
      await logout(session.csrf)
      forgetSession(session)
      setSession(null)
      scratch.current = clean()
      setConfirm(false)
      setNotice('')
    } catch (cause) {
      if (requiresLogin(cause)) expire()
      else setNotice('Sign-out could not be confirmed. Reconnect and try again.')
    } finally { setBusy(false) }
  }
  return <div className="app">
    <header><div className="mast">
      <span className="brand"><Mark />Daymote</span>
      <nav aria-label="Workspace">{(['Capture', 'Timeline'] as const).map(item =>
        <button key={item} aria-current={item === view ? 'page' : undefined} onClick={() => setView(item)}>
          <Icon name={item === 'Capture' ? 'capture' : 'inbox'} />{item}
        </button>)}</nav>
      <div className="account">{session ? <button onClick={() => setConfirm(true)}><Icon name="exit"/>Sign out</button> : <span><Icon name="lock"/>Private workspace</span>}</div>
    </div></header>
    <main>
      <div className="date-line"><span className="date-rule"/>{new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Istanbul' }).format(new Date())}
        <span className={'connection ' + (online ? '' : 'offline')} role="status">{online ? 'Online' : 'Offline'}</span></div>
      <h1>{view === 'Capture' ? 'Capture a thought' : 'Your day'}<em>.</em></h1>
      {notice && <p role="alert">{notice}</p>}
      {confirm && <section className="panel confirm" aria-label="Confirm sign out"><h2>Sign out?</h2>
        <p>Pending entries stay on this device for this Daymote workspace. Unsubmitted typing will be cleared.</p>
        <button className="primary" onClick={signOut} disabled={busy}>{busy ? 'Signing out…' : 'Confirm sign out'}</button>
        <button autoFocus disabled={busy} onClick={() => setConfirm(false)}>Stay signed in</button></section>}
      {!session ? <SignIn onLogin={connect}/> : <Workspace key={session.generation} session={session} scratch={scratch.current} online={online} view={view} expire={expire} goTimeline={() => setView('Timeline')}/>}
      <details className="help"><summary>Installation &amp; offline capture</summary><p>Open Daymote online once on HTTPS or localhost. Use your browser’s install option when offered. On iPhone, open Safari’s Share menu, choose Add to Home Screen, enable Open as Web App if shown, then tap Add.</p>
        <p>In a signed-in tab, Save entry keeps a copy on this device until the server confirms it. Return to Daymote or select Retry sync when connected. A new tab or expired session needs an online sign-in to the same workspace. Clearing site data removes pending entries.</p>{shellMessage && <p role="status">{shellMessage}</p>}</details>
    </main>
    <footer><span className="footer-mark">Daymote</span><span>Private thought capture</span></footer>
  </div>
}
