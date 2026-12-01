import { useCallback, useEffect, useRef, useState } from 'react'
import type { Session } from './session'

export function usePlaybackAccess(session: Session, active: () => boolean, expire: () => void) {
  const [controlled, setControlled] = useState(() => !!navigator.serviceWorker?.controller)
  const players = useRef(new Map<string, number>())
  const register = useCallback((path: string) => {
    players.current.set(path, (players.current.get(path) ?? 0) + 1)
    return () => {
      const count = players.current.get(path) ?? 0
      if (count > 1) players.current.set(path, count - 1)
      else players.current.delete(path)
    }
  }, [])
  useEffect(() => {
    const worker = navigator.serviceWorker
    if (!worker) return
    const update = () => setControlled(!!worker.controller)
    const authorize = (event: MessageEvent) => {
      if (event.source !== worker.controller || !active() || !players.current.has(event.data?.path)) return
      if (event.data.kind === 'daymote-player-grant' && event.ports[0]) {
        event.ports[0].postMessage({ csrf: session.csrf, generation: session.generation })
        event.ports[0].close()
      } else if (event.data.kind === 'daymote-player-auth-failed' && event.data.generation === session.generation) expire()
    }
    worker.addEventListener('controllerchange', update)
    worker.addEventListener('message', authorize)
    update()
    return () => {
      worker.removeEventListener('controllerchange', update)
      worker.removeEventListener('message', authorize)
    }
  }, [active, expire, session])
  return { controlled, register, csrf: session.csrf, active, expire }
}

export type PlaybackAccess = ReturnType<typeof usePlaybackAccess>
