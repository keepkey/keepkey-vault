import { openSupportDialog } from "../lib/support-dialog"
import { useUiTranslation } from "../i18n/ui"
import { useState } from "react"
import { Box, Button, Code, Flex, Text, VStack, Link } from "@chakra-ui/react"
import { rpcRequest } from "../lib/rpc"
import { DocsLink } from "./DocsLink"
import { DOCS_LINKS } from "../../shared/docs-links"

const RULE_CONTENT = `# KeepKey hardware wallet
SUBSYSTEMS=="usb", ATTRS{idVendor}=="2b24", ATTRS{idProduct}=="0001", TAG+="uaccess"
SUBSYSTEMS=="usb", ATTRS{idVendor}=="2b24", ATTRS{idProduct}=="0002", TAG+="uaccess"
KERNEL=="hidraw*", ATTRS{idVendor}=="2b24", TAG+="uaccess"`

const MANUAL_CMD = `sudo tee /etc/udev/rules.d/51-keepkey.rules <<'EOF'
${RULE_CONTENT}
EOF
sudo udevadm control --reload-rules && sudo udevadm trigger`

/** The one-time udev fix: install the rule for the user, or show the manual steps. */
export function LinuxUdevWarning() {
  const uiText = useUiTranslation()

	const [phase, setPhase] = useState<"idle" | "running" | "success" | "error">("idle")
	const [error, setError] = useState<string | null>(null)
	const [showManual, setShowManual] = useState(false)

	const handleFix = async () => {
		setPhase("running")
		setError(null)
		try {
			const result = await rpcRequest<{ success: boolean; error?: string }>("installLinuxUdevRules", undefined, 120_000)
			if (result.success) {
				setPhase("success")
			} else {
				setPhase("error")
				setError(result.error || "Unknown error")
			}
		} catch (e: any) {
			setPhase("error")
			setError(e?.message || String(e))
		}
	}

	// Lives in the connect flow, which already says what is wrong: this is the fix.
	return (
			<VStack gap={4} align="stretch">
				<DocsLink href={DOCS_LINKS.linuxTips} alignSelf="flex-start" />

				{phase === "success" ? (
					<Box
						bg="rgba(var(--teal-rgb),0.08)"
						border="1px solid rgba(var(--teal-rgb),0.25)"
						borderRadius="var(--r-md)"
						px={4}
						py={3}
					>
						<Flex align="center" gap="2">
							<Box w="6px" h="6px" borderRadius="full" bg="var(--teal-fill)" />
							<Text fontSize="13px" color="var(--teal-2)" fontWeight="500" letterSpacing="-0.005em">{uiText("Rules installed. Unplug and re-plug your KeepKey if it doesn't reconnect automatically in a few seconds.")}</Text>
						</Flex>
					</Box>
				) : phase === "error" ? (
					<Box
						bg="rgba(var(--rose-rgb),0.08)"
						border="1px solid rgba(var(--rose-rgb),0.25)"
						borderRadius="var(--r-md)"
						px={4}
						py={3}
					>
						<Text fontSize="12px" color="var(--rose)" fontFamily="mono" wordBreak="break-word">
							{error}
						</Text>
					</Box>
				) : null}

				{phase !== "success" && (
					<Flex gap={3} justify="center">
						<Button
							onClick={handleFix}
							loading={phase === "running"}
							loadingText="Installing..."
							bg="var(--gold-fill)"
							color="var(--on-gold)"
							fontWeight="600"
							_hover={{ bg: "var(--gold-fill-2)" }}
							className="electrobun-webkit-app-region-no-drag"
						>{uiText("Fix it for me")}</Button>
						<Button
							onClick={() => setShowManual((s) => !s)}
							variant="ghost"
							color="var(--text-2)"
							_hover={{ color: "var(--text-0)", bg: "var(--ink-2)" }}
							className="electrobun-webkit-app-region-no-drag"
						>
							{showManual ? uiText("Hide manual steps") : uiText("Manual install")}
						</Button>
					</Flex>
				)}

				{phase === "running" && (
					<Text fontSize="11px" color="var(--text-3)" textAlign="center" letterSpacing="-0.005em">{uiText("Look for the system password prompt — it may be behind this window.")}</Text>
				)}

				{showManual && (
					<VStack gap={2} align="stretch">
						<Text fontSize="13px" color="var(--text-2)" letterSpacing="-0.005em">{uiText("Run this in a terminal, then unplug and re-plug your KeepKey:")}</Text>
						<Code
							display="block"
							whiteSpace="pre"
							bg="var(--ink-0)"
							border="1px solid var(--line)"
							borderRadius="var(--r-md)"
							p={3}
							fontSize="11px"
							color="var(--text-1)"
							fontFamily="mono"
							overflowX="auto"
						>
							{MANUAL_CMD}
						</Code>
					</VStack>
				)}

				<Link
					href="https://support.keepkey.com"
					onClick={(e) => {
						e.preventDefault()
						openSupportDialog()
					}}
					fontSize="12px"
					color="var(--text-3)"
					textAlign="center"
					fontWeight="500"
					letterSpacing="0.04em"
					_hover={{ color: "var(--teal)", textDecoration: "underline" }}
					className="electrobun-webkit-app-region-no-drag"
				>{uiText("Need help? support.keepkey.com")}</Link>
			</VStack>
	)
}
