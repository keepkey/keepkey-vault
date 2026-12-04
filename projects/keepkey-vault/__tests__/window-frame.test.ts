/**
 * The first window must fit the screen it opens on. 1200×800 at (100, 100)
 * ran off 1366×768 laptops and off 1280×720 screens at 125–150% scaling.
 *
 * Run: bun test __tests__/window-frame.test.ts
 */
import { describe, expect, test } from 'bun:test'
import { fitWindowFrame } from '../src/shared/window-frame'

const inside = (f: { x: number; y: number; width: number; height: number }, a: typeof f) =>
	f.x >= a.x && f.y >= a.y && f.x + f.width <= a.x + a.width && f.y + f.height <= a.y + a.height

describe('fitWindowFrame', () => {
	test('a large screen gets the preferred 1200×800, centred', () => {
		const area = { x: 0, y: 25, width: 1920, height: 1055 }
		const f = fitWindowFrame(area)
		expect(f).toEqual({ x: 360, y: 153, width: 1200, height: 800 })
	})

	test('1366×768 with a 40px taskbar: the window fits inside the work area', () => {
		const area = { x: 0, y: 0, width: 1366, height: 728 }
		const f = fitWindowFrame(area)
		expect(f.width).toBe(1200)
		expect(f.height).toBe(696)
		expect(inside(f, area)).toBe(true)
	})

	test('1280×720 at 150% (853×440 logical): never larger than the screen', () => {
		const area = { x: 0, y: 0, width: 853, height: 440 }
		const f = fitWindowFrame(area)
		expect(f.width).toBe(821)
		expect(f.height).toBe(408)
		expect(inside(f, area)).toBe(true)
	})

	test('a screen smaller than the minimum gets the whole work area, not more', () => {
		const area = { x: 0, y: 0, width: 580, height: 390 }
		const f = fitWindowFrame(area)
		expect(f).toEqual({ x: 0, y: 0, width: 580, height: 390 })
	})

	test('a secondary display offset is respected', () => {
		const area = { x: -1440, y: 0, width: 1440, height: 875 }
		const f = fitWindowFrame(area)
		expect(inside(f, area)).toBe(true)
	})

	test('no display info keeps the old frame', () => {
		expect(fitWindowFrame(null)).toEqual({ x: 100, y: 100, width: 1200, height: 800 })
		expect(fitWindowFrame({ x: 0, y: 0, width: 0, height: 0 })).toEqual({ x: 100, y: 100, width: 1200, height: 800 })
	})
})
