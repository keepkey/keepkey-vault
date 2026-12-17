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
