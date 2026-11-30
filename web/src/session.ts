const tabKey = 'daymote.session'
const browserKey = 'daymote.activeSession'
export type Session = { csrf: string, owner: string, generation: string, expires: number }

export function readSession(): Session | null {
  try {
    const value: Session = JSON.parse(sessionStorage.getItem(tabKey) ?? 'null')
    if (value?.csrf && value.owner && value.generation === localStorage.getItem(browserKey) && value.expires > Date.now()) return value
  } catch { /* Storage can be unavailable in restricted browsing modes. */ }
  return null
}

export async function openSession(csrf: string, credential: string): Promise<Session> {
  // The server provisions one high-entropy owner credential. Only its domain-separated
  // fingerprint scopes local rows. A rotated credential opens a different local inbox.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('Daymote local queue v1\0' + location.origin + '\0' + credential))
  const owner = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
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
