import { useCallback, useEffect, useRef, useState } from 'react'
import { logout, requiresLogin, type Login } from './api'
import { Brand } from './Icon'
import { readRoute } from './navigation'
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
  const main = useRef<HTMLElement>(null)
  const privateHeading = useRef<HTMLHeadingElement>(null)

  const lock = useCallback(() => {
    setSession(null)
    history.replaceState(null, '', location.pathname + location.search)
    setRoute({ kind: 'cover' })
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
    <button className="skip-content" onClick={() => document.querySelector<HTMLElement>('main h1')?.focus()}>Skip to content</button>
    {session ? <Workspace key={session.generation} session={session} online={online} route={route} expire={expire}
      signOut={signOut} shellMessage={shellMessage}/>
      : <main className="locked" ref={main}>
        <div className="locked-bar"><span className="brand" role="img" aria-label="Daymote"><Brand/></span>
          <span className={'connection ' + (online ? '' : 'offline')} role="status">{online ? 'Online' : 'Offline'}</span></div>
        <h1 ref={privateHeading} tabIndex={-1} className="visually-hidden">Private journal</h1>
        {notice && <p role="alert" className="login-notice">{notice}</p>}
        {busy ? <p role="status" className="login-notice">Signing out…</p> : <SignIn onLogin={connect}/>}
      </main>}
  </div>
}
