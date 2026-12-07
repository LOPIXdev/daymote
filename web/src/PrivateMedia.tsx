import { useEffect, useRef, useState } from 'react'
import { requiresLogin } from './api'
import { safeFilename } from './mediaFormats'
import { assetLabels, type AssetMetadata } from './memories'
import { OriginalPlayer } from './OriginalPlayer'
import { originalPath, readOriginal } from './privateOriginal'
import { readMemory } from './records'
import { Cassette, FilmFrame, Polaroid } from './diary/Frames'
import type { PlaybackAccess } from './usePlaybackAccess'

type Props = { memoryId: string, asset: AssetMetadata, access: PlaybackAccess }
export type Skin = { caption?: string, stamp?: string }

function Photo({ memoryId, asset, access, skinned }: Props & { skinned: boolean }) {
  const region = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const observable = typeof IntersectionObserver !== 'undefined'

  useEffect(() => {
    if (!observable || !region.current) return
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: '160px' })
    observer.observe(region.current)
    return () => observer.disconnect()
  }, [observable])

  return <div className="journal-photo" ref={region}>
    {!near && !observable && <button className="outlined" onClick={() => setNear(true)}>Load photo</button>}
    {near && <PhotoOriginal memoryId={memoryId} asset={asset} access={access} skinned={skinned}/>}
  </div>
}

function PhotoOriginal({ memoryId, asset, access, skinned }: Props & { skinned: boolean }) {
  const { csrf, active, expire } = access
  const [retry, setRetry] = useState(0)
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!active()) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    setFailed(false)
    setUrl('')
    void readOriginal(csrf, memoryId, asset, controller.signal).then(blob => {
      if (controller.signal.aborted || !active()) return
      objectUrl = URL.createObjectURL(blob)
      setUrl(objectUrl)
    }).catch(error => {
      if (controller.signal.aborted || !active()) return
      if (requiresLogin(error)) expire()
      else setFailed(true)
    })
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [active, asset, csrf, expire, memoryId, retry])

  if (failed) return <><p role="status">Photo unavailable. It may have been removed or this browser may be unable to display it.</p>
    <button className="outlined" onClick={() => setRetry(value => value + 1)}>Retry photo</button></>
  const [zoom, setZoom] = useState(false)
  const viewer = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (zoom) viewer.current?.showModal() }, [zoom])
  if (!url) return <p role="status">Loading photo…</p>
  const alt = `Original photo ${asset.display_filename}`
  if (!skinned) return <img src={url} alt={alt} decoding="async" onError={() => setFailed(true)}/>
  return <>
    <button type="button" className="print-hit" onClick={() => setZoom(true)} aria-label={`Expand ${alt}`}>
      <img src={url} alt={alt} decoding="async" onError={() => setFailed(true)}/>
    </button>
    {zoom && <dialog ref={viewer} className="lightbox" aria-label="Photo viewer" onClose={() => setZoom(false)}
      onClick={event => { if (event.target === event.currentTarget) viewer.current?.close() }}>
      <img src={url} alt={alt}/>
      <button type="button" className="lightbox-close" onClick={() => viewer.current?.close()}>Close photo</button>
    </dialog>}
  </>
}

function Stream({ memoryId, asset, access, detail, onPlaying }: Props & { detail: boolean, onPlaying?: (playing: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const [granted, setGranted] = useState(false)
  const [playingState, setPlayingState] = useState<'loading' | 'ready' | 'error'>('loading')
  const path = '/api/v1' + originalPath(memoryId, asset.id)
  const { controlled, register, active, csrf, expire } = access
  const { id, mime_type, size_bytes } = asset
  const failed = playingState === 'error'
  useEffect(() => {
    setGranted(false)
    if (!open || !controlled || failed || !active()) return
    // Browser decoders may still have bytes from a prior playback of this URL.
    // Authorize the current original before mounting a new native element.
    const controller = new AbortController()
    let unregister: (() => void) | undefined
    void readMemory(csrf, memoryId, controller.signal).then(record => {
      if (controller.signal.aborted || !active()) return
      if (!record.assets.some(asset => asset.id === id && asset.mime_type === mime_type && asset.size_bytes === size_bytes)) {
        setPlayingState('error')
        return
      }
      unregister = register(path)
      setGranted(true)
    }).catch(error => {
      if (controller.signal.aborted || !active()) return
      if (requiresLogin(error)) expire()
      else setPlayingState('error')
    })
    return () => { controller.abort(); unregister?.() }
  }, [active, controlled, csrf, expire, failed, id, memoryId, mime_type, open, path, register, size_bytes])
  const label = assetLabels[asset.kind]
  if (!controlled) return <p>Playback needs the Daymote service worker. Reload the app online when it is ready.
    {detail ? ' You can also download the original below.' : ' Open entry detail to download the original.'}</p>
  if (!open || playingState === 'error') return <>
    {playingState === 'error' && <p role="status">Playback unavailable. The original may have been removed or this browser may be unable to play it.</p>}
    <button className="outlined" onClick={() => { setPlayingState('loading'); setOpen(true) }}>{playingState === 'error' ? `Retry ${label.toLowerCase()} player` : `Open ${label.toLowerCase()} player`}</button>
  </>
  return <div className="journal-player">
    {granted && <OriginalPlayer kind={asset.kind === 'video' ? 'video' : 'audio'} src={path} label={`${label} original`}
      onReady={() => setPlayingState('ready')} onError={() => setPlayingState('error')} onPlayingChange={onPlaying}/>}
    {playingState === 'loading' && <p role="status">Loading {label.toLowerCase()}…</p>}
    <button onClick={() => { setOpen(false); setPlayingState('loading'); onPlaying?.(false) }}>Close {label.toLowerCase()} player</button>
  </div>
}

function Download({ memoryId, asset, access }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const operation = useRef<{ controller: AbortController, url?: string } | null>(null)
  function release() {
    const current = operation.current
    operation.current = null
    current?.controller.abort()
    if (current?.url) URL.revokeObjectURL(current.url)
  }
  useEffect(() => release, [])

  async function download() {
    if (operation.current || !access.active()) return
    const current = { controller: new AbortController(), url: undefined as string | undefined }
    operation.current = current
    setBusy(true)
    setError(false)
    try {
      const blob = await readOriginal(access.csrf, memoryId, asset, current.controller.signal)
      if (current.controller.signal.aborted || !access.active()) return
      current.url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = current.url
      link.download = safeFilename(asset.display_filename) ? asset.display_filename : 'Daymote original'
      document.body.append(link)
      try { link.click() } finally { link.remove() }
      // Give the browser time to take ownership of the Blob. Navigation also releases it.
      window.setTimeout(() => { if (operation.current === current) { release(); setBusy(false) } }, 1000)
    } catch (cause) {
      if (current.controller.signal.aborted || !access.active()) return
      release()
      setBusy(false)
      if (requiresLogin(cause)) access.expire()
      else setError(true)
    } finally {
      if (!current.url && operation.current === current) { release(); setBusy(false) }
    }
  }

  return <div>
    <button onClick={() => { void download() }} disabled={busy}>{busy ? 'Preparing original…' : 'Download original'}</button>
    {error && <p role="alert">Could not download this original. Refresh the entry and try again.</p>}
  </div>
}

function SkinnedAudio({ memoryId, asset, access, detail, skin, stamp }: Props & { detail: boolean, skin: Skin, stamp: string }) {
  const [playing, setPlaying] = useState(false)
  return <Cassette seed={asset.id} label={skin.caption ?? 'Voice memory'} sub={stamp} playing={playing}>
    <Stream memoryId={memoryId} asset={asset} access={access} detail={detail} onPlaying={setPlaying}/>
  </Cassette>
}

export function PrivateMedia({ memoryId, asset, access, detail, skin, stamp = '' }: Props & { detail: boolean, skin?: Skin, stamp?: string }) {
  const body = !skin ? (asset.kind === 'image' ? <Photo memoryId={memoryId} asset={asset} access={access} skinned={false}/>
    : <Stream memoryId={memoryId} asset={asset} access={access} detail={detail}/>)
    : asset.kind === 'image' ? <Polaroid seed={asset.id} caption={skin.caption}><Photo memoryId={memoryId} asset={asset} access={access} skinned/></Polaroid>
      : asset.kind === 'audio' ? <SkinnedAudio memoryId={memoryId} asset={asset} access={access} detail={detail} skin={skin} stamp={stamp}/>
        : <FilmFrame seed={asset.id} label={skin.caption ?? 'Video memory'}><Stream memoryId={memoryId} asset={asset} access={access} detail={detail}/></FilmFrame>
  return <li className="journal-asset" data-kind={asset.kind} data-skinned={skin ? '' : undefined}>
    {(!skin || detail) && <div className="asset-meta"><strong>{assetLabels[asset.kind]}</strong><span>{asset.mime_type}</span>
      {detail && <><span>{asset.display_filename}</span><span>{asset.size_bytes.toLocaleString('en-GB')} bytes</span></>}
    </div>}
    {body}
    {detail && <Download memoryId={memoryId} asset={asset} access={access}/>}
  </li>
}
