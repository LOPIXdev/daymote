import { useEffect, useMemo, useState } from 'react'
import { MediaTransfer } from './mediaTransfer'
import type { Session } from './session'

type Snapshot = Awaited<ReturnType<MediaTransfer['snapshot']>>

export function useMediaDelivery(session: Session, report: (error: unknown) => void, finalized: () => void) {
  const transfer = useMemo(() => new MediaTransfer(session, report, finalized), [session, report, finalized])
  const [snapshot, setSnapshot] = useState<Snapshot>()
  useEffect(() => {
    let live = true, reading = false, dirty = false
    async function update() {
      dirty = true
      if (reading) return
      reading = true
      try {
        while (live && dirty) {
          dirty = false
          const result = await transfer.snapshot()
          if (live) setSnapshot(result)
        }
      } catch (error) { if (live) report(error) }
      finally { reading = false }
    }
    const unsubscribe = transfer.subscribe(() => { void update() })
    const stop = transfer.start()
    void update()
    return () => { live = false; unsubscribe(); stop() }
  }, [report, transfer])
  return { transfer, jobs: snapshot?.jobs ?? [], lastSynced: snapshot?.lastSynced, ready: !!snapshot }
}
