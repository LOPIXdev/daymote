export const sources = { web: 'Web', android: 'Android', wear: 'Wear OS', ios_shortcut: 'iOS Shortcut', windows: 'Windows' }
export type Capture = {
  id: string
  raw_text: string
  text: string
  captured_at: string
  source: keyof typeof sources
  input_type: 'text' | 'voice'
}
export type RecordDrop = Capture & { received_at: string }
export type Draft = Pick<Capture, 'id' | 'captured_at'>

export function beginDraft(): Draft {
  return { id: crypto.randomUUID(), captured_at: new Date().toISOString() }
}
export function payload(draft: Draft, text: string): Capture {
  return { ...draft, raw_text: text, text, source: 'web', input_type: 'text' }
}
export function validText(text: string) {
  return /[^\p{White_Space}\u001c-\u001f]/u.test(text) && !/[\ud800-\udfff]/u.test(text) && Array.from(text).length <= 10000
}

// API timestamps retain microseconds, including at the ten-minute boundary.
export function instant(stamp: string) {
  const fraction = /\.(\d+)/.exec(stamp)?.[1] ?? ''
  return BigInt(Date.parse(stamp)) * 1000n + BigInt(fraction.padEnd(6, '0').slice(3, 6))
}

export function sessions<T extends Capture>(drops: T[]): T[][] {
  const ordered = drops.map(drop => ({ drop, at: instant(drop.captured_at) })).sort((a, b) =>
    a.at === b.at ? a.drop.id.localeCompare(b.drop.id) : a.at > b.at ? -1 : 1)
  const groups: T[][] = []
  let previous: bigint | undefined
  for (const { drop, at } of ordered) {
    if (previous === undefined || previous - at > 600000000n) groups.push([])
    groups[groups.length - 1].push(drop)
    previous = at
  }
  return groups
}

const local = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Istanbul', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
})
export function localTime(stamp: string) {
  return local.format(new Date(stamp))
}
