import type { ReactNode } from "react"
import { Box, Button, Flex, Text } from "@chakra-ui/react"
import { useTranslation } from "react-i18next"
import { actionToneProps } from "./ui/ActionButton"
import type { BootloaderView } from "../../shared/app-phase"
import type { DeviceStateInfo } from "../../shared/types"

type Device = Pick<DeviceStateInfo, "updatePhase" | "installedFirmwareVersion" | "installedBitcoinOnly" | "firmwareHash"
	| "firmwareVerified" | "firmwareRelease" | "needsFirmwareUpdate" | "bootloaderVersion" | "bootloaderVerified">

/** A KeepKey in bootloader mode: what is on it and what to do. Calm: a custom or
 * developer build is the owner's choice, and replugging always keeps it. Installing
 * official firmware goes through setup, which asks to acknowledge any wipe. */
export function BootloaderModeView({ view, device, onInstall, embedded = false, frame }: {
	embedded?: boolean
	view: BootloaderView
	device: Device
	onInstall: () => void
	/** Use the same verdict, recovery warning and actions inside the connection dialog. */
	frame?: (title: string, content: ReactNode) => ReactNode
}) {
	const { t } = useTranslation()
	// Facts describe the firmware as last read; a flash in progress replaces it.
	const live = device.updatePhase === "idle"
	// Never "unplug" mid-flash; after it, while the KeepKey reboots, every view says to replug.
	const showReplug = view === "official" ? device.updatePhase !== "flashing" : device.updatePhase === "rebooting"
	const replug = t("bootloaderMode.replug", { ns: "nav", defaultValue: "Unplug your KeepKey and plug it back in without holding the button." })
	const version = device.installedFirmwareVersion
	const variant = device.installedBitcoinOnly === true ? t("bootloaderMode.bitcoinOnly", { ns: "nav", defaultValue: "Bitcoin-only" }) : undefined

	// Keeping the firmware leads when there is nothing newer to install over it
	// (a 7.17 RC, say): installing official firmware would be a downgrade and a wipe.
	const keepFirst = !device.needsFirmwareUpdate
	// The release table starts at 6.0.0: factory and older official firmware
	// is not in it either, so an older unrecognised build is only "can't confirm".
	const unconfirmed = view === "unrecognised" && (!keepFirst || (embedded && device.firmwareVerified === undefined))

	const title = view === "official" || view === "in-house"
		? t("bootloaderMode.title", { ns: "nav", defaultValue: "Your KeepKey is in update mode" })
		: unconfirmed
			? t("bootloaderMode.unconfirmedTitle", { ns: "nav", defaultValue: "KeepKey Desktop can't confirm this firmware" })
			: view === "unrecognised"
				? t("bootloaderMode.unrecognisedTitle", { ns: "nav", defaultValue: "This isn't an official KeepKey firmware" })
				: t("bootloaderMode.noFirmwareTitle", { ns: "nav", defaultValue: "Your KeepKey has no firmware" })
	const body = view === "official"
		? live ? t("bootloaderMode.officialBody", { ns: "nav", defaultValue: "The official firmware on it is up to date." }) : undefined
		: view === "in-house"
			? t("bootloaderMode.inHouseBody", { ns: "nav", defaultValue: "It runs a KeepKey developer build ({{release}}), not an official release.", release: device.firmwareRelease })
			: unconfirmed
				? t("bootloaderMode.unconfirmedBody", { ns: "nav", defaultValue: "It can be an older official release, a test build, or a custom build." })
				: view === "unrecognised"
					? t("bootloaderMode.unrecognisedBody", { ns: "nav", defaultValue: "KeepKey Desktop doesn't recognise the firmware on this KeepKey. It can be a test build, a custom build, or a release newer than this version of KeepKey Desktop." })
					: t("bootloaderMode.noFirmwareBody", { ns: "nav", defaultValue: "Install the official firmware to use it. Installing erases any wallet still on this KeepKey, so have your recovery sentence ready." })

	const badge = view === "official" ? { text: t("bootloaderMode.official", { ns: "nav", defaultValue: "Official" }), color: "var(--teal)" }
		: view === "in-house" ? { text: t("bootloaderMode.developerBuild", { ns: "nav", defaultValue: "Developer build" }), color: "var(--violet)" }
		: { text: t("bootloaderMode.notRecognised", { ns: "nav", defaultValue: "Not recognised" }), color: "var(--gold)" }
	// Three values: no manifest to check against is "unknown", never "not recognised".
	const bootloaderVerdict = device.bootloaderVerified === true ? t("bootloaderMode.official", { ns: "nav", defaultValue: "Official" })
		: device.bootloaderVerified === false ? t("bootloaderMode.notRecognised", { ns: "nav", defaultValue: "Not recognised" })
		: t("bootloaderMode.unknown", { ns: "nav", defaultValue: "Unknown" })

	const install = (primary: boolean) => (
		<Button {...actionToneProps(primary ? "primary" : "gold")} size="sm" onClick={onInstall}>
			{t("bootloaderMode.install", { ns: "nav", defaultValue: "Install official firmware" })}
		</Button>
	)
	const wipeNote = (
		<Text fontSize="12px" lineHeight="1.5" color="var(--text-2)">
			{t("bootloaderMode.installWipe", { ns: "nav", defaultValue: "Installing official firmware over it can erase the wallet on this KeepKey. You confirm before anything is erased." })}
		</Text>
	)

	const content = (
		<>
			{body && <Text mt="2" fontSize="14px" lineHeight="1.55" color="var(--text-1)">{body}</Text>}

			{live && !embedded && (
				<Box mt="3" fontSize="12px" fontFamily="mono" color="var(--text-2)">
					{view !== "no-firmware" && (
						<Flex gap="2" align="center" wrap="wrap">
							<Text>{t("bootloaderMode.firmware", { ns: "nav", defaultValue: "Firmware" })}</Text>
							<Text color="var(--text-0)">{version ? `v${version}` : t("bootloaderMode.versionUnknown", { ns: "nav", defaultValue: "version unknown" })}</Text>
							{variant && <Text>{variant}</Text>}
							<Text color={badge.color}>{badge.text}</Text>
						</Flex>
					)}
					{view === "unrecognised" && device.firmwareHash && <Text wordBreak="break-all">{`${device.firmwareHash.slice(0, 16)}…`}</Text>}
					<Flex gap="2" align="center" wrap="wrap">
						<Text>{t("bootloaderMode.bootloader", { ns: "nav", defaultValue: "Bootloader" })}</Text>
						{device.bootloaderVersion && <Text color="var(--text-0)">{`v${device.bootloaderVersion}`}</Text>}
						<Text>{bootloaderVerdict}</Text>
					</Flex>
				</Box>
			)}

			{showReplug && <Text mt="4" fontSize="14px" fontWeight="600" color="var(--text-0)">{replug}</Text>}

			{view === "no-firmware" && live && <Flex mt="4" justify="flex-end">{install(true)}</Flex>}

			{(view === "in-house" || view === "unrecognised") && live && (keepFirst ? (
				<Flex mt="4" direction="column" gap="3">
					<Text fontSize="14px" fontWeight="600" color="var(--text-0)">
						{t("bootloaderMode.keep", { ns: "nav", defaultValue: "To keep this firmware: {{replug}}", replug })}
					</Text>
					<Flex align="center" justify="space-between" gap="3">{wipeNote}{install(false)}</Flex>
				</Flex>
			) : (
				<Flex mt="4" direction="column" gap="3">
					<Flex align="center" justify="space-between" gap="3">{wipeNote}{install(true)}</Flex>
					<Text fontSize="13px" color="var(--text-1)">
						{t("bootloaderMode.keepSecondary", { ns: "nav", defaultValue: "Or keep this firmware: {{replug}}", replug })}
					</Text>
				</Flex>
			))}
		</>
	)
	if (frame) return frame(title, content)
	return (
		<Box role={embedded ? undefined : "dialog"} aria-label={title} mx="auto" mb={embedded ? 0 : "6"} maxW={embedded ? undefined : "460px"} w={embedded ? "100%" : "90%"} px={embedded ? 0 : "6"} py={embedded ? 0 : "5"}
			bg={embedded ? undefined : "linear-gradient(180deg, var(--ink-2), var(--ink-1))"} border={embedded ? undefined : "1px solid var(--line-2)"} borderRadius="var(--r-lg)" boxShadow={embedded ? undefined : "var(--shadow-2)"}>
			<Text fontSize="16px" fontWeight="600" color="var(--text-0)">{title}</Text>
			{content}
		</Box>
	)
}
