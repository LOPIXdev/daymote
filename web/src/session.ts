import type { Login } from './api'

const tabKey = 'daymote.session'
const browserKey = 'daymote.activeSession'
export type Session = { csrf: string, owner: string, generation: string, expires: number, journalZone?: string }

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
  try {
    if (localStorage.getItem(browserKey) === session.generation) localStorage.removeItem(browserKey)
  } catch { /* The in-memory workspace locks even if storage became unavailable. */ }
  try { sessionStorage.removeItem(tabKey) } catch { /* Storage may be disabled. */ }
}

export function rememberJournalZone(session: Session, journalZone: string) {
  const stored = readSession()
  if (stored?.generation !== session.generation || stored.journalZone === journalZone) return
  try { sessionStorage.setItem(tabKey, JSON.stringify({ ...stored, journalZone })) }
  catch { /* Keep the confirmed zone in memory when storage is unavailable. */ }
}

export function watchSession(session: Session, lock: () => void) {
  const check = () => { if (readSession()?.generation !== session.generation) lock() }
  let timer: number
  const schedule = () => {
    const remaining = session.expires - Date.now()
    timer = window.setTimeout(() => {
      if (readSession()?.generation !== session.generation) lock()
      else schedule()
    }, Math.max(0, Math.min(60000, remaining)))
  }
  schedule()
  window.addEventListener('storage', check)
  window.addEventListener('pageshow', check)
  window.addEventListener('focus', check)
  document.addEventListener('visibilitychange', check)
  check()
  return () => {
    clearTimeout(timer)
    window.removeEventListener('storage', check)
    window.removeEventListener('pageshow', check)
    window.removeEventListener('focus', check)
    document.removeEventListener('visibilitychange', check)
  }
}
