import { useCallback, useEffect, useRef, useState } from 'react'
import { requiresLogin } from '../api'
import { journalDay } from '../memories'
import { listRange } from '../records'
import type { Session } from '../session'
import { monthRange } from './calendar'

export type MonthState = { status: 'loading' | 'ready' | 'error', days: Record<string, number>, truncated: boolean }

/**
 * Month summaries derived from the existing range query. A month is read only when its folder is opened,
 * one calendar month at a time, and never fabricated: a day appears only when the journal holds entries for it.
 */
export function useArchive(session: Session, online: boolean, active: () => boolean, expire: () => void) {
  const [months, setMonths] = useState<Record<string, MonthState>>({})
  // Callers pass inline values. Reading them through a ref keeps load, ensure and refresh referentially stable,
  // so effects that depend on them cannot re-trigger a read on every render.
  const latest = useRef({ session, online, active, expire })
  latest.current = { session, online, active, expire }
  const controllers = useRef(new Map<string, AbortController>())
  const loaded = useRef(new Set<string>())
  // A month that failed is retried only by an explicit retry or when the connection returns, never by a render.
  const failed = useRef(new Set<string>())

  const load = useCallback((key: string) => {
    const { session, online, active, expire } = latest.current
    if (!online || !active()) return
    controllers.current.get(key)?.abort()
    failed.current.delete(key)
    const controller = new AbortController()
    controllers.current.set(key, controller)
    setMonths(old => ({ ...old, [key]: { status: 'loading', days: old[key]?.days ?? {}, truncated: false } }))
    const { from, to } = monthRange(key)
    listRange(session.csrf, from, to, controller.signal).then(result => {
      if (controller.signal.aborted || !active()) return
      const days: Record<string, number> = {}
      for (const record of result.items) {
        const day = journalDay(record.captured_at, result.zone)
        if (day >= from && day <= to) days[day] = (days[day] ?? 0) + 1
      }
      loaded.current.add(key)
      setMonths(old => ({ ...old, [key]: { status: 'ready', days, truncated: result.truncated } }))
    }).catch(cause => {
      if (controller.signal.aborted || !latest.current.active()) return
      controllers.current.delete(key)
      failed.current.add(key)
      if (requiresLogin(cause)) { expire(); return }
      setMonths(old => ({ ...old, [key]: { status: 'error', days: old[key]?.days ?? {}, truncated: false } }))
    })
  }, [])

  /** Read a month the first time it opens. */
  const ensure = useCallback((key: string) => { if (!loaded.current.has(key) && !controllers.current.has(key) && !failed.current.has(key)) load(key) }, [load])
  /** Re-read a month that was already opened, for example after a new capture arrived. */
  const refresh = useCallback((key: string) => { if (loaded.current.has(key) || controllers.current.has(key)) load(key) }, [load])
  useEffect(() => { if (online) failed.current.clear() }, [online])
  useEffect(() => () => { for (const controller of controllers.current.values()) controller.abort() }, [])

  const retry = load
  return { months, ensure, refresh, retry }
}
