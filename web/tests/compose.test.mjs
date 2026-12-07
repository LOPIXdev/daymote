import assert from 'node:assert/strict'
import test from 'node:test'
import { paginate } from '../src/diary/compose.ts'

// A fake measure: 40 characters per line, explicit newlines start a new line.
const measure = (_cls, text) => text.split('\n').reduce((sum, row) => sum + Math.max(1, Math.ceil(row.length / 40)), 0)
const options = { capacity: 10, width: 580, measure }
const words = count => Array.from({ length: count }, (_, i) => 'word' + i).join(' ')

test('a short entry stays on one page and keeps its order', () => {
  const pages = paginate([
    { key: 'head', lines: 1, keep: true },
    { key: 'text', text: 'Hello diary', cls: 'hand', gap: 1 },
    { key: 'photo', lines: 6 },
  ], options)
  assert.equal(pages.length, 1)
  assert.deepEqual(pages[0].map(item => item.atom), [0, 1, 2])
})

test('a long entry splits at word boundaries and loses no text', () => {
  const text = words(260)
  const pages = paginate([{ key: 'long', text, cls: 'hand' }], options)
  assert.ok(pages.length > 1)
  assert.equal(pages.map(page => page[0].chunk).join(' ').replace(/\s+/g, ' ').trim(), text)
  for (const page of pages) assert.ok(page.reduce((sum, item) => sum + item.lines, 0) <= options.capacity)
  assert.equal(pages[0][0].parts, pages.length)
})

test('no page ever exceeds its capacity for mixed content', () => {
  const specs = []
  for (let i = 0; i < 40; i++) {
    specs.push({ key: 'h' + i, lines: 1, keep: true })
    specs.push({ key: 't' + i, text: words(10 + (i * 37) % 90), cls: 'hand', gap: 0 })
    if (i % 3 === 0) specs.push({ key: 'm' + i, lines: 4 + (i % 4) })
    specs.push({ key: 'g' + i, lines: 0, gap: 1 })
  }
  const pages = paginate(specs, options)
  for (const page of pages) assert.ok(page.reduce((sum, item) => sum + item.lines, 0) <= options.capacity, 'page overflow')
  const order = pages.flat().map(item => item.atom)
  assert.deepEqual(order, [...order].sort((a, b) => a - b))
})

test('a heading is not stranded at the bottom of a page', () => {
  const pages = paginate([
    { key: 'fill', lines: 8 },
    { key: 'head', lines: 1, keep: true },
    { key: 'text', text: words(60), cls: 'hand' },
  ], options)
  assert.equal(pages[0].some(item => item.atom === 1), false)
  assert.equal(pages[1][0].atom, 1)
})

test('the first page honours the reserved header and a spread break starts on a left page', () => {
  const pages = paginate([
    { key: 'a', lines: 5 },
    { key: 'b', lines: 2, spreadBreak: true },
  ], { ...options, firstReserved: 5 })
  assert.equal(pages.length, 3)
  assert.equal(pages[2][0].atom, 1)
})

test('composition is deterministic and a very long unbroken word still terminates', () => {
  const specs = [{ key: 'x', text: 'x'.repeat(900), cls: 'hand' }]
  const a = paginate(specs, options)
  const b = paginate(specs, options)
  assert.deepEqual(a, b)
  assert.equal(a.map(page => page[0].chunk).join(''), 'x'.repeat(900))
})

test('a heading moves with a tall fixed atom that does not fit after it', () => {
  const pages = paginate([
    { key: 'text', text: words(60), cls: 'hand', gap: 1 },
    { key: 'head', lines: 1, keep: true },
    { key: 'cassette', lines: 8 },
  ], { ...options, capacity: 14 })
  const last = pages[pages.length - 1].map(item => item.atom)
  assert.deepEqual(last.slice(-2), [1, 2], 'the heading and its media share a page')
  assert.ok(!pages.slice(0, -1).some(page => page.some(item => item.atom === 1)), 'the heading is not left behind')
})
