import { Box, Text, VStack } from "@chakra-ui/react"
import { useUiTranslation } from "../i18n/ui"

/** Soft, collapsible reminders. Never blocks, never required. */
export function SecurityTips({ kind, bare }: { kind: 'send' | 'receive'; /** No box, for use inside a form. */ bare?: boolean }) {
	const uiText = useUiTranslation()
	const tips = kind === 'send'
		? ["Check that the recipient address matches the selected network.",
			"Review the transaction details on your KeepKey screen before you approve.",
			"If in doubt, send a small amount first."]
		: ["For a large amount, press Show on device and confirm the address on your KeepKey screen before sharing it.",
			"Share this address only with the person or service that is paying you."]
	return (
		<Box as="details" {...(bare ? {} : { bg: "rgba(var(--tint),0.03)", border: "1px solid var(--line, rgba(var(--tint),0.08))", borderRadius: "12px", px: "3", py: "2" })}>
			<Text as="summary" fontSize="13px" fontWeight="600" color="var(--text-2)" cursor="pointer">
				{uiText(kind === 'send' ? "How to send securely" : "Receiving a large amount?")}
			</Text>
			<VStack as="ul" align="stretch" gap="1.5" mt="2" pl="4" style={{ listStyle: 'disc' }}>
				{tips.map(tip => <Text as="li" key={tip} fontSize="12px" color="var(--text-2)">{uiText(tip)}</Text>)}
			</VStack>
		</Box>
	)
}
