import { useLayoutEffect, useRef } from 'react'

export function OriginalPlayer({ kind, src, label, className, onReady, onError }: {
  kind: 'audio' | 'video', src: string, label: string, className?: string, onReady?: () => void, onError: () => void,
}) {
  const ref = useRef<HTMLMediaElement>(null)
  useLayoutEffect(() => {
    const player = ref.current
    return () => {
      if (!player) return
      player.pause()
      player.removeAttribute('src')
      player.load()
    }
  }, [])
  const common = { src, className, controls: true, preload: 'metadata', 'aria-label': label,
    onLoadedMetadata: onReady, onError }
  return kind === 'video' ? <video {...common} ref={node => { ref.current = node }} playsInline/>
    : <audio {...common} ref={node => { ref.current = node }}/>
}
