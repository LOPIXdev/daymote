import type { ReactNode } from 'react'
import { CassetteArt } from './Frames'
import { art } from './art'
import { SPREAD, type Mode } from './geometry'
import { measureLines } from './measure'
import type { Atom } from './pages'

const textAtom = (key: string, text: string, cls: string, extra: Partial<Atom> = {}): Atom => ({
  key, text, cls, ...extra,
  render: ({ chunk }) => cls === 't-title' ? <h2 className={cls}>{chunk}</h2> : cls === 't-sub' ? <h3 className={cls}>{chunk}</h3> : <p className={cls}>{chunk}</p>,
})

export type DoodleName = 'spark' | 'tray' | 'pencil' | 'pen' | 'tape' | 'prints' | 'tabs' | 'ribbons' | 'wait'

export function Doodle({ name }: { name: DoodleName }) {
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
  return <svg className="doodle" viewBox="0 0 120 100" aria-hidden="true" focusable="false" {...common}>
    {name === 'spark' && <><path d="M60 14v18M60 68v18M22 50h18M80 50h18M34 24l12 12M74 64l12 12M86 24 74 36M46 64 34 76"/><circle cx="60" cy="50" r="9" fill="var(--sun)" stroke="none"/></>}
    {name === 'tray' && <><path d="M16 56h24l6 12h28l6-12h24v28H16z"/><path d="M34 20h52v36H34z" transform="rotate(-4 60 38)"/><path d="M44 32h32M44 42h22" transform="rotate(-4 60 38)"/></>}
    {name === 'pencil' && <><path d="M24 80 30 58 80 14l16 16-50 44z"/><path d="M72 22l16 16M30 58l16 16"/><path d="M22 90h70" strokeDasharray="2 8"/></>}
    {name === 'pen' && <><path d="M18 78c14-10 26-6 32-16s2-24 14-34c12-8 30-2 30-2"/><path d="M82 24l14 8-10 12z" fill="var(--berry)" stroke="none"/><path d="M20 90c20-6 50-6 80 0"/></>}
    {name === 'tape' && <g transform="translate(0 4)"><rect x="10" y="22" width="100" height="60" rx="8" fill="#fff8" /><circle cx="42" cy="52" r="12"/><circle cx="78" cy="52" r="12"/><path d="M42 40h36M34 74h52"/></g>}
    {name === 'prints' && <><rect x="14" y="26" width="48" height="58" rx="3" fill="#fffdf6" transform="rotate(-7 38 55)"/><rect x="22" y="34" width="32" height="34" fill="var(--sun)" stroke="none" transform="rotate(-7 38 55)"/><rect x="56" y="14" width="52" height="38" rx="3" fill="#2f2a34" transform="rotate(5 82 33)"/><path d="m76 26 14 7-14 7z" fill="#fff" stroke="none" transform="rotate(5 82 33)"/></>}
    {name === 'tabs' && <><rect x="8" y="14" width="64" height="20" rx="3" fill="var(--sun)"/><rect x="14" y="38" width="72" height="20" rx="3" fill="var(--coral)"/><rect x="20" y="62" width="80" height="20" rx="3" fill="var(--berry)"/><path d="M40 74h28" stroke="#fffbe9"/></>}
    {name === 'ribbons' && <><path d="M30 8v70l12-12 12 12V8z" fill="#cfa86a"/><path d="M68 8v70l12-12 12 12V8z" fill="var(--berry)"/></>}
    {name === 'wait' && <><path d="M30 70h60a16 16 0 0 0 2-32 24 24 0 0 0-46-4 18 18 0 0 0-16 36z"/><path d="M60 44v14l9 5"/></>}
  </svg>
}

/** An illustration beside a short explanation on a spread, stacked on a single page. */
function step(mode: Mode, key: string, ill: ReactNode, head: string, body: string): Atom[] {
  if (mode === 'spread') {
    const wide = SPREAD.canvas.w - 176
    const lines = Math.max(5, measureLines('t-sub', head, wide) + measureLines('t-hand', body, wide))
    return [{ key, lines, gap: 1, render: () => <div className="step row"><div className="ill">{ill}</div>
      <div className="words"><h3 className="t-sub">{head}</h3><p className="t-hand">{body}</p></div></div> }]
  }
  return [
    { key: key + ':i', lines: 4, render: () => <div className="step-ill">{ill}</div> },
    textAtom(key + ':h', head, 't-sub', { keep: true }),
    textAtom(key + ':t', body, 't-hand', { gap: 1 }),
  ]
}

export function aboutAtoms(mode: Mode): Atom[] {
  return [
    textAtom('about:eyebrow', 'About Daymote', 't-caps'),
    textAtom('about:title', 'A diary for the day you’re actually having.', 't-title', { gap: 1 }),
    textAtom('about:p1', 'Daymote keeps the small stuff. A line typed on the tram. A voice note on the way home. A photo of the sky you almost walked past.', 't-hand', { gap: 1 }),
    textAtom('about:p2', 'It never asks you to be a writer. Say it, snap it, drop it in, and carry on. The pages arrange themselves one day at a time, in the order things happened.', 't-hand', { gap: 1 }),
    textAtom('about:p3', 'Everything stays yours: your words, your originals, your private notebook.', 't-hand', { gap: 1 }),
    { key: 'about:sign', lines: 3, render: () => <p className="signoff">with ink and sunsets,<br/><b>your Daymote</b></p> },
    textAtom('about:promises', 'Three promises, written on the first page.', 't-title', { pageBreak: true, gap: 1 }),
    ...step(mode, 'about:s1', <Doodle name="spark"/>, 'Minimum effort, maximum expression.', 'A line, a voice, a photo. However little you have is enough to remember the day.'),
    ...step(mode, 'about:s2', <Doodle name="tray"/>, 'Capture first, organize later.', 'Put it down now. Tidy it later, or never. Nothing is lost while you decide.'),
    ...step(mode, 'about:s3', <Doodle name="pen"/>, 'AI edits your words. It never writes your life.', 'Suggestions are optional proposals. You read them, then accept or keep your own words. Your original always stays.'),
  ]
}

export function howToAtoms(mode: Mode): Atom[] {
  const mini = <div className="mini-cassette"><CassetteArt playing={false}/></div>
  return [
    textAtom('how:eyebrow', 'How to use', 't-caps'),
    textAtom('how:title', 'Everything in a diary takes a minute.', 't-title', { gap: 1 }),
    ...step(mode, 'how:write', <Doodle name="pencil"/>, 'Write a memory', 'Open Write on the tray below the notebook, type or dictate a thought, then press Send. Ctrl + Enter works too. It lands on today’s page.'),
    ...step(mode, 'how:record', mini, 'Record your voice', 'Press Record and talk. A real timer counts while the tape rolls. Stop, listen back, add a note, then send.'),
    ...step(mode, 'how:media', <Doodle name="prints"/>, 'Add a photo or a video', 'Choose a file, use the camera, paste a screenshot or drop a file on the desk. Photos become prints, clips become film frames.'),
    ...step(mode, 'how:days', <Doodle name="tabs"/>, 'Visit another day', 'Open a month folder on the left edge and pick a day, or jump to any date. Turn pages with the corners or the arrow keys.'),
    ...step(mode, 'how:refined', <Doodle name="ribbons"/>, 'Original or refined', 'The two ribbons on the right edge flip between your own words and refined versions. Refining is always your call, and the original stays.'),
    ...step(mode, 'how:offline', <Doodle name="wait"/>, 'No signal? No problem.', 'Memories wait on this device, marked Pending, until the service confirms them. Pending is never shown as done.'),
    textAtom('how:end', 'Now go and have a day.', 't-title', { gap: 0 }),
  ]
}

export const emblemSticker = () => <img className="sticker-emblem" src={art.emblem} alt="" width="120" height="121"/>
