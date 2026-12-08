import { captureLink, type CaptureTool } from '../navigation'

export function ToolIcon({ tool }: { tool: CaptureTool }) {
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
  return <svg className="tool-icon" viewBox="0 0 48 48" width="34" height="34" aria-hidden="true" focusable="false" {...common}>
    {tool === 'write' || tool === 'dictate' ? <><path d="M10 38l3-9L33 9l6 6-20 20z"/><path d="M28 14l6 6M10 38l9-3"/></> : null}
    {tool === 'record' ? <><rect x="6" y="12" width="36" height="24" rx="4"/><circle cx="17" cy="24" r="5" fill="currentColor" fillOpacity=".18"/><circle cx="31" cy="24" r="5" fill="currentColor" fillOpacity=".18"/><path d="M17 31h14"/></> : null}
    {tool === 'photo' ? <><rect x="8" y="7" width="32" height="36" rx="3"/><rect x="12" y="11" width="24" height="22" fill="currentColor" fillOpacity=".16"/><circle cx="21" cy="19" r="3"/><path d="M12 29l8-7 6 5 4-3 6 5"/></> : null}
    {tool === 'video' ? <><rect x="6" y="10" width="36" height="28" rx="3"/><path d="M6 17h36M6 31h36M13 10v7M23 10v7M33 10v7M13 31v7M23 31v7M33 31v7"/><path d="M20 21l9 3-9 3z" fill="currentColor" stroke="none"/></> : null}
  </svg>
}

const tools: { tool: CaptureTool, label: string }[] = [
  { tool: 'write', label: 'Write' }, { tool: 'record', label: 'Record' }, { tool: 'photo', label: 'Photo' }, { tool: 'video', label: 'Video' },
]

/** The stationery tray on the desk. Every capture method is one tap away, with no menu in between. */
export function Tray({ current, inert }: { current?: CaptureTool, inert?: boolean }) {
  return <nav className="tray" aria-label="Capture" inert={inert}>
    {tools.map(entry => <a key={entry.tool} className="tray-tool" data-tool={entry.tool} href={captureLink(entry.tool)}
      aria-current={current === entry.tool || (entry.tool === 'write' && current === 'dictate') ? 'true' : undefined}
      aria-label={entry.tool === 'record' ? 'Record audio' : entry.label}>
      <ToolIcon tool={entry.tool}/><span>{entry.label}</span></a>)}
  </nav>
}
