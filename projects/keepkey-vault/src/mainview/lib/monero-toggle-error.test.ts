// KEEPKEY-245 / KEEPKEY-256: the Monero switch stays available on every build (feature flag + firmware only); every
// error it or the node settings can get from the bun side is shown translated, never as the raw English text.
import { beforeAll, afterAll, describe, expect, test } from "bun:test"
import { MONERO_SIDECAR_RUNTIME_ERRORS, MONERO_SIDECAR_START_FAILED, MONERO_SIDECAR_UNAVAILABLE, MONERO_TOOLS_UNAVAILABLE } from "../../shared/monero-sidecar-error"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { MONERO_ERRORS, OFFLINE_ERROR_PREFIX, moneroNodeHttpError } from "../../shared/monero-errors"
import { OFFLINE_OPERATION_ERROR } from "../../bun/offline-policy"
import { moneroNodeError, moneroToggleError } from "./monero-toggle-error"

let uiText: (text: string, values?: Record<string, string | number>) => string
let i18n: any
beforeAll(async () => {
	i18n = (await import("../i18n")).default
	const { translateUi } = await import("../i18n/ui")
	await i18n.changeLanguage("pt")
	await i18n.loadNamespaces(["ui"])
	uiText = translateUi
})
afterAll(async () => { await i18n.changeLanguage("en") })

const OFFLINE = `${OFFLINE_OPERATION_ERROR} (connecting to a Monero node)` // what assertOnline throws for setMoneroNode
const every = [MONERO_SIDECAR_UNAVAILABLE, MONERO_SIDECAR_START_FAILED, MONERO_TOOLS_UNAVAILABLE, ...Object.values(MONERO_SIDECAR_RUNTIME_ERRORS),
	...Object.values(MONERO_ERRORS).filter(message => message !== MONERO_ERRORS.enabledBoolean), moneroNodeHttpError(503), OFFLINE]

test("the offline prefix the UI matches is the one the bun side throws", () => {
	expect(OFFLINE_OPERATION_ERROR.startsWith(OFFLINE_ERROR_PREFIX)).toBe(true)
})

describe.each([["switch", moneroToggleError], ["node settings", moneroNodeError]] as const)("%s", (_name, show) => {
	test("every known Monero error shows in Portuguese, none in English", () => {
		for (const message of every) {
			const shown = show(new Error(message), uiText)
			expect(shown, message).not.toBe(message)
			expect(shown, message).not.toMatch(/\b(the|node|could|choose|enter|turn|unable|requires)\b/i)
		}
	})
	test("an unknown error passes through as it came", () => {
		expect(show(new Error("Some other failure"), uiText)).toBe("Some other failure")
	})
})

test("the texts read as expected in Portuguese", () => {
	expect(moneroToggleError(new Error(MONERO_TOOLS_UNAVAILABLE), uiText)).toContain("quarentena")
	expect(moneroToggleError(new Error(MONERO_SIDECAR_UNAVAILABLE), uiText)).toBe("O Monero não está disponível nesta versão: falta o monero-cli.")
	expect(moneroToggleError(new Error(MONERO_SIDECAR_START_FAILED), uiText)).toBe("Não foi possível iniciar o Monero.")
	expect(moneroToggleError(new Error(MONERO_ERRORS.offlineEnable), uiText)).toBe("Desative o modo offline antes de ativar o Monero")
	expect(moneroNodeError(new Error(moneroNodeHttpError(503)), uiText)).toBe("O nó respondeu HTTP 503.")
	expect(moneroNodeError(new Error(OFFLINE), uiText)).toBe("O KeepKey Desktop está no modo offline. Desative-o para usar o Monero.")
	expect(moneroNodeError(new Error(MONERO_ERRORS.restoreHeight), uiText)).toBe("A altura de restauração deve ser um número inteiro não negativo")
	expect(moneroNodeError(new Error(MONERO_ERRORS.heightUnreachable), uiText)).toBe("Não foi possível conectar ao nó Monero para ler a altura atual")
	expect(moneroNodeError("not an error", uiText, uiText("Unable to read the node height"))).toBe("Não foi possível ler a altura do nó")
	expect(moneroToggleError("not an error", uiText)).toBe("Não foi possível alterar a configuração do Monero")
	expect(moneroNodeError("not an error", uiText)).toBe("Não foi possível atualizar o nó Monero")
})

// Monero on, then the app updated to a build without monero-cli: saving the node restarts the sidecar and gets the
// missing-sidecar error from setMoneroNode, which the node settings now translate too.
test("the missing-sidecar error on a node change is translated", () => {
	expect(moneroNodeError(new Error(MONERO_SIDECAR_UNAVAILABLE), uiText)).toBe("O Monero não está disponível nesta versão: falta o monero-cli.")
})

// Monero on, then the app updated to a build whose sidecar starts and then dies: every post-spawn failure reads as
// "could not start" on the switch, the node panel and the Save button.
test("the sidecar's post-spawn failures show as could not start", () => {
	for (const message of Object.values(MONERO_SIDECAR_RUNTIME_ERRORS)) {
		expect(moneroToggleError(new Error(message), uiText)).toBe("Não foi possível iniciar o Monero.")
		expect(moneroNodeError(new Error(message), uiText)).toBe("Não foi possível iniciar o Monero.")
	}
})

// The settings drawer's Monero handlers (switch, "New wallet: a week back", "Save Monero settings") all go through
// the helpers: none shows a raw error message or an untranslated fallback.
test("no Monero handler in the settings drawer shows a raw error", () => {
	const drawer = readFileSync(join(import.meta.dir, "../components/DeviceSettingsDrawer.tsx"), "utf8")
	expect(drawer.match(/setMoneroError\([^)]*error\.message/g) ?? []).toEqual([])
	expect(drawer.match(/setMoneroError\((moneroToggleError|moneroNodeError)\(/g)?.length).toBe(3)
})

