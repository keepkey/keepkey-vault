import { describe, expect, test } from 'bun:test'
import { DEFAULT_APPEARANCE, parseAppearance } from './appearance'

describe('saved appearance', () => {
  test('nothing saved, broken or not an object: the defaults', () => {
    for (const raw of [null, undefined, '', '{', 'null', '3', '[]']) expect(parseAppearance(raw)).toEqual(DEFAULT_APPEARANCE)
  })
  test('keeps what it knows and defaults the rest', () => {
    expect(parseAppearance(JSON.stringify({ mode: 'light', style: 'neon', background: 'none', font: 7 })))
      .toEqual({ ...DEFAULT_APPEARANCE, mode: 'light', background: 'none' })
  })
})
