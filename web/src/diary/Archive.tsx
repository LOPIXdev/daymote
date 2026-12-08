import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { calendarDay } from '../navigation'
import { dayOfMonth, dayNumber, monthColor, monthKey, MONTHS, shortDate, weekdayShort } from './calendar'
import type { MonthState } from './useArchive'

type Props = {
  today: string
  selected?: string
  zone: string
  months: Record<string, MonthState>
  ensure: (key: string) => void
  retry: (key: string) => void
  online: boolean
  onPick: (day: string, origin: HTMLElement) => void
  /** Whether the diary is open to a day. Today and the selected day stay marked even when empty. */
  className?: string
  /** Narrow screens: the archive is a closed drawer until opened. */
  drawer?: boolean
  onClose?: () => void
}

const FIRST_YEAR = 2000
const pad = (n: number) => String(n).padStart(2, '0')

export function Archive({ today, selected, months, ensure, retry, online, onPick, className, drawer, onClose }: Props) {
  const open_ = (className ?? '').includes('open')
  const focusYear = Number((selected ?? today).slice(0, 4))
  const [year, setYear] = useState(focusYear)
  const [openKey, setOpenKey] = useState<string | undefined>(monthKey(selected ?? today))
  const lastSelected = useRef(selected)
  const currentYear = Number(today.slice(0, 4))
  const currentMonth = Number(today.slice(5, 7))

  // When the diary moves to a date from elsewhere, bring that date's folder into view.
  useEffect(() => {
    if (selected && selected !== lastSelected.current) {
      setYear(Number(selected.slice(0, 4)))
      setOpenKey(monthKey(selected))
    }
    lastSelected.current = selected
  }, [selected])
  useEffect(() => { if (openKey && online) ensure(openKey) }, [openKey, online, ensure])
  useEffect(() => {
    if (!selected) return
    document.querySelector('.archive [data-selected="true"]')?.scrollIntoView({ block: 'nearest', behavior: 'auto' })
  }, [selected, openKey])

  function changeYear(next: number) {
    const target = Math.min(currentYear, Math.max(FIRST_YEAR, next))
    setYear(target)
    setOpenKey(`${target}-${pad(target === currentYear ? currentMonth : 12)}`)
  }

  const keys = useMemo(() => {
    const last = year === currentYear ? currentMonth : 12
    return Array.from({ length: last }, (_, i) => `${year}-${pad(last - i)}`)
  }, [year, currentYear, currentMonth])

  return <nav className={'archive ' + (className ?? '')} aria-label="Journal archive" inert={drawer && !open_}>
    <header className="archive-head">
      <span className="archive-title">Archive</span>
      <button className="archive-close" onClick={onClose} aria-label="Close the archive">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M5 5c5 4 9 9 14 14M19 5C14 9 10 14 5 19"/></svg>
      </button>
    </header>
    <button className="today-tab" data-selected={selected === today || undefined} onClick={event => onPick(today, event.currentTarget)}
      aria-current={selected === today ? 'date' : undefined}>
      <span className="today-sun" aria-hidden="true"/>
      <span><b>Today</b><small>{weekdayShort(today)}, {shortDate(today)}</small></span>
    </button>

    <div className="years" role="group" aria-label="Year">
      <button onClick={() => changeYear(year - 1)} disabled={year <= FIRST_YEAR} aria-label={`Previous year, ${year - 1}`}>‹</button>
      <strong aria-live="polite">{year}</strong>
      <button onClick={() => changeYear(year + 1)} disabled={year >= currentYear} aria-label={`Next year, ${year + 1}`}>›</button>
    </div>

    <ol className="files">
      {keys.map(key => {
        const open = openKey === key
        const state = months[key]
        const entries = Object.entries(state?.days ?? {})
        const total = entries.reduce((sum, [, n]) => sum + n, 0)
        const sheetId = 'month-' + key
        const days = new Set(Object.keys(state?.days ?? {}))
        if (open && key === monthKey(today)) days.add(today)
        if (open && selected && monthKey(selected) === key) days.add(selected)
        const list = [...days].sort((a, b) => dayNumber(b) - dayNumber(a))
        const label = MONTHS[Number(key.slice(5, 7)) - 1]
        return <li key={key} className="folder" data-open={open || undefined} style={{ '--c': monthColor(key), '--n': keys.indexOf(key) } as CSSProperties}>
          <h2>
            <button className="folder-tab" aria-expanded={open} aria-controls={sheetId} onClick={() => setOpenKey(open ? undefined : key)}>
              <span className="month">{label}</span>
              <span className="tally" aria-hidden="true">{state?.status === 'ready' ? (total || '·') : state?.status === 'loading' ? '…' : ''}</span>
              <span className="visually-hidden">{state?.status === 'ready' ? `, ${total} ${total === 1 ? 'memory' : 'memories'}` : ''}</span>
            </button>
          </h2>
          <div className="sheet" id={sheetId} role="region" aria-label={`${label} ${year}`} inert={!open}>
            <div className="sheet-inner">
              {state?.status === 'loading' && !list.length && <p className="note" role="status">Opening the folder…</p>}
              {state?.status === 'error' && <p className="note" role="alert">Could not read this month. <button className="link" onClick={() => retry(key)}>Try again</button></p>}
              {state?.status === 'ready' && !list.length && <p className="note">No memories filed this month.</p>}
              <ul className="slips">
                {list.map((day, index) => {
                  const n = state?.days[day] ?? 0
                  const isSelected = selected === day
                  return <li key={day} style={{ '--i': index } as CSSProperties}>
                    <button className="slip" data-selected={isSelected} data-today={day === today || undefined} data-empty={n === 0 || undefined}
                      aria-current={isSelected ? 'date' : undefined} onClick={event => onPick(day, event.currentTarget)}
                      aria-label={`${weekdayShort(day)} ${dayOfMonth(day)} ${label}${day === today ? ', today' : ''}${n ? `, ${n} ${n === 1 ? 'memory' : 'memories'}` : ''}`}>
                      <span className="wd">{weekdayShort(day)}</span>
                      <span className="dn">{dayOfMonth(day)}</span>
                      <span className="dots" aria-hidden="true">{Array.from({ length: Math.min(n, 5) }, (_, i) => <i key={i}/>)}</span>
                    </button>
                  </li>
                })}
              </ul>
              {state?.truncated && <p className="note">Showing the first part of a very full month.</p>}
            </div>
          </div>
        </li>
      })}
    </ol>

    <label className="jump">
      <span>Jump to a date</span>
      <input type="date" min="0001-01-01" max={today} aria-label="Journal day" value={selected ?? ''}
        onChange={event => {
          const value = event.currentTarget.value
          if (calendarDay(value) && value <= today) onPick(value, event.currentTarget)
        }}/>
    </label>
  </nav>
}
