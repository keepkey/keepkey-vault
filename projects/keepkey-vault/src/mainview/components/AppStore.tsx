import { useState } from "react"
import { Box, Flex, Text, Grid, Image } from "@chakra-ui/react"
import { useTranslation } from "react-i18next"
import supportIcon from "../assets/apps/support.svg"
import supportLight from "../assets/apps/support-light.svg"
import docsIcon from "../assets/apps/docs.svg"
import docsLight from "../assets/apps/docs-light.svg"
import academyIcon from "../assets/apps/academy.svg"
import academyLight from "../assets/apps/academy-light.svg"
import affiliatesIcon from "../assets/apps/affiliates.svg"
import affiliatesLight from "../assets/apps/affiliates-light.svg"
import bexIcon from "../assets/apps/bex.svg"
import bexLight from "../assets/apps/bex-light.svg"
import keepkeyIcon from "../assets/apps/keepkey.png"
import keepkeyLight from "../assets/apps/keepkey-light.svg"
import shapeshiftIcon from "../assets/apps/shapeshift.png"
import swapsproIcon from "../assets/apps/swapspro.png"
import swapsproLight from "../assets/apps/swapspro-light.svg"
import { rpcRequest } from "../lib/rpc"
import { DOCS_LINKS } from "../../shared/docs-links"

/** Docs and videos open in the system browser, not as a dApp window. */
const openExternal = (url: string) => { rpcRequest("openUrl", { url }).catch(() => {}) }

interface AppDef {
	id: string
	name: string
	description: string
	icon: string
	/** The same mark on a white plate, for light mode. Logos we do not own keep their one version. */
	iconLight?: string
	url: string
	enabled: boolean
	badge?: string
	/** If true, this app is internal (switches tab) rather than opening a URL */
	internal?: boolean
	/** Colour of the letter shown when the app has no logo */
	accent?: string
	/** Opens in the system browser instead of as a dApp (docs, not an app) */
	external?: boolean
	/** Transparent mark with no background of its own: drawn inset on the tile so it reads
	 *  at the same size as the full square app icons. */
	glyph?: boolean
}

function useApps(): AppDef[] {
	const { t } = useTranslation("appstore")
	return [
		{
			id: "keepkey",
			name: t("keepkeyName"),
			description: t("keepkeyDescription"),
			icon: keepkeyIcon,
			iconLight: keepkeyLight,
			url: "https://keepkey.com",
			enabled: true,
			accent: "var(--gold)",
		},
		{
			id: "bex",
			name: t("bexName"),
			description: t("bexDescription"),
			icon: bexIcon,
			iconLight: bexLight,
			url: "https://keepkey.com/bex",
			enabled: true,
			accent: "var(--gold)",
		},
		{
			id: "shapeshift",
			name: t("shapeshiftName"),
			description: t("shapeshiftDescription"),
			icon: shapeshiftIcon,
			url: "https://app.shapeshift.com",
			enabled: true,
			accent: "var(--teal)",
			glyph: true,
		},
		{
			id: "safe",
			name: t("safeName", { defaultValue: "Safe{Wallet}" }),
			description: t("safeDescription", { defaultValue: "Shared multisig accounts on EVM chains. Connect your KeepKey as an owner." }),
			icon: "https://app.safe.global/favicons/apple-touch-icon.png",
			url: "https://app.safe.global",
			enabled: true,
			accent: "var(--teal)",
		},
		{
			id: "swapspro",
			name: t("swapsproName"),
			description: t("swapsproDescription"),
			icon: swapsproIcon,
			iconLight: swapsproLight,
			url: "https://swaps.pro",
			enabled: true,
			accent: "var(--teal)",
		},
		{
			id: "support",
			name: t("supportName"),
			description: t("supportDescription"),
			icon: supportIcon,
			iconLight: supportLight,
			url: "https://support.keepkey.com",
			enabled: true,
			accent: "var(--gold)",
		},
		{
			id: "docs",
			name: t("docsName"),
			description: t("docsDescription"),
			icon: docsIcon,
			iconLight: docsLight,
			url: DOCS_LINKS.docsHome,
			enabled: true,
			accent: "var(--gold)",
			external: true,
		},
		{
			id: "academy",
			name: t("academyName", { defaultValue: "KeepKey Academy" }),
			description: t("academyDescription", { defaultValue: "Short videos that walk through KeepKey one step at a time" }),
			icon: academyIcon,
			iconLight: academyLight,
			url: DOCS_LINKS.watchAll,
			enabled: true,
			accent: "var(--gold)",
			external: true,
		},
		{
			id: "affiliates",
			name: t("affiliatesName"),
			description: t("affiliatesDescription"),
			icon: affiliatesIcon,
			iconLight: affiliatesLight,
			url: "https://affiliates.keepkey.com",
			enabled: true,
			accent: "var(--gold)",
		},
		{
			id: "coincap",
			name: t("coincapName"),
			description: t("coincapDescription"),
			icon: "https://coincap.io/static/logo_mark.png",
			url: "https://coincap.io",
			enabled: true,
			accent: "var(--teal)",
			glyph: true,
		},
		{
			id: "venice",
			name: t("veniceName"),
			description: t("veniceDescription"),
			icon: "https://venice.ai/apple-touch-icon.png",
			url: "https://venice.ai",
			enabled: true,
			accent: "var(--gold)",
		},
	]
}

/** 56px icon tile. Square app icons fill it; transparent marks (`glyph`) sit inside with
 *  padding. A remote icon that fails to load (offline, moved, blocked) shows the app's first
 *  letter instead of a broken image. */
function AppIcon({ app }: { app: AppDef }) {
	const [failedSrc, setFailedSrc] = useState<string | null>(null)
	const failed = !app.icon || failedSrc === app.icon
	return (
		<Box
			w="56px"
			h="56px"
			flexShrink={0}
			borderRadius="14px"
			bg="var(--ink-3)"
			css={{ "[data-mode=light] &": { background: "#fff", borderColor: "var(--line)" }, "& .kk-app-light": { display: "none" }, "[data-mode=light] & .kk-app-light": { display: "block" }, "[data-mode=light] & .kk-app-dark": { display: "none" } }}
			border="1px solid var(--line-2)"
			display="grid"
			placeItems="center"
			mb="5"
			overflow="hidden"
			position="relative"
		>
			{failed ? (
				<Text as="span" aria-hidden="true" fontSize="24px" fontWeight="600" lineHeight="1" color={app.accent ?? "var(--text-1)"}>
					{app.name.trim().charAt(0).toUpperCase()}
				</Text>
			) : <>
				{app.iconLight && <Image className="kk-app-light" src={app.iconLight} alt="" w="100%" h="100%" draggable={false} />}
				<Image
					className={app.iconLight && "kk-app-dark"}
					src={app.icon}
					alt=""
					w="100%"
					h="100%"
					p={app.glyph ? "8px" : "0"}
					objectFit="contain"
					draggable={false}
					onError={() => setFailedSrc(app.icon)}
				/>
			</>}
		</Box>
	)
}

interface AppStoreProps {
	onOpenApp: (url: string) => void
	onOpenKeepKey: () => void
}

export function AppStore({ onOpenApp, onOpenKeepKey }: AppStoreProps) {
	const { t } = useTranslation("appstore")
	const APPS = useApps()
	const handleClick = (app: AppDef) => {
		if (!app.enabled) return
		if (app.internal) onOpenKeepKey()
		else if (app.external) openExternal(app.url)
		else if (app.url) onOpenApp(app.url)
	}

	return (
		<Flex flex="1" direction="column" align="center" px={{ base: "4", md: "8" }} py={{ base: "10", md: "16" }} className="v3-page-enter">
			<Box w="100%" maxW="1100px">
				{/* Hero header — eyebrow + Instrument Serif italic title */}
				<Box mb={{ base: "8", md: "12" }}>
					<Text
						fontSize="11px"
						color="var(--text-3)"
						letterSpacing="0.18em"
						textTransform="uppercase"
						mb="3"
						fontWeight="500"
					>
						{t("title")}
					</Text>
					<Text
						as="h1"
						fontWeight="500"
						letterSpacing="-0.01em"
						color="var(--text-0)"
						lineHeight="1"
						fontSize={{ base: "44px", md: "64px" }}
						m="0"
					>
						{t("heading")}
					</Text>
					<Text fontSize="15px" color="var(--text-2)" mt="3" maxW="520px" lineHeight="1.5">
						{t("subtitle")}
					</Text>
				</Box>

				<Grid templateColumns={{ base: "1fr", sm: "repeat(auto-fill, minmax(260px, 1fr))" }} gap="4">
					{APPS.map((app) => (
						<Box
							key={app.id}
							as="button"
							aria-disabled={!app.enabled}
							className="electrobun-webkit-app-region-no-drag"
							display="flex"
							flexDirection="column"
							alignItems="stretch"
							justifyContent="flex-start"
							h="100%"
							minW="0"
							textAlign="left"
							p="6"
							bg="var(--glass)"
							border="1px solid var(--line)"
							borderRadius="var(--r-lg)"
							cursor={app.enabled ? "pointer" : "default"}
							opacity={app.enabled ? 1 : 0.45}
							_hover={app.enabled ? { borderColor: "var(--line-2)", bg: "rgba(var(--tint),0.06)" } : {}}
							_focusVisible={{ outline: "2px solid var(--gold)", outlineOffset: "2px" }}
							transition="background .15s, border-color .15s"
							onClick={() => handleClick(app)}
							position="relative"
							overflow="hidden"
						>
							<AppIcon app={app} />

							<Flex align="center" gap="2" mb="1">
								<Text fontSize="17px" fontWeight="600" color="var(--text-0)" letterSpacing="-0.01em" minW="0" truncate>
									{app.name}
								</Text>
								{app.badge && (
									<Text
										fontSize="9.5px"
										fontFamily="mono"
										bg="var(--ink-3)"
										color="var(--text-2)"
										px="2"
										py="0.5"
										borderRadius="sm"
										fontWeight="500"
										letterSpacing="0.04em"
										lineHeight="1.4"
										textTransform="uppercase"
									>
										{app.badge}
									</Text>
								)}
							</Flex>
							<Text fontSize="13px" color="var(--text-2)" mb="6" lineHeight="1.5" lineClamp={3} title={app.description}>
								{app.description}
							</Text>

							{app.enabled && (
								<Flex align="center" gap="1.5" fontSize="12px" color="var(--text-3)" mt="auto">
									{!app.internal && (
										<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
											<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
											<path d="M15 3h6v6M10 14L21 3" />
										</svg>
									)}
									<Text as="span">{app.internal ? t("internal", { defaultValue: "Open" }) : t("open", { defaultValue: "Open" })}</Text>
								</Flex>
							)}
						</Box>
					))}
				</Grid>
			</Box>
		</Flex>
	)
}
