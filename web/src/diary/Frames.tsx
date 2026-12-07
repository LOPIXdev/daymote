import type { CSSProperties, ReactNode } from 'react'
import { pick, range, seeded } from './hash'

const tapes = ['tape-sun', 'tape-rose', 'tape-sage', 'tape-plum'] as const
const cassetteColors = ['#e8743b', '#d9534f', '#b0396b', '#6f8f7a', '#e6b035', '#6b5ba6'] as const

/** Print, tape and tilt come from the media id, so reopening a day never rearranges it. */
export function look(seed: string) {
  const random = seeded(seed)
  return {
    tilt: range(random, -3.6, 3.6),
    nudge: range(random, -14, 14),
    tape: pick(random, tapes),
    tapeTilt: range(random, -9, 9),
    color: pick(random, cassetteColors),
    tilt2: range(random, -1.8, 1.8),
  }
}

export function Polaroid({ seed, caption, children, state, small = false }: {
  seed: string, caption?: string, children: ReactNode, state?: string, small?: boolean,
}) {
  const v = look(seed)
  const style = { '--tilt': v.tilt + 'deg', '--nudge': v.nudge + 'px', '--tape-tilt': v.tapeTilt + 'deg' } as CSSProperties
  return <figure className={'polaroid' + (small ? ' small' : '')} style={style} data-state={state}>
    <span className={'tape ' + v.tape} aria-hidden="true"/>
    <div className="print">{children}</div>
    {caption && <figcaption>{caption}</figcaption>}
  </figure>
}

export function CassetteArt({ playing }: { playing: boolean }) {
  return <svg className="cassette-art" viewBox="0 0 320 168" aria-hidden="true" focusable="false">
    <rect className="body" x="3" y="3" width="314" height="162" rx="16"/>
    <rect className="label" x="26" y="16" width="268" height="78" rx="6"/>
    <path className="rules" d="M38 46h244M38 66h244M38 84h160"/>
    <rect className="window" x="76" y="104" width="168" height="48" rx="24"/>
    <g className="reel" data-side="l" data-playing={playing || undefined}>
      <circle cx="112" cy="128" r="18"/><path d="M112 114v28M98 128h28M102 118l20 20M122 118l-20 20"/>
    </g>
    <g className="reel" data-side="r" data-playing={playing || undefined}>
      <circle cx="208" cy="128" r="18"/><path d="M208 114v28M194 128h28M198 118l20 20M218 118l-20 20"/>
    </g>
    <path className="tape-run" d="M130 138c18 8 42 8 60 0"/>
    <circle className="screw" cx="16" cy="16" r="4"/><circle className="screw" cx="304" cy="16" r="4"/>
    <circle className="screw" cx="16" cy="152" r="4"/><circle className="screw" cx="304" cy="152" r="4"/>
  </svg>
}

export function Cassette({ seed, label, sub, playing = false, children, state }: {
  seed: string, label: string, sub?: string, playing?: boolean, children: ReactNode, state?: string,
}) {
  const v = look(seed)
  const style = { '--c': v.color, '--tilt': v.tilt2 + 'deg', '--nudge': v.nudge * 0.6 + 'px' } as CSSProperties
  return <figure className="cassette" style={style} data-playing={playing || undefined} data-state={state}>
    <div className="shell">
      <CassetteArt playing={playing}/>
      <span className="label-text"><b>{label}</b>{sub && <small>{sub}</small>}</span>
    </div>
    <div className="deck">{children}</div>
  </figure>
}

export function FilmFrame({ seed, label, children, state }: { seed: string, label: string, children: ReactNode, state?: string }) {
  const v = look(seed)
  const style = { '--tilt': v.tilt2 + 'deg', '--nudge': v.nudge * 0.5 + 'px' } as CSSProperties
  return <figure className="film" style={style} data-state={state}>
    <div className="film-window">{children}</div>
    <figcaption>{label}</figcaption>
  </figure>
}
