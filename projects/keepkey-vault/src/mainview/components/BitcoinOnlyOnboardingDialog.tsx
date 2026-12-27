import { useUiTranslation } from "../i18n/ui"
import { useState, useEffect } from "react"
import { Box, Flex, Text, Button } from "@chakra-ui/react"
import { Z } from "../lib/z-index"
import { rpcRequest } from "../lib/rpc"
import type { AppSettings } from "../../shared/types"
import { SelfHostNodePanel } from "./SelfHostNodePanel"

const ACCENT = "#F7931A" // bitcoin orange

/** One-time first-run onboarding for a bitcoin-only KeepKey. Introduces how Vault
 *  gets its Bitcoin data — Pioneer (default), your own node (self-host), or fully
 *  offline (airplane) — since sovereignty & air-gap are exactly why btc-only users
 *  are here. Gated by the persisted `btcOnboardingShown` flag; the parent marks it
 *  on close. Every choice is changeable later in Settings → Bitcoin node. */
export function BitcoinOnlyOnboardingDialog({ onClose }: { onClose: () => void }) {
  const uiText = useUiTranslation()

  const [view, setView] = useState<"intro" | "selfhost">("intro")
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [offlineReady, setOfflineReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { rpcRequest<AppSettings>("getAppSettings").then(setSettings).catch(() => {}) }, [])

  const goOffline = async () => {
    setBusy(true)
    setError(null)
    try {
      const result = await rpcRequest<AppSettings>("setOfflineMode", { enabled: true }, 10000)
      if (result.offlineMode !== true) throw new Error("Desktop did not confirm offline mode. Try again.")
      setSettings(result)
      setOfflineReady(true)
    } catch (e: any) {
      setError(e?.message || "Could not enable offline mode. Try again.")
    } finally { setBusy(false) }
  }

  return (
    <Flex position="fixed" top={0} left={0} w="100vw" h="100vh" bg="rgba(0,0,0,calc(0.5 * var(--veil)))"
          align="center" justify="center" zIndex={Z.dialog} backdropFilter="blur(3px)">
      <Box bg="kk.cardBg" borderRadius="2xl" border="1px solid" borderColor={`color-mix(in srgb, ${ACCENT} 33.3%, transparent)`}
           p="7" maxW="480px" w="92%" position="relative" overflow="hidden"
           boxShadow={`0 4px 24px color-mix(in srgb, ${ACCENT} 20%, transparent), 0 8px 32px rgba(0,0,0,calc(0.6 * var(--shade)))`} maxH="88vh" overflowY="auto">
        <Box position="absolute" top="-50px" right="-50px" w="160px" h="160px" borderRadius="full" bg={`color-mix(in srgb, ${ACCENT} 9.4%, transparent)`} filter="blur(40px)" pointerEvents="none" />

        {view === "intro" ? (
          <Flex direction="column" gap="4">
            <Flex align="center" gap="3">
              <Flex align="center" justify="center" w="44px" h="44px" borderRadius="full" bg={`color-mix(in srgb, ${ACCENT} 10.2%, transparent)`} flexShrink={0}>
                <Text fontSize="24px" fontWeight="800" color={ACCENT} lineHeight="1">₿</Text>
              </Flex>
              <Box>
                <Text fontSize="lg" fontWeight="800" color="kk.textPrimary" letterSpacing="-0.02em">{uiText("Your Bitcoin-only KeepKey")}</Text>
                <Text fontSize="xs" color="kk.textSecondary">{uiText("Focused, private, fewer moving parts.")}</Text>
              </Box>
            </Flex>

            <Text fontSize="sm" color="kk.textSecondary" lineHeight="1.6">{uiText("Choose how KeepKey Desktop gets Bitcoin data. You can change this any time in")}{" "}<b>{uiText("Settings → Bitcoin node")}</b>.
            </Text>

            <OptionCard
              title={uiText("KeepKey servers")} badge="Recommended"
              body="KeepKey's hosted Bitcoin data. This service receives wallet queries; its availability and data accuracy affect your view."
              action="Use KeepKey servers" onClick={onClose} primary disabled={busy || offlineReady}
            />
            <OptionCard
              title={uiText("Self-host your node")}
              body="Use your Bitcoin Core or Blockbook node for Bitcoin queries and broadcast. Fiat prices use a separate hosted service."
              action="Set up my node" onClick={() => setView("selfhost")} disabled={busy || offlineReady}
            />
            <OptionCard
              title={uiText("Offline mode")}
              body="Disable Desktop's network requests. Disconnect this computer from the network yourself; KeepKey communicates with it over USB."
              action={busy ? "Enabling…" : offlineReady ? "Continue offline" : "Enable offline mode"} onClick={offlineReady ? onClose : goOffline} disabled={busy}
            />

            {error && <Text role="alert" fontSize="xs" color="var(--rose)">{error}</Text>}
            {offlineReady && <Text role="status" fontSize="xs" color="var(--teal)">{uiText("Offline mode confirmed.")}</Text>}
            <Text fontSize="xs" color="kk.textSecondary" lineHeight="1.6">{uiText("Create and export an unsigned PSBT on the online computer using a public watch-only wallet. Transfer it to this computer and drop it on Desktop to review and sign with your USB-connected KeepKey. Return the signed file to the online computer for broadcast. Saved files can be reopened after restarting Desktop.")}</Text>
            <Text fontSize="xs" color="kk.textSecondary" lineHeight="1.6">{uiText("Removable media and transaction parsers remain attack surfaces. Check recipients and amounts on KeepKey. An offline computer cannot independently know whether an input has subsequently been spent.")}</Text>

            <Text as="button" fontSize="xs" color="kk.textSecondary" textAlign="center" mt="1"
                  _hover={{ color: "kk.textPrimary" }} aria-disabled={busy} onClick={() => { if (!busy) onClose() }}>{uiText("Skip — decide later")}</Text>
          </Flex>
        ) : (
          <Flex direction="column" gap="4">
            <Flex align="center" gap="2">
              <Box as="button" onClick={() => setView("intro")} color="kk.textSecondary" _hover={{ color: "kk.textPrimary" }} fontSize="lg" lineHeight="1">←</Box>
              <Text fontSize="md" fontWeight="700" color="kk.textPrimary">{uiText("Connect your own node")}</Text>
            </Flex>
            {settings
              ? <SelfHostNodePanel settings={settings} onChange={setSettings} />
              : <Text fontSize="sm" color="kk.textSecondary">{uiText("Loading…")}</Text>}
            <Button size="sm" onClick={onClose} bg={ACCENT} color="var(--on-gold)" _hover={{ opacity: 0.9 }}>{uiText("Done")}</Button>
          </Flex>
        )}
      </Box>
    </Flex>
  )
}

function OptionCard({ title, badge, body, action, onClick, primary, disabled }: {
  title: string; badge?: string; body: string; action: string; onClick: () => void; primary?: boolean; disabled?: boolean
}) {
  return (
    <Box border="1px solid" borderColor={primary ? `color-mix(in srgb, ${ACCENT} 33.3%, transparent)` : "kk.border"} borderRadius="12px" p="3.5" bg={primary ? `color-mix(in srgb, ${ACCENT} 5.1%, transparent)` : "kk.bg"}>
      <Flex align="center" gap="2" mb="1">
        <Text fontSize="sm" fontWeight="700" color="kk.textPrimary">{title}</Text>
        {badge && <Text fontSize="9px" color={ACCENT} bg={`color-mix(in srgb, ${ACCENT} 13.3%, transparent)`} px="1.5" py="0.5" borderRadius="sm" textTransform="uppercase" letterSpacing="0.05em">{badge}</Text>}
      </Flex>
      <Text fontSize="12px" color="kk.textSecondary" lineHeight="1.5" mb="2.5">{body}</Text>
      <Button size="xs" onClick={onClick} disabled={disabled}
              variant={primary ? "solid" : "outline"}
              bg={primary ? ACCENT : "transparent"} color={primary ? "var(--on-gold)" : "kk.textPrimary"}
              borderColor="kk.border" _hover={primary ? { opacity: 0.9 } : { bg: "var(--ink-2)" }}>
        {action}
      </Button>
    </Box>
  )
}
