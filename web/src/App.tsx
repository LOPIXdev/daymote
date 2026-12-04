import { useCallback, useEffect, useRef, useState } from 'react'
import { logout, requiresLogin, type Login } from './api'
import { Icon, Mark } from './Icon'
import { journalLink, readRoute } from './navigation'
import { SignIn } from './SignIn'
import { Workspace } from './Workspace'
import { forgetSession, openSession, readSession, watchSession } from './session'

export function App() {
  const [route, setRoute] = useState(readRoute)
  const [session, setSession] = useState(readSession)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [shellMessage, setShellMessage] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const view = 'view' in route ? route.view ?? 'original' : 'original'
  const main = useRef<HTMLElement>(null)
  const privateHeading = useRef<HTMLHeadingElement>(null)

  const lock = useCallback(() => {
    setSession(null)
    history.replaceState(null, '', location.pathname + location.search)
    setRoute({ kind: 'today' })
  }, [])
  const expire = useCallback(() => {
    if (!session) return
    lock()
    forgetSession(session)
    setNotice('Your session ended. Sign in again to resume.')
  }, [lock, session])

  useEffect(() => session ? watchSession(session, expire) : undefined, [session, expire])
  useEffect(() => { if (!session) privateHeading.current?.focus({ preventScroll: true }) }, [session])
  useEffect(() => {
    const navigate = () => setRoute(readRoute())
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('hashchange', navigate)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('hashchange', navigate)
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  useEffect(() => {
    if (!import.meta.env.PROD) return
    if (!('serviceWorker' in navigator)) { setShellMessage('Offline reopening is unavailable in this browser context.'); return }
    navigator.serviceWorker.register('/sw.js')
      .then(() => navigator.serviceWorker.ready)
      .then(registration => {
        setShellMessage('The offline app shell is ready on this device.')
        // After a hard reload the active worker does not control this page. Ask it to claim
        // the page. usePlaybackAccess follows the resulting controllerchange.
        if (!navigator.serviceWorker.controller) registration.active?.postMessage({ kind: 'daymote-claim' })
      })
      .catch(() => setShellMessage('The offline app shell could not be installed. Open Daymote online and reload to try again.'))
  }, [])

  function connect(login: Login) {
    setSession(openSession(login))
    setNotice('')
  }
  async function signOut() {
    if (!session || busy) return
    setBusy(true)
    lock()
    forgetSession(session)
    setNotice('')
    try { await logout(session.csrf) }
    catch (cause) {
      if (!requiresLogin(cause)) setNotice('Workspace locked on this device. Server sign-out could not be confirmed.')
    } finally { setBusy(false) }
  }

  return <div className="app">
    <button className="skip-content" onClick={() => main.current?.querySelector('h1')?.focus()}>Skip to content</button>
    <header><div className="mast">
      <span className="brand"><Mark />Daymote</span>
      {session ? <>
        <a className="control primary quick-capture" href="#capture" aria-current={route.kind === 'capture' ? 'page' : undefined}>
          <Icon name="capture"/>Capture
        </a>
        <nav aria-label="Workspace">
          <a className="control" href={journalLink({ kind: 'today' }, view)} aria-current={route.kind === 'today' ? 'page' : undefined}>Today</a>
          <a className="control" href={journalLink({ kind: 'archive' }, view)} aria-current={route.kind === 'archive' ? 'page' : undefined}>Archive</a>
          <a className="control" href="#settings" aria-current={route.kind === 'settings' ? 'page' : undefined}>Settings</a>
        </nav>
      </> : <span className="account"><Icon name="lock"/>Private workspace</span>}
    </div></header>
    <main ref={main}>
      <div className="date-line"><span className={'connection ' + (online ? '' : 'offline')} role="status">{online ? 'Online' : 'Offline'}</span></div>
      {notice && <p role="alert">{notice}</p>}
      {session ? <Workspace key={session.generation} session={session} online={online} route={route} expire={expire}
        signOut={signOut} shellMessage={shellMessage}/>
        : <><h1 ref={privateHeading} tabIndex={-1}>Private journal</h1>{busy ? <p role="status">Signing out…</p> : <SignIn onLogin={connect}/>}</>}
    </main>
  </div>
}
