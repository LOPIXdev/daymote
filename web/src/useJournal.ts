import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, requiresLogin } from './api'
import { DEFAULT_JOURNAL_ZONE, journalDay, type MemoryRecord } from './memories'
import type { Route } from './navigation'
import { listDay, readJournalZone, readMemory } from './records'
import { rememberJournalZone, type Session } from './session'

type DaySnapshot = { day: string, zone: string, items: MemoryRecord[] }
type ReadStatus = 'loading' | 'ready' | 'error' | 'missing'

export function useJournal(route: Route, session: Session, online: boolean, active: () => boolean, expire: () => void) {
  const confirmedZone = useRef(session.journalZone ?? null)
  const [zone, setZone] = useState(session.journalZone ?? DEFAULT_JOURNAL_ZONE)
  const [clock, setClock] = useState(() => new Date())
  const [snapshot, setSnapshot] = useState<DaySnapshot>()
  const [detail, setDetail] = useState<MemoryRecord>()
  const [read, setRead] = useState<{ key: string, status: ReadStatus }>()
  const [revision, setRevision] = useState(0)
  const request = useRef<AbortController | null>(null)
  const today = journalDay(clock, zone)
  const day = route.kind === 'today' ? today : route.kind === 'archive' ? route.day ?? today : undefined
  const id = route.kind === 'entry' ? route.id : undefined
  const currentEntryId = useRef(id)
  currentEntryId.current = id
  const key = day ?? id ?? 'zone'

  const refresh = useCallback(() => {
    request.current?.abort()
    setClock(new Date())
    setRevision(value => value + 1)
  }, [])

  useEffect(() => {
    const tick = window.setInterval(() => setClock(new Date()), 15000)
    const resume = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pageshow', resume)
    window.addEventListener('focus', resume)
    return () => {
      clearInterval(tick)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('focus', resume)
    }
  }, [refresh])

  useEffect(() => {
    if (!online || !active() || (!day && !id && confirmedZone.current)) return
    const controller = new AbortController()
    request.current = controller
    const live = () => !controller.signal.aborted && active()
    const applyZone = (result: string) => {
      if (!live()) return
      confirmedZone.current = result
      rememberJournalZone(session, result)
      setZone(result)
      setClock(new Date())
    }

    setRead({ key, status: 'loading' })
    async function load() {
      if (day) {
        const page = await listDay(session.csrf, day, controller.signal)
        if (!live()) return
        applyZone(page.zone)
        setSnapshot({ day, ...page })
      } else {
        if (!confirmedZone.current) {
          const probe = journalDay(new Date(), DEFAULT_JOURNAL_ZONE)
          applyZone(await readJournalZone(session.csrf, probe, controller.signal))
        }
        if (id && live()) {
          const record = await readMemory(session.csrf, id, controller.signal)
          if (live()) setDetail(record)
        }
      }
      if (live()) setRead({ key, status: 'ready' })
    }
    void load().catch(cause => {
      if (!live()) return
      if (requiresLogin(cause)) { expire(); return }
      if (id && cause instanceof ApiError && cause.status === 404) {
        removeRecord(id)
        setRead({ key, status: 'missing' })
      } else setRead({ key, status: 'error' })
    })
    return () => controller.abort()
  }, [active, day, expire, id, key, online, revision, session])

  function removeRecord(memoryId: string) {
    setSnapshot(old => old && { ...old, items: old.items.filter(item => item.id !== memoryId) })
    setDetail(old => old?.id === memoryId ? undefined : old)
  }

  const acknowledge = useCallback((record: MemoryRecord) => {
    setSnapshot(old => old && journalDay(record.captured_at, old.zone) === old.day
      ? { ...old, items: [...old.items.filter(item => item.id !== record.id), record] } : old)
    setDetail(old => old?.id === record.id || currentEntryId.current === record.id ? record : old)
    refresh()
  }, [refresh])

  return {
    zone, provisionalZone: confirmedZone.current === null, today, day, refresh, acknowledge, removeRecord,
    records: snapshot?.day === day && snapshot?.zone === zone ? snapshot.items : undefined,
    entry: id ? (detail?.id === id ? detail : snapshot?.items.find(item => item.id === id)) : undefined,
    status: read?.key === key ? read.status : 'loading',
  }
}
