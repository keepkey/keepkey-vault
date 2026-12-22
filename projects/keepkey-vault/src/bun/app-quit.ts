/**
 * Quit wiring for macOS (KEEPKEY-282).
 *
 * The Quit menu item used `role: "terminate"`, which Electrobun's native menu
 * does not know (its role map has `quit` → `terminate:`). An unknown role sets
 * neither a selector nor a target, so Cmd+Q and "KeepKey Vault > Quit" did
 * nothing. The item is now a custom action that runs the app's own cleanup.
 *
 * A native quit that does not come from the menu (Dock > Quit, logout, an update
 * restart) reaches Electrobun's `before-quit`. That hook only starts the same
 * cleanup; it never vetoes: the updater cancels its restart on a veto, and the
 * cleanup's force-exit goes through `process.exit`, which Electrobun routes
 * through `before-quit` too.
 */

export const QUIT_MENU_ACTION = 'keepkey-vault-quit'

/** The Quit item for the application menu (label already localized). */
export function quitMenuItem(label: string) {
	return { label, action: QUIT_MENU_ACTION, accelerator: 'Cmd+Q' }
}

type Emitter = { on(name: string, handler: (event: any) => void): void }

export function wireAppQuit(events: Emitter, cleanupAndQuit: () => void, isQuitting: () => boolean): void {
	events.on('application-menu-clicked', (event: any) => {
		if (event?.data?.action === QUIT_MENU_ACTION) cleanupAndQuit()
	})
	events.on('before-quit', () => {
		// Leave event.response untouched: the quit always proceeds.
		if (!isQuitting()) cleanupAndQuit()
	})
}

/**
 * Cmd+W on macOS (follow-up to KEEPKEY-282). Closing the main window quits the
 * app (it runs cleanupAndQuit), so Cmd+W must not close it: like a standard
 * single-window Mac app, Cmd+W hides the window and the app keeps running.
 * Clicking the Dock icon (Electrobun's `reopen`) brings the window back.
 */
export const HIDE_WINDOW_MENU_ACTION = 'keepkey-vault-hide-window'

/** The Window > Close item: hides the main window (label already localized). Not role "close", which closes it and quits. */
export function closeWindowMenuItem(label: string) {
	return { label, action: HIDE_WINDOW_MENU_ACTION, accelerator: 'Cmd+W' }
}

type HideableWindow = { hide(): void; show(): void; isMinimized?(): boolean; unminimize?(): void }

export function wireMainWindowHide(events: Emitter, getWindow: () => HideableWindow | null | undefined): void {
	events.on('application-menu-clicked', (event: any) => {
		if (event?.data?.action !== HIDE_WINDOW_MENU_ACTION) return
		try { getWindow()?.hide() } catch (e: any) { console.warn('[menu] hide main window failed:', e?.message) }
	})
	events.on('reopen', () => {
		const win = getWindow()
		if (!win) return
		try {
			if (win.isMinimized?.()) win.unminimize?.()
			win.show()
		} catch (e: any) { console.warn('[menu] show main window on reopen failed:', e?.message) }
	})
}

/** Electrobun cannot focus an invisible window. Show before activating. */
export function focusMainWindow(win: HideableWindow & { focus(): void }): void {
	if (win.isMinimized?.()) win.unminimize?.()
	win.show()
	win.focus()
}
