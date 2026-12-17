/** Follow-up to KEEPKEY-282: every app-menu role is one Electrobun knows, and Cmd+W never quits. */
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { HIDE_WINDOW_MENU_ACTION, QUIT_MENU_ACTION, closeWindowMenuItem, focusMainWindow, wireAppQuit, wireMainWindowHide } from '../src/bun/app-quit'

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

function fakeWindow() {
	const calls: string[] = []
	let visible = true, minimized = false
	return {
		calls,
		hide() { calls.push('hide'); visible = false },
		show() { calls.push('show'); visible = true },
		isMinimized() { return minimized },
		unminimize() { calls.push('unminimize'); minimized = false },
		minimizeNow() { minimized = true },
		get visible() { return visible },
	}
}

const src = readFileSync(new URL('../src/bun/index.ts', import.meta.url), 'utf8')
const start = src.indexOf('function updateApplicationMenu()')
const menu = src.slice(start, src.indexOf('updateApplicationMenu()\n', start + 40))
const menuRoles = [...menu.matchAll(/role:\s*["'](\w+)["']/g)].map(m => m[1])

describe('application menu roles', () => {
	test('none of the dead names (AppKit selectors, not Electrobun roles) remain', () => {
		expect(menuRoles.length).toBeGreaterThan(0)
		for (const dead of ['hideOtherApplications', 'unhideAllApplications', 'performMiniaturize', 'performClose', 'terminate', 'close'])
			expect(menuRoles).not.toContain(dead)
		expect(menuRoles).toEqual(expect.arrayContaining(['hide', 'hideOthers', 'showAll', 'minimize']))
	})

	const nativeWrapper = new URL('../../../modules/electrobun/package/src/native/macos/nativeWrapper.mm', import.meta.url)
	test.skipIf(!existsSync(nativeWrapper))('every role the menu uses is in Electrobun\'s native role map', () => {
		const roleMap = readFileSync(nativeWrapper, 'utf8').match(/getMenuRoleToSelectorMap\(\)[\s\S]*?\};/)?.[0] || ''
		const known = new Set([...roleMap.matchAll(/@"(\w+)"\s*:/g)].map(m => m[1]))
		expect(known.size).toBeGreaterThan(10)
		for (const role of menuRoles) expect({ role, known: known.has(role) }).toEqual({ role, known: true })
	})

	const sdkRoles = new URL('../../../modules/electrobun/package/src/sdks/main/core/menuRoles.ts', import.meta.url)
	test.skipIf(!existsSync(sdkRoles))('and in the SDK\'s role list', () => {
		const sdk = readFileSync(sdkRoles, 'utf8')
		for (const role of menuRoles) expect(sdk).toMatch(new RegExp(`\\b${role}\\s*:`))
	})
})

describe('Cmd+W', () => {
	test('is a custom action on Cmd+W, not role "close" (which closes the main window and quits)', () => {
		const item = closeWindowMenuItem('Close')
		expect(item).toEqual({ label: 'Close', action: HIDE_WINDOW_MENU_ACTION, accelerator: 'Cmd+W' })
		expect('role' in item).toBe(false)
		expect(menu).toContain('closeWindowMenuItem(text("Close"))')
		expect(src).toContain('wireMainWindowHide(Electrobun.events, () => mainWindow)')
	})

	test('hides the main window and does not quit', () => {
		const events = emitter(); const win = fakeWindow(); let quits = 0
		wireAppQuit(events, () => { quits++ }, () => false)
		wireMainWindowHide(events, () => win)
		events.emit('application-menu-clicked', { action: HIDE_WINDOW_MENU_ACTION })
		expect(win.calls).toEqual(['hide'])
		expect(win.visible).toBe(false)
		expect(quits).toBe(0)
	})

	test('Quit still quits, and does not hide the window first', () => {
		const events = emitter(); const win = fakeWindow(); let quits = 0
		wireAppQuit(events, () => { quits++ }, () => false)
		wireMainWindowHide(events, () => win)
		events.emit('application-menu-clicked', { action: QUIT_MENU_ACTION })
		expect(quits).toBe(1)
		expect(win.calls).toEqual([])
	})
})

describe('Dock click (reopen)', () => {
	test('shows the hidden main window again', () => {
		const events = emitter(); const win = fakeWindow()
		wireMainWindowHide(events, () => win)
		events.emit('application-menu-clicked', { action: HIDE_WINDOW_MENU_ACTION })
		events.emit('reopen')
		expect(win.calls).toEqual(['hide', 'show'])
		expect(win.visible).toBe(true)
	})

	test('restores a minimized window', () => {
		const events = emitter(); const win = fakeWindow()
		wireMainWindowHide(events, () => win)
		win.minimizeNow()
		events.emit('reopen')
		expect(win.calls).toEqual(['unminimize', 'show'])
	})

	test('does nothing without a window, and a failing window call never throws into the event loop', () => {
		const events = emitter()
		wireMainWindowHide(events, () => null)
		expect(() => events.emit('reopen')).not.toThrow()
		const broken = { hide() { throw new Error('gone') }, show() { throw new Error('gone') } }
		const events2 = emitter()
		wireMainWindowHide(events2, () => broken)
		expect(() => events2.emit('application-menu-clicked', { action: HIDE_WINDOW_MENU_ACTION })).not.toThrow()
		expect(() => events2.emit('reopen')).not.toThrow()
	})
})

test('a signing prompt after Cmd+W makes Vault visible without a Dock click', () => {
  const events = emitter()
  const win = fakeWindow()
  // Electrobun 251dcc3e0 activateWindow returns early on an invisible window.
  const mainWindow = Object.assign(win, {
    setAlwaysOnTop(_on: boolean) {},
    focus() { if (win.visible) win.calls.push('focused') },
  })
  wireMainWindowHide(events, () => mainWindow)
  events.emit('application-menu-clicked', { action: HIDE_WINDOW_MENU_ACTION })
  expect(win.visible).toBe(false)
  focusMainWindow(mainWindow)
  expect({ visible: win.visible, focused: win.calls.includes('focused') }).toEqual({ visible: true, focused: true })
})
