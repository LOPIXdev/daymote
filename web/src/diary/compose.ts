/**
 * Deterministic page composition. Everything on a notebook page is an "atom" whose height is a whole number of
 * ruled lines, so entries sit on the printed rules, never overlap and never depend on the window size.
 * Text is measured with the real typography and split at word boundaries across pages. No layout is stored.
 */
export type AtomSpec = {
  key: string
  /** Fixed height in ruled lines. Omit for flowing text. */
  lines?: number
  /** Flowing text and the typography class used to measure it. */
  text?: string
  cls?: string
  /** Blank lines after the atom. */
  gap?: number
  /** Keep this atom on the page of the next one (heads, headings). */
  keep?: boolean
  /** Start a new page / a new left page before this atom. */
  pageBreak?: boolean
  spreadBreak?: boolean
  /** Fewest text lines worth starting on a page. Defaults to 2. */
  minLines?: number
}

export type Placement = { atom: number, part: number, parts: number, chunk?: string, lines: number }
export type PageLayout = Placement[]
export type Measure = (cls: string, text: string, width: number) => number

export type ComposeOptions = { capacity: number, width: number, firstReserved?: number, measure: Measure }

const WHITESPACE = /\s/

/** Candidate cut points: just after each run of whitespace. */
function cutPoints(text: string) {
  const points: number[] = []
  for (let i = 1; i < text.length; i++) if (WHITESPACE.test(text[i - 1]) && !WHITESPACE.test(text[i])) points.push(i)
  return points
}

/** The longest prefix that fits in `lines`, at a word boundary when one fits, else at a character. */
function fitPrefix(text: string, cls: string, width: number, lines: number, measure: Measure) {
  const points = cutPoints(text)
  let lo = 0
  let hi = points.length - 1
  let best = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (measure(cls, text.slice(0, points[mid]), width) <= lines) { best = points[mid]; lo = mid + 1 } else hi = mid - 1
  }
  if (best > 0) return best
  let a = 1
  let b = text.length - 1
  let cut = 1
  while (a <= b) {
    const mid = (a + b) >> 1
    if (measure(cls, text.slice(0, mid), width) <= lines) { cut = mid; a = mid + 1 } else b = mid - 1
  }
  return cut
}

export function paginate(specs: readonly AtomSpec[], { capacity, width, firstReserved = 0, measure }: ComposeOptions): PageLayout[] {
  const pages: PageLayout[] = [[]]
  let used = firstReserved
  const fresh = () => { pages.push([]); used = 0 }
  const empty = () => pages[pages.length - 1].length === 0
  const place = (page: PageLayout, item: Placement) => { page.push(item); used += item.lines }

  specs.forEach((spec, index) => {
    if (spec.spreadBreak) {
      if (!empty() || used > 0) { fresh(); if ((pages.length - 1) % 2 === 1) fresh() }
      else if ((pages.length - 1) % 2 === 1) fresh()
    } else if (spec.pageBreak && (!empty() || used > 0)) fresh()
    const gap = spec.gap ?? 0
    const page = () => pages[pages.length - 1]
    if (spec.text === undefined) {
      const lines = spec.lines ?? 1
      // A heading travels with what follows it: it needs room for the next atom's smallest placeable part too.
      const next = specs[index + 1]
      const follow = !spec.keep || !next || next.pageBreak || next.spreadBreak ? 0
        : next.text === undefined ? (next.lines ?? 1)
          : Math.min(next.minLines ?? 2, measure(next.cls ?? 'hand', next.text, width))
      const need = lines + follow
      if (used + need > capacity && !empty()) fresh()
      place(page(), { atom: index, part: 0, parts: 1, lines })
      used += gap
      return
    }
    let rest = spec.text
    const cls = spec.cls ?? 'hand'
    let part = 0
    const placed: Placement[] = []
    let guard = 0
    while (rest.length && guard++ < 4000) {
      const free = capacity - used
      const total = measure(cls, rest, width)
      if (total <= free) {
        const item = { atom: index, part, parts: 0, chunk: rest, lines: total }
        placed.push(item)
        place(page(), item)
        used += gap
        rest = ''
        break
      }
      const floor = spec.minLines ?? 2
      if (free < Math.min(floor, total) && !empty()) { fresh(); continue }
      if (free < 1) { fresh(); continue }
      const cut = fitPrefix(rest, cls, width, Math.max(1, free), measure)
      const chunk = rest.slice(0, cut)
      const lines = Math.min(free, measure(cls, chunk, width))
      const item = { atom: index, part, parts: 0, chunk, lines }
      placed.push(item)
      place(page(), item)
      part++
      rest = rest.slice(cut).replace(/^\s+/, '')
      fresh()
    }
    for (const item of placed) item.parts = placed.length
  })
  // A trailing empty page can appear after a split that ended exactly on a boundary.
  while (pages.length > 1 && pages[pages.length - 1].length === 0) pages.pop()
  return pages
}

/** Text height cache keyed by typography, width and content. Bounded so a dense day cannot grow it forever. */
export function cached(measure: Measure): Measure {
  const memory = new Map<string, number>()
  return (cls, text, width) => {
    const key = cls + '\u0000' + width + '\u0000' + text
    const found = memory.get(key)
    if (found !== undefined) return found
    const value = measure(cls, text, width)
    if (memory.size > 4000) memory.clear()
    memory.set(key, value)
    return value
  }
}
