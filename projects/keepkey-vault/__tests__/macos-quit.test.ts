/** KEEPKEY-282: Cmd+Q and "KeepKey Vault > Quit" run the app's cleanup and quit on macOS. */
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { QUIT_MENU_ACTION, quitMenuItem, wireAppQuit } from '../src/bun/app-quit'

/** A minimal stand-in for Electrobun.events with its event shape (response/responseWasSet). */
function emitter() {
	const handlers = new Map<string, Array<(event: any) => void>>()
	return {
		on(name: string, handler: (event: any) => void) { handlers.set(name, [...(handlers.get(name) || []), handler]) },
		emit(name: string, data: any = {}) {
			const event = { name, data, response: undefined as any, responseWasSet: false }
			for (const handler of handlers.get(name) || []) handler(event)
			return event
		},
	}
}

describe('Quit menu item', () => {
	test('is a custom action with Cmd+Q, not a role', () => {
		const item = quitMenuItem('Quit')
		expect(item).toEqual({ label: 'Quit', action: QUIT_MENU_ACTION, accelerator: 'Cmd+Q' })
		expect('role' in item).toBe(false)
	})

	test('the app menu uses it and no longer asks for role "terminate"', () => {
		const src = readFileSync(new URL('../src/bun/index.ts', import.meta.url), 'utf8')
		const menu = src.slice(src.indexOf('function updateApplicationMenu()'), src.indexOf('updateApplicationMenu()\n', src.indexOf('function updateApplicationMenu()') + 40))
		expect(menu).toContain('quitMenuItem(text("Quit"))')
		expect(menu).not.toMatch(/role:\s*["']terminate["']/)
		expect(src).toContain('wireAppQuit(Electrobun.events, cleanupAndQuit, () => quitting)')
	})

	// The cause: Electrobun's native menu maps `quit` to terminate:, and has no `terminate` role.
	const nativeWrapper = new URL('../../../modules/electrobun/package/src/native/macos/nativeWrapper.mm', import.meta.url)
	test.skipIf(!existsSync(nativeWrapper))('Electrobun has no "terminate" menu role (only "quit")', () => {
		const roleMap = readFileSync(nativeWrapper, 'utf8').match(/getMenuRoleToSelectorMap\(\)[\s\S]*?\};/)?.[0] || ''
		expect(roleMap).toContain('@"quit" : @"terminate:"')
		expect(roleMap).not.toContain('@"terminate" :')
	})
})

describe('wireAppQuit', () => {
	test('the Quit menu click runs the cleanup; other menu actions do not', () => {
		const events = emitter(); let runs = 0
		wireAppQuit(events, () => { runs++ }, () => false)
		events.emit('application-menu-clicked', { id: 1, action: 'something-else' })
		expect(runs).toBe(0)
		events.emit('application-menu-clicked', { id: 2, action: QUIT_MENU_ACTION })
		expect(runs).toBe(1)
	})

	test('a native quit (Dock, logout, update restart) starts the cleanup and is never vetoed', () => {
		const events = emitter(); let runs = 0
		wireAppQuit(events, () => { runs++ }, () => false)
		const event = events.emit('before-quit')
		expect(runs).toBe(1)
		expect(event.responseWasSet).toBe(false)
		expect(event.response).toBeUndefined()
	})

	test('once the cleanup is running (menu Quit, window close, force-exit), before-quit lets the quit through untouched', () => {
		const events = emitter(); let runs = 0, quitting = false
		wireAppQuit(events, () => { runs++; quitting = true }, () => quitting)
		events.emit('application-menu-clicked', { action: QUIT_MENU_ACTION })
		const event = events.emit('before-quit') // cleanupAndQuit's own Utils.quit() / process.exit
		expect(runs).toBe(1)
		expect(event.response).toBeUndefined()
	})
})
