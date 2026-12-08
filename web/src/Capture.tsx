import { HandArrow } from './Hand'
import { useCallback, useRef } from 'react'
import { Composer } from './Composer'
import type { MemoryCreate } from './memories'
import { MediaComposer } from './MediaComposer'
import type { MediaTransfer } from './mediaTransfer'
import { captureLink, type CaptureTool } from './navigation'
import { ToolIcon } from './diary/Tray'

export const captureTools = [
  { tool: 'write', label: 'Write', hint: 'Lined paper and a pen' },
  { tool: 'record', label: 'Record audio', hint: 'A tape that really rolls' },
  { tool: 'photo', label: 'Photo', hint: 'A fresh instant print' },
  { tool: 'video', label: 'Video', hint: 'A frame of film' },
] as const

/**
 * The capture workspace. Every tool stays mounted, so a half-written thought, a chosen photo or a recording
 * review survives a visit to another tool or another page of the diary.
 */
export function Capture({ tool, visible, save, delivery, transfer, active, onSaved, onDirty, closeHref }: {
  tool: CaptureTool, visible: boolean, save: (memory: MemoryCreate) => Promise<void>, delivery: (id: string) => string,
  transfer: MediaTransfer, active: () => boolean, onSaved: () => void, onDirty: (dirty: boolean) => void, closeHref: string,
}) {
  const dirty = useRef(new Set<string>())
  const report = useCallback((name: string) => (isDirty: boolean) => {
    if (isDirty) dirty.current.add(name); else dirty.current.delete(name)
    onDirty(dirty.current.size > 0)
  }, [onDirty])
  const writeDirty = useCallback(report('write'), [report])
  const dictateDirty = useCallback(report('dictate'), [report])
  const recordDirty = useCallback(report('record'), [report])
  const photoDirty = useCallback(report('photo'), [report])
  const videoDirty = useCallback(report('video'), [report])
  const active_ = tool === 'dictate' ? 'write' : tool
  return <section className="capture-desk" hidden={!visible} aria-label="Quick capture" data-tool={tool}>
    {visible && <>
      <div className="tool-rail" role="group" aria-label="Capture method">
        {captureTools.map(entry => <a key={entry.tool} className="tool" href={captureLink(entry.tool)} data-tool={entry.tool}
          aria-current={active_ === entry.tool ? 'true' : undefined}><ToolIcon tool={entry.tool}/><b>{entry.label}</b><small>{entry.hint}</small></a>)}
      </div>
      <a className="sheet-close hand-link" href={closeHref}><HandArrow/><span>Back to the diary</span></a>
    </>}
    <div className="surface">
      <Composer visible={visible && tool === 'write'} save={save} delivery={delivery} onSaved={onSaved} onDirty={writeDirty}/>
      <Composer visible={visible && tool === 'dictate'} save={save} delivery={delivery} dictation onSaved={onSaved} onDirty={dictateDirty}/>
      <MediaComposer visible={visible && tool === 'record'} tool="record" active={active} transfer={transfer} onSaved={onSaved} onDirty={recordDirty}/>
      <MediaComposer visible={visible && tool === 'photo'} tool="photo" active={active} transfer={transfer} onSaved={onSaved} onDirty={photoDirty}/>
      <MediaComposer visible={visible && tool === 'video'} tool="video" active={active} transfer={transfer} onSaved={onSaved} onDirty={videoDirty}/>
      {visible && tool === 'write' && <a className="swap hand-link" href={captureLink('dictate')}>Dictate instead</a>}
      {visible && tool === 'dictate' && <a className="swap hand-link" href={captureLink('write')}>Type instead</a>}
    </div>
  </section>
}
