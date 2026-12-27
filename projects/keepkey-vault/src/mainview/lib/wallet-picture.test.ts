import { describe, expect, test } from 'bun:test'
import { parsePictures } from './wallet-picture'

describe('saved wallet pictures', () => {
  test('keeps small bitmaps', () => {
    expect(parsePictures('{"a":"data:image/png;base64,AAAA"}')).toEqual({ a: 'data:image/png;base64,AAAA' })
  })
  test('drops links, SVG, oversized and broken values', () => {
    expect(parsePictures(JSON.stringify({ a: 'https://x.test/a.png', b: 'data:image/svg+xml;base64,AAAA', c: 'data:image/png;base64,' + 'A'.repeat(400_000), d: 4 }))).toEqual({})
    for (const raw of [null, '', 'nope', 'null', '[]']) expect(parsePictures(raw)).toEqual({})
  })
})
