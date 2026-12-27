import { useUiTranslation } from "../i18n/ui"
import { useState, useCallback, useEffect } from "react"
import { Box, Flex, Text, Button, Input } from "@chakra-ui/react"
import { MAX_PATH_DEPTH, pathToString } from "../lib/bip44"
import { parseBip32PathStrict } from "../../shared/bip32-account"
import { Z } from "../lib/z-index"

interface PathEditDialogProps {
	path: number[]
	onApply: (newPath: number[]) => void
	onClose: () => void
	/** The path becomes a saved account instead of a look at one address. */
	addsAccount?: boolean
}

export function PathEditDialog({ path, onApply, onClose, addsAccount }: PathEditDialogProps) {
  const uiText = useUiTranslation()

	const [value, setValue] = useState(pathToString(path))
	const [error, setError] = useState<string | null>(null)

	useEffect(() => {
		setValue(pathToString(path))
		setError(null)
	}, [path])

	const handleApply = useCallback(() => {
		// Strict: "1x" must not become 1. The address shown belongs to the path typed.
		try {
			const parsed = parseBip32PathStrict(value)
			if (parsed.length > MAX_PATH_DEPTH) throw new Error('too deep')
			onApply(parsed)
		} catch {
			setError(uiText("Invalid path. Use m/44'/0'/0'/0/0 (max 10 levels)"))
		}
	}, [value, onApply, uiText])

	const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
		if (e.key === "Enter") handleApply()
		if (e.key === "Escape") onClose()
	}, [handleApply, onClose])

	return (
		<Box
			position="fixed"
			inset="0"
			zIndex={Z.dialog}
			display="flex"
			alignItems="center"
			justifyContent="center"
			onClick={onClose}
			role="dialog"
			aria-modal="true"
			aria-labelledby="path-dialog-title"
		>
			<Box position="absolute" inset="0" bg="blackAlpha.700" />
			<Box
				position="relative"
				bg="kk.cardBg"
				border="1px solid"
				borderColor="kk.border"
				borderRadius="xl"
				p="5"
				w="380px"
				maxW="90vw"
				maxH="calc(100vh - 32px)"
				overflowY="auto"
				onClick={(e) => e.stopPropagation()}
			>
				<Text id="path-dialog-title" fontSize="sm" fontWeight="600" color="kk.textPrimary" mb="1">{addsAccount ? uiText("Custom path") : uiText("Derivation Path")}</Text>
				<Text fontSize="xs" color="kk.textMuted" mb="3">{addsAccount ? uiText("The account at this path is saved, and its balance is checked with your other accounts.") : uiText("Edit the BIP44 derivation path. Use ' for hardened indices.")}</Text>
				<Input
					value={value}
					onChange={(e) => { setValue(e.target.value); setError(null) }}
					onKeyDown={handleKeyDown}
					fontFamily="mono"
					fontSize="sm"
					bg="kk.bg"
					border="1px solid"
					borderColor={error ? "red.500" : "kk.border"}
					color="kk.textPrimary"
					_hover={{ borderColor: "kk.gold" }}
					_focus={{ borderColor: "kk.gold", boxShadow: "none" }}
					placeholder="m/44'/0'/0'/0/0"
					autoFocus
				/>
				{error && (
					<Text fontSize="xs" color="red.400" mt="1">{error}</Text>
				)}
				<Flex gap="2" mt="4" justify="flex-end">
					<Button
						size="sm"
						px="4"
						py="2"
						variant="ghost"
						color="kk.textSecondary"
						_hover={{ color: "kk.textPrimary" }}
						onClick={onClose}
					>{uiText("Cancel")}</Button>
					<Button
						size="sm"
						px="4"
						py="2"
						bg="kk.goldFill"
						color="black"
						_hover={{ bg: "kk.goldFillHover" }}
						onClick={handleApply}
					>{addsAccount ? uiText("Add account") : uiText("Apply & Re-derive")}</Button>
				</Flex>
			</Box>
		</Box>
	)
}
