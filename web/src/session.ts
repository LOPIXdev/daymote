import type { Login } from './api'

const tabKey = 'daymote.session'
const browserKey = 'daymote.activeSession'
export type Session = { csrf: string, owner: string, generation: string, expires: number }

const scopePrefix = () => 'v2:' + location.origin + ':'

export function readSession(): Session | null {
  try {
    const value: Session = JSON.parse(sessionStorage.getItem(tabKey) ?? 'null')
    if (value?.csrf && value.owner?.startsWith(scopePrefix())
      && value.generation === localStorage.getItem(browserKey) && value.expires > Date.now()) return value
  } catch { /* Storage can be unavailable in restricted browsing modes. */ }
  return null
}

export function openSession({ csrf, ownerId }: Login): Session {
  const owner = scopePrefix() + ownerId
  const session = { csrf, owner, generation: crypto.randomUUID(), expires: Date.now() + 12 * 3600000 }
  localStorage.setItem(browserKey, session.generation)
  sessionStorage.setItem(tabKey, JSON.stringify(session))
  return session
}

export function forgetSession(session: Session) {
  if (localStorage.getItem(browserKey) === session.generation) localStorage.removeItem(browserKey)
  sessionStorage.removeItem(tabKey)
}

export function watchSession(session: Session, lock: () => void) {
  const check = () => { if (readSession()?.generation !== session.generation) lock() }
  const timer = window.setTimeout(lock, Math.max(0, session.expires - Date.now()))
  window.addEventListener('storage', check)
  window.addEventListener('pageshow', check)
  document.addEventListener('visibilitychange', check)
  return () => {
    clearTimeout(timer)
    window.removeEventListener('storage', check)
    window.removeEventListener('pageshow', check)
    document.removeEventListener('visibilitychange', check)
  }
}
