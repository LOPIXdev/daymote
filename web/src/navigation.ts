import { UUID } from './memories.ts'

export type JournalView = 'original' | 'refined'
export type CaptureTool = 'write' | 'record' | 'photo' | 'video' | 'dictate'
export type CoverSection = 'about' | 'howto' | 'sample'
type JournalLocation = { kind: 'today' } | { kind: 'archive', day?: string } | { kind: 'entry', id: string }
export type Route =
  | { kind: 'cover' | 'settings' | CoverSection }
  | { kind: 'capture', tool?: CaptureTool }
  | (JournalLocation & { view?: 'refined' })

const captureTools: readonly string[] = ['write', 'record', 'photo', 'video', 'dictate']
const sectionHash = { about: 'about', howto: 'how-to', sample: 'sample' } as const

export function calendarDay(value: string) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

/** An empty or unknown address opens the closed diary. Every other address is an exact, bookmarkable place. */
export function readRoute(hash = location.hash): Route {
  const [path, search] = hash.slice(1).split('?')
  const [section, value, ...rest] = path.split('/')
  const view = search === 'view=refined' ? { view: 'refined' as const } : {}
  if (rest.length) return { kind: 'cover' }
  if (section === 'capture' && value === undefined) return { kind: 'capture' }
  if (section === 'capture' && captureTools.includes(value)) return { kind: 'capture', tool: value as CaptureTool }
  if ((section === 'settings' || section === 'cover') && value === undefined) return { kind: section }
  if (section === 'about' && value === undefined) return { kind: 'about' }
  if (section === 'how-to' && value === undefined) return { kind: 'howto' }
  if (section === 'sample' && value === undefined) return { kind: 'sample' }
  if (section === 'today' && value === undefined) return { kind: 'today', ...view }
  if (section === 'archive' && (value === undefined || calendarDay(value))) return { kind: 'archive', day: value, ...view }
  if (section === 'entry' && UUID.test(value ?? '')) return { kind: 'entry', id: value.toLowerCase(), ...view }
  return { kind: 'cover' }
}

export function journalLink(route: JournalLocation, view: JournalView) {
  const path = route.kind === 'entry' ? `entry/${route.id}` : route.kind === 'archive' && route.day ? `archive/${route.day}` : route.kind
  return `#${path}${view === 'refined' ? '?view=refined' : ''}`
}

export const archiveLink = (day: string, view: JournalView = 'original') => journalLink({ kind: 'archive', day }, view)
export const entryLink = (id: string, view: JournalView = 'original') => journalLink({ kind: 'entry', id }, view)
export const captureLink = (tool?: CaptureTool) => tool ? `#capture/${tool}` : '#capture'
export const sectionLink = (section: CoverSection) => `#${sectionHash[section]}`
