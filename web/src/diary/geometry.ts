/**
 * Fixed coordinate system of the notebook art.
 * Every number is measured in "book units": pixels of the normalized WebP assets in ./art.
 * The renderer scales the whole book with one CSS variable, so layout never depends on the viewport.
 */
export const LINE = 28.8077 // distance between the printed rules of the spread art

export type Mode = 'spread' | 'single'

export const SPREAD = {
  w: 1473, h: 1025,
  half: 738, spine: 736, // each half is 738 wide; the right half starts at x = w - 738
  /** Text canvas of a page in canvas units (1 canvas unit = 1 book unit). */
  canvas: { w: 580, lines: 27, top: 142 - LINE, left: { x: 112 }, right: { x: 776 }, k: 1 },
  folio: { y: 936 },
  /** Cover art is 992 x 1411 scaled to the book height. It hinges on the spine. */
  coverW: Math.round(992 * 1025 / 1411),
} as const

export const SINGLE = {
  w: 1048, h: 1417,
  /** One page. A canvas unit is 2.11 book units: on a phone that sets the handwriting at about 21px on a 20px rule, with 19 lines and 400 units of width per page. */
  canvas: { w: 400, lines: 19, top: 112, x: 176, k: 845 / 400 },
  /** The top sheet of the endpaper art: where a turning leaf and the ruled lines live. */
  paper: { x: 133, y: 25, w: 910, h: 1362 },
  folio: { y: 1318 },
  coverW: Math.round(992 * 1417 / 1411),
} as const

export const COVER_SHIFT = 360 // a closed spread book slides left so the cover sits at the centre

export function geometry(mode: Mode) {
  return mode === 'spread'
    ? { mode, w: SPREAD.w, h: SPREAD.h, lines: SPREAD.canvas.lines, canvasW: SPREAD.canvas.w, k: SPREAD.canvas.k, perView: 2 }
    : { mode, w: SINGLE.w, h: SINGLE.h, lines: SINGLE.canvas.lines, canvasW: SINGLE.canvas.w, k: SINGLE.canvas.k, perView: 1 }
}

/** Scale (book units to pixels) that fits the book into a stage with breathing room. */
export function fitScale(mode: Mode, width: number, height: number) {
  const g = geometry(mode)
  const pad = mode === 'spread' ? { x: 0.9, y: 0.9 } : { x: 0.97, y: 0.84 }
  return Math.min((width * pad.x) / g.w, (height * pad.y) / g.h)
}

/** The spread is used only when the book can still show comfortably readable handwriting. */
export function chooseMode(width: number, height: number): Mode {
  // Below this scale the handwriting on a spread gets too small to read comfortably, so one page is shown instead.
  return fitScale('spread', width, height) >= 0.43 ? 'spread' : 'single'
}
