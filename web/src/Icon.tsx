const paths = {
  capture: 'M5 19l4-1 11-11-3-3L6 15l-1 4Zm9-12 3 3',
  inbox: 'M3 13l3-8h12l3 8v6H3v-6Zm0 0h5l2 3h4l2-3h5',
  lock: 'M6 10h12v10H6z M8 10V7a4 4 0 0 1 8 0v3',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  exit: 'M10 4H5v16h5m-1-8h12m-5-5 5 5-5 5',
  check: 'm4 12 5 5L20 6',
  clock: 'M12 5v7l4 2 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  copy: 'M8 8h12v13H8z M16 8V3H3v13h5',
}
export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>
}

export function Mark() {
  return <svg aria-hidden="true" width="38" height="38" viewBox="0 0 40 40">
    <rect width="40" height="40" rx="12" fill="#354c3c"/>
    <path fill="#eff3d1" d="M11 22c0-6 8-13 17-15 1 8 3 16-3 22a8.3 8.3 0 0 1-14-7Z"/>
    <path d="M11 33c2-7 6-13 12-19" stroke="#354c3c" strokeWidth="2" fill="none"/>
  </svg>
}
