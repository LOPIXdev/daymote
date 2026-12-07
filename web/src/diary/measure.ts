import { useEffect, useState } from 'react'
import { cached, type Measure } from './compose'
import { LINE } from './geometry'

let host: HTMLDivElement | undefined
const nodes = new Map<string, HTMLDivElement>()

/** Measures flowing text with the real page typography in an off-screen host, in whole ruled lines. */
const raw: Measure = (cls, text, width) => {
  if (!host) {
    host = document.createElement('div')
    host.className = 'measure-host'
    host.setAttribute('aria-hidden', 'true')
    document.body.append(host)
  }
  let node = nodes.get(cls)
  if (!node) {
    node = document.createElement('div')
    node.className = cls
    host.append(node)
    nodes.set(cls, node)
  }
  node.style.width = width + 'px'
  node.textContent = text
  return Math.max(1, Math.round(node.getBoundingClientRect().height / LINE))
}

let memo = cached(raw)
export const measureLines: Measure = (cls, text, width) => memo(cls, text, width)

/** Typography changes line breaks. Re-measure once the handwriting fonts are really loaded. */
export function useFontsReady() {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let live = true
    const faces = ['500 26px Caveat', 'italic 500 40px Fraunces', '500 13px "DM Sans"']
    void Promise.all(faces.map(face => document.fonts.load(face, 'Ağşı İ Aa'))).then(() => document.fonts.ready).then(() => {
      if (!live) return
      memo = cached(raw)
      setVersion(value => value + 1)
    }).catch(() => undefined)
    return () => { live = false }
  }, [])
  return version
}
