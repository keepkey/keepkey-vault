import { describe, expect, it } from 'bun:test'
import { relativeTime } from './relative-time'

// The dashboard read "Last known · 1038 h ago", in English even with Portuguese UI.
const now = Date.UTC(2026, 11, 10, 18, 0)
const ago = (ms: number) => now - ms
const MIN = 60_000, H = 60 * MIN, D = 24 * H

describe('relativeTime', () => {
	it('steps through minutes, hours, days, weeks, months and years', () => {
		expect(relativeTime(now, 'en', now)).toBe('now')
		expect(relativeTime(ago(15 * MIN), 'en', now)).toBe('15 minutes ago')
		expect(relativeTime(ago(5 * H), 'en', now)).toBe('5 hours ago')
		expect(relativeTime(ago(24 * H), 'en', now)).toBe('yesterday')
		expect(relativeTime(ago(241 * H), 'en', now)).toBe('10 days ago')
		expect(relativeTime(ago(549 * H), 'en', now)).toBe('3 weeks ago')
		expect(relativeTime(ago(624 * H), 'en', now)).toBe('3 weeks ago')
		expect(relativeTime(ago(1038 * H), 'en', now)).toBe('6 weeks ago')
		expect(relativeTime(ago(60 * D), 'en', now)).toBe('2 months ago')
		expect(relativeTime(ago(364 * D), 'en', now)).toBe('11 months ago')
		expect(relativeTime(ago(366 * D), 'en', now)).toBe('last year')
		expect(relativeTime(ago(800 * D), 'en', now)).toBe('2 years ago')
	})

	it('follows the UI language', () => {
		expect(relativeTime(ago(1038 * H), 'pt', now)).toBe('há 6 semanas')
		expect(relativeTime(ago(24 * H), 'pt', now)).toBe('ontem')
	})

	it('never reads as the future when the clock is behind the saved time', () => {
		expect(relativeTime(now + 5 * MIN, 'en', now)).toBe('now')
	})

	it('falls back to English for an unusable language tag', () => {
		expect(relativeTime(ago(15 * MIN), 'not a tag!', now)).toBe('15 minutes ago')
	})
})
