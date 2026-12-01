// KEEPKEY-245: the Monero switch stays available on every build (feature flag + firmware only); when this build
// has no monero-cli, turning it on shows a translated message instead of the raw English sidecar error.
import { expect, test } from "bun:test"
import { MONERO_SIDECAR_START_FAILED, MONERO_SIDECAR_UNAVAILABLE } from "../../shared/monero-sidecar-error"
import { moneroToggleError } from "./monero-toggle-error"

test("the missing-sidecar error is shown translated; other errors pass through", async () => {
	const i18n = (await import("../i18n")).default
	const { translateUi } = await import("../i18n/ui")
	await i18n.changeLanguage("pt")
	await i18n.loadNamespaces(["ui"])
	const uiText = (text: string) => translateUi(text)
	expect(moneroToggleError(new Error(MONERO_SIDECAR_UNAVAILABLE), uiText)).toBe("O Monero não está disponível nesta versão: falta o monero-cli.")
	expect(moneroToggleError(new Error(MONERO_SIDECAR_START_FAILED), uiText)).toBe("Não foi possível iniciar o Monero.")
	expect(moneroToggleError(new Error("Turn off offline mode before enabling Monero"), uiText)).toBe("Turn off offline mode before enabling Monero")
	expect(moneroToggleError("not an error", uiText)).toBe("Não foi possível alterar a configuração do Monero")
	await i18n.changeLanguage("en")
})
