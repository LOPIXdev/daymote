import { art } from './diary/art'
import emblem from './diary/art/emblem.webp'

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

/** The Daymote emblem, used wherever a compact mark is more appropriate than the full wordmark. */
export function Mark() {
  return <img className="emblem" src={emblem} alt="" width="38" height="38" decoding="async"/>
}

/** The horizontal Daymote brandmark on a dark leather plate (its white "Day" needs it), or the emblem alone on narrow screens. */
export function Brand() {
  return <span className="brand-plate">
    <img className="brandmark" src={art.brandmark} alt="" width="1312" height="356" decoding="async"/>
    <img className="emblem" src={emblem} alt="" width="38" height="38" decoding="async"/>
  </span>
}
