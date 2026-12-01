const MiB = 1024 * 1024
export const mediaLimits = {
  bytes: { image: 15 * MiB, audio: 25 * MiB, video: 80 * MiB },
  perMemory: 160 * MiB, localBytes: 320 * MiB, localJobs: 16, perMemoryCount: 8,
}

const formats = {
  image: { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' },
  audio: { 'audio/aac': 'aac', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/webm': 'webm' },
  video: { 'video/mp4': 'mp4', 'video/webm': 'webm' },
}
export type MediaKind = keyof typeof formats
export class LocalMediaError extends Error {}

export function pickerFormats(kind: MediaKind) {
  return Object.entries(formats[kind]).flatMap(([mime, extension]) => [mime, '.' + extension]).join(',')
}

export function droppedMediaKind(file: Pick<File, 'name' | 'type'>): MediaKind | undefined {
  const kinds = Object.keys(formats) as MediaKind[]
  const declared = kinds.find(kind => file.type.startsWith(kind + '/'))
  if (declared) return declared
  if (file.type && file.type !== 'application/octet-stream') return undefined
  const extension = file.name.toLowerCase().split('.').at(-1)
  const candidates = kinds.filter(kind => Object.values(formats[kind]).some(value => value === extension))
  return candidates.length === 1 ? candidates[0] : undefined
}

const aliases: Record<string, string> = {
  'image/jpg': 'image/jpeg', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav',
  'audio/x-m4a': 'audio/mp4', 'audio/m4a': 'audio/mp4', 'audio/mp3': 'audio/mpeg',
}

// Match the API's bounded signature check. This does not attempt to decode codecs.
function matches(mime: string, bytes: Uint8Array) {
  if (bytes.length < 12) return false
  const head = String.fromCharCode(...bytes)
  const [first, second] = bytes
  switch (mime) {
    case 'image/jpeg': return head.startsWith('\xff\xd8\xff')
    case 'image/png': return head.startsWith('\x89PNG\r\n\x1a\n')
    case 'image/webp': return head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP'
    case 'audio/wav': return head.startsWith('RIFF') && head.slice(8, 12) === 'WAVE'
    case 'audio/ogg': return head.startsWith('OggS')
    case 'audio/webm': case 'video/webm': return head.startsWith('\x1a\x45\xdf\xa3') && head.includes('webm')
    case 'audio/mp4': case 'video/mp4': {
      const brand = head.slice(8, 12)
      const specific = mime === 'audio/mp4' ? ['M4A ', 'M4B '] : ['avc1', 'M4V ']
      return head.slice(4, 8) === 'ftyp' && (specific.includes(brand) || ['isom', 'iso2', 'iso5', 'iso6', 'mp41', 'mp42', 'dash'].includes(brand))
    }
    case 'audio/aac': return head.startsWith('ADIF') || (first === 0xff && (second & 0xf6) === 0xf0)
    case 'audio/mpeg': return head.startsWith('ID3') || (first === 0xff && (second & 0xe0) === 0xe0 && (second & 6) !== 0)
    default: return false
  }
}

export async function inspectMedia(kind: MediaKind, blob: Blob, declared = blob.type) {
  if (!blob.size) throw new LocalMediaError('This file is empty. Choose another file or make a new recording.')
  if (blob.size > mediaLimits.bytes[kind]) throw new LocalMediaError(`Choose a file up to ${mediaLimits.bytes[kind] / MiB} MiB.`)
  const base = declared.split(';', 1)[0].trim().toLowerCase()
  const mime = Object.hasOwn(aliases, base) ? aliases[base] : base
  const allowed: Record<string, string> = formats[kind]
  const header = new Uint8Array(await blob.slice(0, 64).arrayBuffer())
  const candidates = !mime || mime === 'application/octet-stream' ? Object.keys(allowed) : [mime]
  const accepted = candidates.find(type => Object.hasOwn(allowed, type) && matches(type, header))
  if (!accepted) throw new LocalMediaError(`Unsupported format or file contents. Choose ${Object.values(allowed).map(ext => ext.toUpperCase()).join(', ')}.`)
  return { mime: accepted, extension: allowed[accepted] }
}

export function safeFilename(name: string) {
  return !!name.trim() && name !== '.' && name !== '..' && Array.from(name).length <= 255 && !/[/\\:\p{C}]/u.test(name)
}
