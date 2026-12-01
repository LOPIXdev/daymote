import { useState } from 'react'
import { Composer } from './Composer'
import type { MemoryCreate } from './memories'
import { MediaComposer } from './MediaComposer'
import type { MediaTransfer } from './mediaTransfer'

const methods = ['Text', 'Dictation', 'Media'] as const
export function Capture({ visible, save, delivery, transfer, active }: {
  visible: boolean, save: (memory: MemoryCreate) => Promise<void>, delivery: (id: string) => string,
  transfer: MediaTransfer, active: () => boolean,
}) {
  const [method, setMethod] = useState<(typeof methods)[number]>('Text')
  return <section hidden={!visible} aria-label="Quick capture">
    {visible && <fieldset className="capture-methods"><legend>Capture method</legend>
      {methods.map(option => <button key={option} className="outlined" aria-pressed={method === option} onClick={() => setMethod(option)}>{option}</button>)}
    </fieldset>}
    <Composer visible={visible && method === 'Text'} save={save} delivery={delivery}/>
    <Composer visible={visible && method === 'Dictation'} save={save} delivery={delivery} dictation/>
    <MediaComposer visible={visible && method === 'Media'} active={active} transfer={transfer}/>
  </section>
}
