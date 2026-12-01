import { request } from './api.ts'
import { instant, sources, validText, type Capture, type RecordDrop } from './captures.ts'

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(value) && Number.isFinite(Date.parse(value))
}

function record(value: unknown): RecordDrop {
  const r = value as Partial<RecordDrop> | null
  if (!r || typeof r.id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(r.id)
    || typeof r.text !== 'string' || !validText(r.text) || typeof r.raw_text !== 'string' || !validText(r.raw_text)
    || !r.source || !Object.hasOwn(sources, r.source) || !['text', 'voice'].includes(r.input_type ?? '')
    || !timestamp(r.received_at) || !timestamp(r.captured_at)) {
    throw new Error('Invalid capture response')
  }
  return r as RecordDrop
}

export async function listDrops(csrf: string) {
  const response = await request('/captures', 'GET', csrf)
  const data: unknown = await response.json()
  if (!Array.isArray(data)) throw new Error('Invalid inbox response')
  return data.map(record)
}

export async function createDrop(csrf: string, item: Capture) {
  const response = await request('/captures', 'POST', csrf, item)
  const result = record(await response.json())
  if (![200, 201].includes(response.status) || result.id !== item.id || result.raw_text !== item.raw_text
    || result.source !== item.source || result.input_type !== item.input_type || instant(result.captured_at) !== instant(item.captured_at)) {
    throw new Error('Unrecognized capture acknowledgement')
  }
  return result
}

export async function editDrop(csrf: string, item: RecordDrop, text: string) {
  const response = await request('/captures/' + item.id, 'PATCH', csrf, { text })
  const result = record(await response.json())
  if (result.id !== item.id || result.raw_text !== item.raw_text || result.text !== text) throw new Error('Invalid edit response')
  return result
}

export async function deleteDrop(csrf: string, id: string) {
  const response = await request('/captures/' + id, 'DELETE', csrf)
  if (response.status !== 204) throw new Error('Invalid deletion response')
}
