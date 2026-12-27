import { useUiTranslation } from "../i18n/ui"
/**
 * "Pick the firmware and the seed to load into the emulator." Every emulator
 * seed is a named file on disk, and the emulator never starts until one is
 * picked here by name, so a test seed can't be mistaken for the one that holds
 * funds. The firmware build is a separate selection, shown and set here too:
 * the seed clicked starts on the firmware shown above it, nothing else.
 */
import { useEffect, useState } from "react"
import { Box, Flex, Text, chakra } from "@chakra-ui/react"
import type { EmulatorBuildInfo, EmulatorNextBuild, EmulatorRunningBuild, EmulatorWalletInfo } from "../../shared/types"
import { emulatorWalletDetail, newEmulatorWalletNameError } from "../../shared/emulatorWallets"
import { rpcRequest } from "../lib/rpc"
import { EmulatorBuildOptions, useEmulatorNames } from "./EmulatorIdentity"

/** The firmware builds a start can pick, and what the next start loads (or why it can't). */
export interface EmulatorFirmwareChoices { builds: EmulatorBuildInfo[]; next: EmulatorNextBuild }

/** Null when the list can't be read: the picker then keeps the selected build. */
export function loadEmulatorFirmware(): Promise<EmulatorFirmwareChoices | null> {
	return rpcRequest<EmulatorFirmwareChoices>("emulatorListBuilds", undefined, 10000).catch(() => null)
}

/** Firmware select. "" is the bundled emulator; an unavailable selected build stays listed, marked. */
function FirmwarePicker({ firmware, value, onChange, busy }: { firmware: EmulatorFirmwareChoices; value: string; onChange: (id: string) => void; busy?: boolean }) {
	const uiText = useUiTranslation()
	const next = firmware.next
	const problem = (value || null) === next.id ? next.problem : null
	return (
		<Box mb="3">
			<Text fontSize="10px" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.06em" mb="1">{uiText("Firmware")}</Text>
			<chakra.select aria-label={uiText("Emulator firmware")} value={value} disabled={busy}
				onChange={(e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value)}
				w="100%" px="2" py="1.5" fontSize="12px" color="var(--text-0)" bg="var(--ink-1)" border="1px solid var(--ink-3)" borderRadius="md">
				<EmulatorBuildOptions builds={firmware.builds} next={next} />
			</chakra.select>
			{problem && <Text mt="1" fontSize="11px" color="var(--rose)" wordBreak="break-word" data-testid="firmware-problem">{problem}</Text>}
		</Box>
	)
}

/** Preserve a usable selection. Replace an unavailable version with the reviewed
 * signing build when offered, otherwise the bundled emulator. Wallet choice stays explicit. */
function defaultBuild(firmware?: EmulatorFirmwareChoices | null): string {
	if (!firmware?.next.problem) return firmware?.next.id ?? ""
	if (firmware.next.id === null) return "" // the bundled library itself is unavailable
	return firmware.builds.find(build => build.signingEnabled)?.id ?? ""
}

/** Name field + Create. Starts a blank emulator under that name. */
function NewSeedForm({ existing, onCreate, busy }: { existing: string[]; onCreate: (name: string) => void; busy?: boolean }) {
  const uiText = useUiTranslation()

	const [name, setName] = useState("")
	const problem = newEmulatorWalletNameError(name, existing)
	return (
		<Box as="form" onSubmit={(e: React.FormEvent) => { e.preventDefault(); if (!problem && !busy) onCreate(name.trim()) }}>
			<Flex gap="1.5">
				<chakra.input aria-label={uiText("New seed name")} placeholder={uiText("name for a new seed")}
					value={name} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
					flex="1" minW="0" px="2" py="1.5" fontSize="12px" fontFamily="mono" color="var(--text-0)"
					bg="var(--ink-1)" border="1px solid var(--ink-3)" borderRadius="md" />
				<chakra.button type="submit" disabled={!!problem || busy} px="3" py="1.5" fontSize="11px" fontWeight="600"
					color="var(--teal)" border="1px solid rgba(var(--teal-rgb),0.35)" borderRadius="md"
					opacity={problem || busy ? 0.45 : 1} cursor={problem || busy ? "not-allowed" : "pointer"}>{uiText("Create")}</chakra.button>
			</Flex>
			<Text mt="1" fontSize="10px" color={name.trim() && problem ? "var(--rose)" : "var(--text-3)"}>
				{name.trim() && problem ? problem : uiText("A new seed starts blank: you create or recover its recovery phrase on the emulator.")}
			</Text>
		</Box>
	)
}

export function EmulatorWalletChooser({ wallets, firmware, onPick, onDelete, onClose, busy, error }: {
	wallets: EmulatorWalletInfo[]
	/** Omit (or null) when the build list could not be read: starts keep the selected build. */
	firmware?: EmulatorFirmwareChoices | null
	/** buildId: undefined keeps the selected build; null is the bundled emulator. */
	onPick: (name: string, buildId?: string | null) => void
	/** Omit to hide delete. */
	onDelete?: (name: string) => void
	onClose: () => void
	busy?: boolean
	error?: string | null
}) {
  const uiText = useUiTranslation()

	const { buildTitle, walletTitle } = useEmulatorNames()
	const [managing, setManaging] = useState(false)
	const [deleting, setDeleting] = useState<string | null>(null)
	const [buildChoice, setBuildChoice] = useState<string>(() => defaultBuild(firmware))
	useEffect(() => { setBuildChoice(defaultBuild(firmware)) }, [firmware?.next.id, firmware?.next.problem])
	const chosenBuild = firmware ? (buildChoice || null) : undefined
	const chosenInfo: EmulatorRunningBuild | null = !firmware ? null
		: firmware.next.id === (chosenBuild ?? null) ? firmware.next
		: firmware.builds.find((b) => b.id === chosenBuild) ?? { id: chosenBuild ?? null }
	const blocked = !!firmware && (chosenBuild ?? null) === firmware.next.id && !!firmware.next.problem
	const pick = (name: string) => { if (!blocked) onPick(name, chosenBuild) }
	return (
		<Box position="fixed" inset="0" zIndex={2000} bg="rgba(0,0,0,calc(0.6 * var(--veil)))" display="flex" alignItems="center" justifyContent="center" onClick={onClose}>
			<Box role="dialog" aria-label={uiText("Pick the seed to load into the emulator")} w="420px" maxW="92vw" maxH="80vh" overflowY="auto" p="4" textAlign="left"
				bg="color-mix(in srgb, var(--ink-1) 98%, transparent)" border="1px solid var(--ink-3)" borderRadius="14px" onClick={(e: React.MouseEvent) => e.stopPropagation()}>
				<Flex justify="space-between" align="center" mb="1">
					<Text fontSize="14px" fontWeight="600" color="var(--text-0)">{uiText("Choose a wallet")}</Text>
					<Box as="button" aria-label={uiText("Close")} onClick={onClose} px="1.5" fontSize="16px" color="var(--text-3)" cursor="pointer">{uiText("×")}</Box>
				</Flex>
				<Text fontSize="11px" color="var(--text-3)" mb="3">
					{wallets.length ? uiText("Each seed is a separate wallet saved on this computer. The emulator opens with the one you pick.") : uiText("No saved seeds yet. Name one to start.")}

				</Text>
				{firmware && <>
					{firmware.next.problem && !blocked && <Text data-testid="firmware-recovery" mb="2" fontSize="12px" color="var(--text-2)">{uiText("The previous emulator version is unavailable. Your chosen wallet will open with {{firmware}}.", { firmware: buildTitle(chosenInfo) })}</Text>}
					{blocked && <Text fontSize="12px" color="var(--rose)" mb="2">{uiText("The emulator is unavailable. Open emulator settings to choose a version.")}</Text>}
					<details style={{ marginBottom: 12, color: "var(--text-3)", fontSize: 11 }}>
						<summary style={{ cursor: "pointer" }}>{uiText("Emulator settings")} · {chosenInfo?.label || (chosenInfo?.version ? `v${chosenInfo.version}` : uiText("Current version"))}</summary>
						<Box mt="2"><FirmwarePicker firmware={firmware} value={buildChoice} onChange={setBuildChoice} busy={busy} /></Box>
						{firmware.next.problem && !blocked && <Text fontSize="11px" wordBreak="break-word">{firmware.next.problem}</Text>}
					</details>
				</>}
				{error && <Text fontSize="11px" color="var(--rose)" mb="2" wordBreak="break-word">{error}</Text>}

				{wallets.map((w) => {
					const title = walletTitle(w)
					const subtitle = /^build-[0-9a-f]{16}$/.test(w.name) ? (w.ethAddress ? `…${w.ethAddress.slice(-8)}` : "") : w.name
					const accessibleTitle = subtitle && title !== w.name ? `${title} (${subtitle})` : title
					const startLabel = chosenInfo ? uiText("Start {{wallet}} on {{firmware}}", { wallet: accessibleTitle, firmware: buildTitle(chosenInfo) }) : uiText("Start {{wallet}}", { wallet: accessibleTitle })
					return (
					<Flex key={w.name} direction="column" mb="1.5">
					<Flex align="stretch" gap="1.5">
						<chakra.button type="button" disabled={busy || blocked} onClick={() => pick(w.name)} flex="1" minW="0" textAlign="left" px="3" py="2"
							aria-label={startLabel} title={startLabel}
							border="1px solid" borderColor={w.isActive ? "rgba(var(--teal-rgb),0.45)" : "var(--ink-3)"} borderRadius="md"
							cursor={busy ? "wait" : blocked ? "not-allowed" : "pointer"} opacity={blocked ? 0.55 : 1} _hover={{ borderColor: "rgba(var(--teal-rgb),0.45)" }}>
							<Text fontSize="13px" fontWeight="600" color="var(--text-0)">
								{title}{w.isActive ? uiText("  (running)") : w.isSelected ? uiText("  (last used)") : ""}
							</Text>
							{title !== w.name && (managing || subtitle) && <Text fontSize="10px" fontFamily="mono" color="var(--text-3)">{managing ? w.name : subtitle}</Text>}
							{managing && w.ethAddress && <Text fontSize="10px" fontFamily="mono" color="var(--text-1)">ETH {w.ethAddress}</Text>}
							<Text fontSize="10px" color="var(--text-3)">
								{managing ? emulatorWalletDetail(w) : w.firmwareVersion ? `v${w.firmwareVersion}` : ""}{managing && w.hasMnemonic ? uiText(" · seed saved") : ""}{(w.totalUsd ?? 0) > 0 ? uiText(" · has cached balance") : ""}
							</Text>
						</chakra.button>
						{/* The running wallet has no delete: stop the emulator first (the backend refuses it too). */}
						{managing && onDelete && !w.isActive && deleting !== w.name && (
							<chakra.button type="button" aria-label={uiText("Delete seed {{wallet}}", { wallet: title })} disabled={busy} onClick={() => setDeleting(w.name)} px="2" fontSize="14px" color="var(--text-3)" cursor="pointer"
								_hover={{ color: "var(--rose)" }}>{uiText("×")}</chakra.button>
						)}
					</Flex>
					{managing && onDelete && !w.isActive && deleting === w.name && (
						<Box role="alertdialog" aria-label={uiText("Delete seed {{wallet}}", { wallet: title })} mt="1" px="3" py="2" borderRadius="md" bg="rgba(var(--rose-rgb),0.10)" border="1px solid rgba(var(--rose-rgb),0.35)">
							<Text fontSize="11px" color="var(--text-0)" data-testid="delete-confirm">
								{uiText("Delete \"{{wallet}}\" ({{file}})? Its flash and saved seed are erased from this computer. This can't be undone.", { wallet: title, file: w.name })}
							</Text>
							<Flex gap="2" mt="1.5" justify="flex-end">
								<chakra.button type="button" onClick={() => setDeleting(null)} px="2" py="0.5" fontSize="11px" color="var(--text-2)" cursor="pointer">{uiText("Keep")}</chakra.button>
								<chakra.button type="button" disabled={busy} onClick={() => { setDeleting(null); onDelete(w.name) }} px="2" py="0.5" fontSize="11px" fontWeight="700" color="var(--rose)" cursor="pointer">{uiText("Delete")}</chakra.button>
							</Flex>
						</Box>
					)}
					</Flex>
					)
				})}

				<Box mt="3" pt="3" borderTop="1px solid var(--ink-3)">
					<chakra.button aria-label={uiText("Manage wallets")} type="button" onClick={() => { setManaging(value => !value); setDeleting(null) }} fontSize="11px" color="var(--text-3)" cursor="pointer">{managing ? uiText("Done") : uiText("Manage wallets")}</chakra.button>
					{managing && <Box mt="3"><NewSeedForm existing={wallets.map((w) => w.name)} onCreate={pick} busy={busy || blocked} /></Box>}
				</Box>
			</Box>
		</Box>
	)
}
