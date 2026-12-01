import { UUID } from './memories.ts'

export type Route = { kind: 'today' | 'capture' | 'settings' }
  | { kind: 'archive', day?: string } | { kind: 'entry', id: string }

export function calendarDay(value: string) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

export function readRoute(hash = location.hash): Route {
  const [section, value, ...rest] = hash.slice(1).split('/')
  if (rest.length) return { kind: 'today' }
  if ((section === 'capture' || section === 'settings') && value === undefined) return { kind: section }
  if (section === 'archive' && (value === undefined || calendarDay(value))) return { kind: 'archive', day: value }
  if (section === 'entry' && UUID.test(value ?? '')) return { kind: 'entry', id: value.toLowerCase() }
  return { kind: 'today' }
}

export const archiveLink = (day: string) => `#archive/${day}`
export const entryLink = (id: string) => `#entry/${id}`
