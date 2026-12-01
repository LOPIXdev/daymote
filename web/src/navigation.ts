import { UUID } from './memories.ts'

export type JournalView = 'original' | 'refined'
type JournalLocation = { kind: 'today' } | { kind: 'archive', day?: string } | { kind: 'entry', id: string }
export type Route = { kind: 'capture' | 'settings' } | (JournalLocation & { view?: 'refined' })

export function calendarDay(value: string) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

export function readRoute(hash = location.hash): Route {
  const [path, search] = hash.slice(1).split('?')
  const [section, value, ...rest] = path.split('/')
  const view = search === 'view=refined' ? { view: 'refined' as const } : {}
  if (rest.length) return { kind: 'today' }
  if ((section === 'capture' || section === 'settings') && value === undefined) return { kind: section }
  if (section === 'today' && value === undefined) return { kind: 'today', ...view }
  if (section === 'archive' && (value === undefined || calendarDay(value))) return { kind: 'archive', day: value, ...view }
  if (section === 'entry' && UUID.test(value ?? '')) return { kind: 'entry', id: value.toLowerCase(), ...view }
  return { kind: 'today' }
}

export function journalLink(route: JournalLocation, view: JournalView) {
  const path = route.kind === 'entry' ? `entry/${route.id}` : route.kind === 'archive' && route.day ? `archive/${route.day}` : route.kind
  return `#${path}${view === 'refined' ? '?view=refined' : ''}`
}

export const archiveLink = (day: string, view: JournalView = 'original') => journalLink({ kind: 'archive', day }, view)
export const entryLink = (id: string, view: JournalView = 'original') => journalLink({ kind: 'entry', id }, view)
