const EXTENSION = /^(chrome|moz|safari-web)-extension:\/\/([^/]+)/i

/** Classifies an origin or URL: extension / web / local / none. Pass the
 *  request Origin Desktop observed: the app's own name, URL and icon in
 *  POST /auth/pair are claims Desktop shows but cannot verify. */
export function pairingOrigin(url: string): { kind: 'extension' | 'web' | 'local' | 'none'; label: string; extensionId?: string } {
	const raw = (url || '').trim()
	if (!raw) return { kind: 'none', label: '' }
	const ext = EXTENSION.exec(raw)
	if (ext) return { kind: 'extension', label: ext[2]!, extensionId: ext[2]! }
	try {
		const u = new URL(raw)
		const host = u.hostname
		if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return { kind: 'local', label: u.host }
		return { kind: 'web', label: host }
	} catch {
		return { kind: 'none', label: raw }
	}
}

/** scheme://host[:port] of an origin or URL, lowercased; '' when there is none. */
function originKey(value: string): string {
	const raw = (value || '').trim()
	if (!raw) return ''
	const ext = EXTENSION.exec(raw)
	if (ext) return `${ext[1]!.toLowerCase()}-extension://${ext[2]!.toLowerCase()}`
	try {
		const u = new URL(raw)
		return u.origin === 'null' ? raw.toLowerCase() : u.origin
	} catch {
		return raw.toLowerCase()
	}
}

/** True when the app gave a URL whose origin is not the one Desktop saw. */
export function pairingOriginMismatch(url: string, origin: string): boolean {
	const claimed = originKey(url)
	return !!claimed && claimed !== originKey(origin)
}
