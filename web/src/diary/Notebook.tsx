import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { art } from './art'
import { LINE, SINGLE, SPREAD, type Mode } from './geometry'
import { usePrefersReducedMotion } from './motion'

export type Retreat = 'none' | 'capture' | 'panel'
type Variant = 'none' | 'open' | 'close' | 'turn' | 'flurry'
type Snap = { state: 'closed' | 'open', layout: Mode, chapter: string, order: number, index: number, left: ReactNode, right: ReactNode }
type Fx = { id: number, variant: Variant, dir: 1 | -1, ms: number, ghostLeft?: ReactNode, ghostRight?: ReactNode, leafFront?: ReactNode, leafBack?: ReactNode }

export type NotebookProps = {
  state: 'closed' | 'open'
  layout: Mode
  scale: number
  chapter: string
  /** Sortable position of the chapter. Adjacent chapters differ by 1. */
  order: number
  /** Index of the left page (spread) or the visible page (single page). */
  index: number
  pages: ReactNode[]
  folioStart?: number
  cover: ReactNode
  coverHint: ReactNode
  onOpen: () => void
  label: string
  bookmark?: { text: string, color: string, token: string } | null
  sideTabs?: ReactNode
  retreat: Retreat
  nudge: number
  /** Alternates when Original and Refined switch, so the live pages re-ink once. */
  swap?: string
  onPrev?: () => void
  onNext?: () => void
  prevLabel?: string
  nextLabel?: string
  /** Shown on pages after the last one in the chapter. */
  endNote?: ReactNode
}

let fxId = 0
const MS = { turn: 700, flurry: 1000, close: 900, open: 1150 }

function plan(prev: Snap | undefined, next: Snap, reduced: boolean): Fx | null {
  if (!prev || reduced || prev.layout !== next.layout) return null
  const id = ++fxId
  if (prev.state === 'closed' && next.state === 'open') return { id, variant: 'open', dir: 1, ms: MS.open }
  if (prev.state === 'open' && next.state === 'closed') {
    return { id, variant: 'close', dir: -1, ms: MS.close, ghostLeft: prev.left, ghostRight: prev.right }
  }
  if (prev.state === 'closed') return null
  const sameChapter = prev.chapter === next.chapter
  const delta = sameChapter ? next.index - prev.index : next.order - prev.order
  if (delta === 0) return null
  const dir = delta > 0 ? 1 : -1
  const near = sameChapter ? Math.abs(delta) <= 2 : Math.abs(delta) <= 1.01
  const variant: Variant = near ? 'turn' : 'flurry'
  const single = next.layout === 'single'
  const fx: Fx = { id, variant, dir, ms: variant === 'turn' ? MS.turn : MS.flurry }
  if (dir === 1) {
    fx.leafFront = single ? prev.left : prev.right
    if (!single) fx.ghostLeft = prev.left
  } else {
    if (!single) fx.leafBack = prev.left
    fx.ghostRight = single ? prev.left : prev.right
  }
  return fx
}

const unit = (n: number) => `calc(var(--u) * ${n})`

function canvasStyle(mode: Mode, x: number): CSSProperties {
  const c = mode === 'spread' ? SPREAD.canvas : SINGLE.canvas
  return {
    left: unit(x), top: unit(c.top), width: c.w, height: Math.round(c.lines * LINE * 100) / 100,
    transform: `scale(calc(var(--s) * ${c.k}))`,
  }
}

function Canvas({ mode, x, side, base, children }: { mode: Mode, x: number, side: 'left' | 'right', base?: number, children: ReactNode }) {
  return <div className="pg" data-side={side} data-mode={mode} style={{ ...canvasStyle(mode, x), '--base': (base ?? 0) + 'ms' } as CSSProperties}>{children}</div>
}

function Folio({ mode, side, n }: { mode: Mode, side: 'left' | 'right', n: number }) {
  const style: CSSProperties = mode === 'spread'
    ? { left: unit(side === 'left' ? SPREAD.canvas.left.x : SPREAD.canvas.right.x), top: unit(SPREAD.folio.y), width: unit(SPREAD.canvas.w) }
    : { left: unit(SINGLE.canvas.x), top: unit(SINGLE.folio.y), width: unit(SINGLE.canvas.k * SINGLE.canvas.w) }
  return <span className="folio" style={style} aria-hidden="true">{n}</span>
}

const HALF = SPREAD.half
const RIGHT_X = SPREAD.w - HALF

/** Faces of a turning leaf. The geometry mirrors the live pages so a landed leaf matches the page under it. */
function Leaf({ mode, fx, delay = 0, front, back, blank }: { mode: Mode, fx: Fx, delay?: number, front?: ReactNode, back?: ReactNode, blank?: boolean }) {
  const forward = fx.dir === 1
  const style = { '--delay': delay + 'ms', '--ms': (fx.variant === 'flurry' ? 560 : fx.ms) + 'ms' } as CSSProperties
  const frontX = mode === 'spread' ? SPREAD.canvas.right.x - RIGHT_X : SINGLE.canvas.x - SINGLE.paper.x
  const backX = SPREAD.canvas.left.x
  return <div className={'leaf ' + mode} data-dir={forward ? 'fwd' : 'back'} data-blank={blank || undefined} style={style} aria-hidden="true">
    <div className="face front"><div className="art"/>{!blank && front && <div className="face-content"><Canvas mode={mode} x={frontX} side="right">{front}</Canvas></div>}<i className="shade"/></div>
    <div className="face back"><div className="art"/>{!blank && back && <div className="face-content"><Canvas mode={mode} x={backX} side="left">{back}</Canvas></div>}<i className="shade"/></div>
  </div>
}

export function Notebook(props: NotebookProps) {
  const { state, layout, scale, chapter, order, index, pages, retreat, nudge, cover, coverHint, onOpen, label } = props
  const reduced = usePrefersReducedMotion()
  const mode = layout
  const single = mode === 'single'
  const open = state === 'open'
  const leftNode = open ? pages[index] ?? null : null
  const rightNode = open && !single ? pages[index + 1] ?? null : null
  const folio = props.folioStart ?? 1
  const current: Snap = { state, layout, chapter, order, index, left: leftNode, right: rightNode }
  const last = useRef<Snap | undefined>(undefined)
  const key = `${state}|${layout}|${chapter}|${index}`
  const [seen, setSeen] = useState(key)
  const [fx, setFx] = useState<Fx | null>(null)
  if (seen !== key) {
    setSeen(key)
    setFx(plan(last.current, current, reduced))
  }
  useLayoutEffect(() => { last.current = current })
  useEffect(() => {
    if (!fx) return
    const timer = window.setTimeout(() => setFx(null), fx.ms + 60)
    return () => clearTimeout(timer)
  }, [fx])

  const variant = fx?.variant ?? 'none'
  const turnMs = fx?.ms ?? 0
  const bases = (side: 'left' | 'right') => {
    if (!fx) return 0
    if (variant === 'open') return side === 'right' ? 760 : 900
    if (fx.dir === 1) return side === 'right' ? Math.round(turnMs * 0.32) : Math.round(turnMs * 0.8)
    return side === 'left' ? Math.round(turnMs * 0.32) : Math.round(turnMs * 0.8)
  }
  const style = { '--s': scale, '--u': `${scale}px` } as CSSProperties
  const frameW = mode === 'spread' ? SPREAD.w : SINGLE.w
  const frameH = mode === 'spread' ? SPREAD.h : SINGLE.h
  const bookStyle: CSSProperties = { width: unit(frameW), height: unit(frameH) }
  const hasPrev = !!props.onPrev
  const hasNext = !!props.onNext
  const lines = (single ? SINGLE : SPREAD).canvas.lines

  const swipe = useRef<{ x: number, y: number, t: number } | null>(null)
  function pointerDown(event: React.PointerEvent) {
    const target = event.target as HTMLElement
    if (event.pointerType !== 'touch' || target.closest('audio, video, input, textarea, button, a, select, summary, [data-no-turn]')) { swipe.current = null; return }
    swipe.current = { x: event.clientX, y: event.clientY, t: performance.now() }
  }
  function pointerUp(event: React.PointerEvent) {
    const start = swipe.current
    swipe.current = null
    if (!start || window.getSelection()?.toString()) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8 || performance.now() - start.t > 700) return
    if (dx < 0) props.onNext?.()
    else props.onPrev?.()
  }

  const retreating = retreat !== 'none'
  return <div className="book-wrap" data-swap={props.swap || undefined} data-retreat={retreat} data-state={state} data-mode={mode} style={style}>
    <div className="shift" data-state={state} data-mode={mode}>
      <div className="book" data-mode={mode} data-state={state} data-fx={variant} data-nudge={nudge % 2} style={bookStyle}
        role="group" aria-label={label} onPointerDown={pointerDown} onPointerUp={pointerUp}>
        <div className="book-shadow" aria-hidden="true"/>
        {single ? <SinglePaper/> : <>
          <div className="half right" style={{ left: unit(RIGHT_X), width: unit(HALF) }} aria-hidden="true"/>
          <i className="cast" data-fx={variant} data-dir={fx?.dir} aria-hidden="true" style={{ left: unit(RIGHT_X), width: unit(HALF) }}/>
        </>}

        {open && <>
          {rightNode !== null && !single && <Canvas mode={mode} x={SPREAD.canvas.right.x} side="right" base={bases('right')}>{rightNode}</Canvas>}
          {leftNode !== null && <Canvas mode={mode} x={single ? SINGLE.canvas.x : SPREAD.canvas.left.x} side="left" base={bases('left')}>{leftNode}</Canvas>}
          {leftNode !== null && <Folio mode={mode} side="left" n={folio + index}/>}
          {rightNode !== null && !single && <Folio mode={mode} side="right" n={folio + index + 1}/>}
          {!single && rightNode === null && props.endNote && <div className="end-note" style={{ left: unit(SPREAD.canvas.right.x), top: unit(SPREAD.canvas.top + LINE * 3), width: unit(SPREAD.canvas.w) }}>{props.endNote}</div>}
          {props.bookmark && <div className="bookmark" key={props.bookmark.token} data-mode={mode} style={{ '--tab': props.bookmark.color } as CSSProperties}><span>{props.bookmark.text}</span></div>}
          {props.sideTabs && <div className="side-tabs" data-mode={mode}>{props.sideTabs}</div>}
        </>}

        {/* The cover is one leaf. It hinges on the spine, so it opens and closes with a real 3D swing. */}
        <div className={'cover-leaf ' + mode} data-state={state} style={mode === 'spread' ? { left: unit(RIGHT_X), width: unit(HALF) } : undefined}>
          <div className="face front">
            <div className="art" role="presentation"/>
            <button className="cover-hit" onClick={onOpen} tabIndex={state === 'closed' ? 0 : -1} aria-label="Open the diary at today’s page"/>
            <div className="cover-layer" inert={state !== 'closed'}>{cover}</div>
          </div>
          <div className="face back"><div className="art"/></div>
        </div>

        {fx?.ghostLeft !== undefined && fx.ghostLeft !== null && variant !== 'none' && <div className="ghost" data-kind={variant} data-fx-id={fx.id} inert aria-hidden="true"
          data-side="left" style={{ '--ms': fx.ms + 'ms' } as CSSProperties}>
          <Canvas mode={mode} x={single ? SINGLE.canvas.x : SPREAD.canvas.left.x} side="left">{fx.ghostLeft}</Canvas>
        </div>}
        {fx?.ghostRight !== undefined && fx.ghostRight !== null && !single && <div className="ghost" data-kind={variant} data-fx-id={fx.id} inert aria-hidden="true"
          data-side="right" style={{ '--ms': fx.ms + 'ms' } as CSSProperties}>
          <Canvas mode={mode} x={SPREAD.canvas.right.x} side="right">{fx.ghostRight}</Canvas>
        </div>}
        {fx?.ghostRight !== undefined && fx.ghostRight !== null && single && <div className="ghost" data-kind={variant} data-fx-id={fx.id} inert aria-hidden="true"
          data-side="left" style={{ '--ms': fx.ms + 'ms' } as CSSProperties}>
          <Canvas mode={mode} x={SINGLE.canvas.x} side="left">{fx.ghostRight}</Canvas>
        </div>}
        {fx && (fx.variant === 'turn' || fx.variant === 'flurry') && <div className="leaves" key={fx.id} data-dir={fx.dir === 1 ? 'fwd' : 'back'}>
          {fx.variant === 'flurry' && <>
            <Leaf mode={mode} fx={fx} delay={0} blank/>
            <Leaf mode={mode} fx={fx} delay={110} blank/>
          </>}
          <Leaf mode={mode} fx={fx} delay={fx.variant === 'flurry' ? 230 : 0} front={fx.leafFront} back={fx.leafBack}/>
        </div>}

        {open && !retreating && <>
          {hasPrev && <button className="corner prev" onClick={props.onPrev} aria-label={props.prevLabel ?? 'Previous page'}><Arrow dir="left"/><span>{props.prevLabel ?? 'back'}</span></button>}
          {hasNext && <button className="corner next" onClick={props.onNext} aria-label={props.nextLabel ?? 'Next page'}><span>{props.nextLabel ?? 'next'}</span><Arrow dir="right"/></button>}
        </>}
        {state === 'closed' && <div className="cover-hint" data-mode={mode}>{coverHint}</div>}
      </div>
    </div>
    <span hidden data-lines={lines}/>
  </div>
}

function SinglePaper() {
  return <>
    <div className="single-base" aria-hidden="true"/>
    <div className="single-paper paper-lines" aria-hidden="true" style={{ '--pitch': SINGLE.canvas.k * LINE, '--top': SINGLE.canvas.top } as CSSProperties}/>
  </>
}

export function Arrow({ dir }: { dir: 'left' | 'right' }) {
  return <svg viewBox="0 0 60 28" width="44" height="21" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"
    style={dir === 'left' ? { transform: 'scaleX(-1)' } : undefined}>
    <path d="M3 17c9-6 20-8 35-5 6 1 11 2 17 2"/><path d="M45 5c5 4 9 7 12 9-4 3-8 6-13 9"/>
  </svg>
}
