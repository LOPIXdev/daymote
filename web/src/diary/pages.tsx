import { useMemo, type CSSProperties, type ReactNode } from 'react'
import { paginate, type AtomSpec, type PageLayout } from './compose'
import { geometry, type Mode } from './geometry'
import { measureLines, useFontsReady } from './measure'

export type Info = { chunk?: string, part: number, parts: number, page: number }
export type Atom = AtomSpec & { render: (info: Info) => ReactNode }

/** Atoms, grouped into pages by measured line counts. Only the page assignment is computed, never stored. */
export function useBook(atoms: Atom[], mode: Mode, firstReserved = 0) {
  const fonts = useFontsReady()
  const g = geometry(mode)
  const signature = atoms.map(a => `${a.key}|${a.lines ?? ''}|${a.cls ?? ''}|${a.gap ?? 0}|${a.keep ? 1 : 0}|${a.pageBreak ? 1 : 0}|${a.spreadBreak ? 1 : 0}|${a.minLines ?? ''}|${a.text ?? ''}`).join('\n')
  // The signature fully determines the layout, so the memo key is the signature itself.
  const layout = useMemo<PageLayout[]>(() => paginate(atoms, {
    capacity: g.lines, width: g.canvasW, firstReserved, measure: measureLines,
  }), [signature, mode, firstReserved, fonts]) // eslint-disable-line react-hooks/exhaustive-deps
  const pages = layout.map((page, n) => <PageBody key={n} page={page} atoms={atoms} n={n}/>)
  return { pages, pageCount: pages.length, ready: fonts > 0 }
}

function PageBody({ page, atoms, n }: { page: PageLayout, atoms: Atom[], n: number }) {
  return <div className="page-body" data-page={n}>
    {page.map((slot, i) => {
      const atom = atoms[slot.atom]
      const style = { '--i': i, '--lines': slot.lines, '--gap': atom.gap ?? 0 } as CSSProperties
      return <div key={atom.key + ':' + slot.part} className={'atom' + (atom.text !== undefined ? ' flows' : '')} style={style}>
        {atom.render({ chunk: slot.chunk, part: slot.part, parts: slot.parts, page: n })}
      </div>
    })}
  </div>
}

export const lineHeight = (n: number): CSSProperties => ({ height: `calc(var(--L) * ${n})` })
export const Blank = ({ lines = 1 }: { lines?: number }) => <div style={lineHeight(lines)} aria-hidden="true"/>
