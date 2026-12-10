const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, WEEK = 7 * DAY

/**
 * "15 minutes ago", "yesterday", "6 weeks ago" in the UI language. Steps up
 * through days, weeks, months and years so an old value never reads "1038 h ago".
 */
export function relativeTime(ts: number, lang: string | undefined, now = Date.now()): string {
	let format: Intl.RelativeTimeFormat
	try { format = new Intl.RelativeTimeFormat(lang || 'en', { numeric: 'auto' }) }
	catch { format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' }) }
	const diff = Math.max(0, now - ts)
	if (diff < MINUTE) return format.format(0, 'second')
	if (diff < HOUR) return format.format(-Math.floor(diff / MINUTE), 'minute')
	if (diff < DAY) return format.format(-Math.floor(diff / HOUR), 'hour')
	if (diff < 14 * DAY) return format.format(-Math.floor(diff / DAY), 'day')
	if (diff < 8 * WEEK) return format.format(-Math.floor(diff / WEEK), 'week')
	const months = Math.floor(diff / (30.44 * DAY))
	if (months < 12) return format.format(-Math.max(2, months), 'month')
	return format.format(-Math.floor(diff / (365.25 * DAY)), 'year')
}
