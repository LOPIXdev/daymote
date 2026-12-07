import { useState } from 'react'
import { Cassette, FilmFrame, Polaroid } from './Frames'
import { samples } from './art'
import { entryAtoms, type AssetView, type EntryView } from './Journal'
import type { Mode } from './geometry'
import type { Atom } from './pages'

function SampleAudio({ id, label, stamp }: { id: string, label: string, stamp: string }) {
  const [playing, setPlaying] = useState(false)
  return <Cassette seed={id} label={label} sub={stamp} playing={playing}>
    <audio className="sample-player" controls preload="metadata" src={samples.hum} aria-label="Sample tone, a synthetic demonstration sound"
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}/>
  </Cassette>
}

const photo = (id: string, src: string, alt: string): AssetView => ({ id, kind: 'image', node: stamp => <ul className="media-ul"><li className="journal-asset" data-skinned="">
  <Polaroid seed={id} caption={stamp}><img src={src} alt={alt} width="240" height="300" loading="lazy"/></Polaroid></li></ul> })

const voice = (id: string): AssetView => ({ id, kind: 'audio', node: stamp => <ul className="media-ul"><li className="journal-asset" data-skinned="">
  <SampleAudio id={id} label="Voice memory" stamp={stamp}/></li></ul> })

const clip = (id: string): AssetView => ({ id, kind: 'video', node: stamp => <ul className="media-ul"><li className="journal-asset" data-skinned="">
  <FilmFrame seed={id} label={`Clip · ${stamp}`}><video className="sample-player" controls preload="metadata" playsInline src={samples.dusk}
    aria-label="Sample clip, a synthetic demonstration video"/></FilmFrame></li></ul> })

const sampleEntries: EntryView[] = [
  { id: 'sample-1', time: '07:42', where: 'Sample · Text', tone: 'ok', status: 'Sample', assets: [photo('sample-morning', samples.morning, 'Synthetic illustration of a coffee cup on a sunny window sill')],
    text: 'Woke before the alarm. Coffee on the window sill, the whole street smells of toast. A small, good morning.', note: null },
  { id: 'sample-2', time: '09:15', where: 'Sample · Audio recording', tone: 'ok', status: 'Sample', assets: [voice('sample-hum')],
    text: 'Thinking out loud on the walk to the tram.', note: null },
  { id: 'sample-3', time: '12:30', where: 'Sample · Photo', tone: 'ok', status: 'Sample', assets: [photo('sample-flowers', samples.flowers, 'Synthetic illustration of flowers on a market table')],
    text: 'Bought too many flowers again. The market lady says the peonies are late this year. I do not mind at all, the whole kitchen looks like a painting now.', note: null },
  { id: 'sample-4', time: '17:55', where: 'Sample · Video', tone: 'ok', status: 'Sample', assets: [clip('sample-dusk')],
    text: 'Dusk from the roof. Five seconds is all I needed.', note: null },
  { id: 'sample-5', time: '18:20', where: 'Sample · Photo', tone: 'ok', status: 'Sample', assets: [photo('sample-sunset', samples.sunset, 'Synthetic illustration of a sunset over rooftops')],
    text: '', note: 'The city did its orange thing again.' },
  { id: 'sample-6', time: '22:05', where: 'Sample · Text', tone: 'ok', status: 'Sample', assets: [],
    text: 'Tired in the good way. Cooked something simple, called nobody, read three pages and fell asleep over the fourth. Tomorrow I want to walk to the river, with or without a plan. Either feels fine.',
    note: 'Remember to ring grandma on Sunday.' },
]

const badge = 'Demonstration only. Every memory here is synthetic and nothing on these pages is stored in your journal. The prints are illustrations, the tone and the clip are generated, and the players really play.'

export function sampleAtoms(mode: Mode): Atom[] {
  const head: Atom = { key: 'sample:head', lines: 4, render: () => <header className="day-head sample-head">
    <p className="t-caps">Sample diary · a made-up day</p>
    <h2 className="t-title">A very ordinary Saturday</h2>
  </header> }
  const note: Atom = { key: 'sample:badge', text: badge, cls: 't-note', gap: 1,
    render: ({ chunk }) => <p className="t-note demo-badge" role="note">{chunk}</p> }
  return [head, note, ...sampleEntries.flatMap(entry => entryAtoms(entry, mode))]
}
