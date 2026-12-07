/** Stable, tiny seeded variation. The same id always produces the same tilt, tape and colour. */
function fnv(text: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return h >>> 0
}

export function seeded(seed: string) {
  let a = fnv(seed) || 1
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const range = (random: () => number, min: number, max: number) => min + (max - min) * random()
export const pick = <T,>(random: () => number, options: readonly T[]) => options[Math.floor(random() * options.length) % options.length]
