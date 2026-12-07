import { shiftDay } from '../memories'

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const
/** Stationery colours. Sunset orange, yellow, coral, berry and purple from the brand, balanced by sage, sky and kraft. */
export const FOLDER_COLORS = ['#7f93b8', '#8aa586', '#e9a23b', '#e8743b', '#e0605a', '#b0396b', '#7a5aa6', '#5f8f9c', '#d6a85c', '#c9684f', '#9a6f9f', '#7aa06e'] as const

export const monthKey = (day: string) => day.slice(0, 7)
export const monthIndex = (key: string) => Number(key.slice(5, 7)) - 1
export const monthColor = (key: string) => FOLDER_COLORS[monthIndex(key)]

export function monthRange(key: string) {
  const from = key + '-01'
  const next = new Date(from + 'T00:00:00Z')
  next.setUTCMonth(next.getUTCMonth() + 1)
  return { from, to: shiftDay(next.toISOString().slice(0, 10), -1) }
}

export const dayNumber = (day: string) => Math.floor(Date.parse(day + 'T00:00:00Z') / 86400000)
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const weekdayShort = (day: string) => weekdays[new Date(day + 'T00:00:00Z').getUTCDay()]
export const dayOfMonth = (day: string) => Number(day.slice(8, 10))
export const shortDate = (day: string) => `${MONTHS[monthIndex(monthKey(day))].slice(0, 3)} ${dayOfMonth(day)}`
