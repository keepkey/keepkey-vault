import { useUiTranslation } from "../i18n/ui"
import { isEnsName } from "../../shared/ens"
import { addressBookLabel, isAccountPublicKey, matchesAddressBookSearch } from "../lib/addressbook-label"
import { ALL_CHAIN_CONTACT_CAPABILITY, contactsForFirmware } from "../../shared/addressbook"
import { useState, useMemo, useCallback, useEffect } from "react"
import { Box, Flex, Text, Input, Button } from "@chakra-ui/react"
import { actionToneProps } from "./ui/ActionButton"
import { useTranslation } from "react-i18next"
import { rpcRequest } from "../lib/rpc"
import { CHAINS, getExplorerTxUrl, caipToNetworkId } from "../../shared/chains"
import { chainsByNetwork } from "../lib/chain-by-network"
import { isBitcoinOnlyVariant } from "../../shared/flags"
import { versionCompare } from "../../shared/firmware-versions"
import { AddressBookReadStatus } from "./AddressBookReadStatus"
import { useAddressBook } from "../hooks/useAddressBook"
import { AddressIdenticon } from "./AddressIdenticon"
import { AssetIcon } from "./AssetIcon"
import { AddAddressDialog } from "./AddAddressDialog"
import { DocsLink } from "./DocsLink"
import { DOCS_LINKS } from "../../shared/docs-links"
import { Z } from "../lib/z-index"
import { evmChainLabel } from "../../shared/chains"
import type { AddressBookEntry, AddressBookTx, AddressBookCertificationPreview, AppSettings, DeviceStateInfo } from "../../shared/types"
import { VaultIdentityBadge, VaultIdentityDetails } from './VaultIdentityBadge'
import { getDateLocale } from '../lib/date-locale'

const chainById = new Map(CHAINS.map(c => [c.id, c]))
const chainByNetwork = chainsByNetwork(CHAINS)

const shortDevice = (id?: string) => (id && id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-4)}` : (id || "Wallet"))
const EXTERNAL_TAB = "__external__"
const VAULT_TAB = '__vaults__'

interface DisplayEntry extends AddressBookEntry {
  /** All underlying entry ids this row represents (own EVM collapses the same
   *  address across eip155 networks into one card). Edit/delete/history act on
   *  every member id. */
  memberIds: string[]
  networkCount?: number
}

type BookDevice = Pick<DeviceStateInfo, 'deviceId' | 'state' | 'firmwareVersion' | 'firmwareVariant' | 'isHiddenWallet' | 'capabilities'>

/** Use the same device snapshot as the dashboard. A change retires any draft,
 *  contact lookup or pending certification from the previous session. */
export function AddressBookView({ deviceState }: { deviceState: BookDevice }) {
  const btcOnly = isBitcoinOnlyVariant(deviceState.firmwareVariant)
  const scope = JSON.stringify([deviceState.deviceId, deviceState.isHiddenWallet, btcOnly])
  return <DeviceAddressBook key={scope} deviceState={deviceState} btcOnly={btcOnly} />
}

function DeviceAddressBook({ deviceState, btcOnly }: { deviceState: BookDevice; btcOnly: boolean }) {
  const uiText = useUiTranslation()
  const { t } = useTranslation("addressbook")
  const { entries: allEntries, loading, failed, refetch, saveLabel, setCosigner, remove } = useAddressBook()
  const entries = useMemo(() => contactsForFirmware(allEntries, btcOnly), [allEntries, btcOnly])
  // "Connected" = device attached & identified (anything but disconnected/error, with an id).
  const connectedDeviceId = (deviceState.deviceId && deviceState.state !== "disconnected" && deviceState.state !== "error")
    ? deviceState.deviceId
    : undefined
  const [search, setSearch] = useState("")
  const [activeTab, setActiveTab] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [clearSignEnabled, setClearSignEnabled] = useState(false)
  const [certifying, setCertifying] = useState(false)
  const [certificationNotice, setCertificationNotice] = useState("")
  // No capability flag exists: a failed probe on this firmware image disables certification.
  const [certifyUnsupported, setCertifyUnsupported] = useState(false)

  const clearSignSupported = !!deviceState.firmwareVersion && versionCompare(deviceState.firmwareVersion, "7.16.0") >= 0
    && (!btcOnly || deviceState.capabilities?.includes(ALL_CHAIN_CONTACT_CAPABILITY))

  useEffect(() => {
    rpcRequest<AppSettings>("getAppSettings", undefined, 5000)
      .then(settings => {
        setClearSignEnabled(settings.addressBookClearsignEnabled); setCertifyUnsupported(!!settings.addressBookCertifyUnsupported)
        if (settings.addressBookClearsignEnabled && settings.addressBookCertificationStale) setCertificationNotice(uiText("Your contacts were certified by an older version of KeepKey Desktop and are no longer used. Certify contacts again."))
      })
      .catch(() => {})
  }, [])

  const toggleClearSign = useCallback(async () => {
    const enabled = !clearSignEnabled
    const settings = await rpcRequest<AppSettings>("setAddressBookClearsignEnabled", { enabled }, 5000)
    setClearSignEnabled(settings.addressBookClearsignEnabled)
    setCertificationNotice(enabled ? "ClearSign enabled — certify after contact changes." : "")
  }, [clearSignEnabled])

  // One review of every contact before the device is asked to certify them all.
  const [certifyPreview, setCertifyPreview] = useState<{ label: string; network: string; address: string }[] | null>(null)
  const [excludedContacts, setExcludedContacts] = useState<AddressBookCertificationPreview['excluded']>([])
  const reviewCertify = useCallback(async () => {
    setCertificationNotice("")
    try {
      const preview = await rpcRequest<AddressBookCertificationPreview>("previewAddressBookCertification", undefined, 30000)
      setExcludedContacts(preview.excluded)
      if (!preview.contacts.length) setCertificationNotice(preview.excluded.length
        ? preview.excluded.map(c => `${c.label} (${c.address}): ${c.reason}`).join('; ')
        : "Add at least one labeled contact supported by the connected firmware before certifying")
      else setCertifyPreview(preview.contacts)
    } catch (error: any) {
      setCertificationNotice(error?.message || "Could not list the contacts to certify")
    }
  }, [])

  const certify = useCallback(async (picked: { label: string; network: string; address: string }[]) => {
    setCertifyPreview(null)
    setCertifying(true)
    setCertificationNotice("")
    try {
      const result = await rpcRequest<{ revision: number; count: number; fingerprint: string }>("certifyAddressBook", { only: picked.map(c => ({ network: c.network, address: c.address })) }, 0)
      setCertificationNotice(`Certified ${result.count} contacts · revision ${result.revision} · ${result.fingerprint}`)
    } catch (error: any) {
      const message = error?.message || "Address Book certification failed"
      setCertificationNotice(message)
      rpcRequest<AppSettings>("getAppSettings", undefined, 5000)
        .then(settings => setCertifyUnsupported(!!settings.addressBookCertifyUnsupported))
        .catch(() => {})
    } finally {
      setCertifying(false)
    }
  }, [])

  // Collapse own EVM rows (same address across many eip155 networks) into one card,
  // keyed per device, retaining every member id + chain so ops aggregate correctly.
  const display = useMemo<DisplayEntry[]>(() => {
    const out: DisplayEntry[] = []
    const ownEvmByAddr = new Map<string, DisplayEntry>()
    for (const e of entries) {
      const fam = chainById.get(e.chainId)?.chainFamily
      if (e.kind === "own" && fam === "evm") {
        const key = `${e.deviceId}:${e.address}`
        const ex = ownEvmByAddr.get(key)
        if (ex) {
          ex.networkCount = (ex.networkCount || 1) + 1
          ex.memberIds.push(e.id)
          continue
        }
        const d: DisplayEntry = { ...e, networkCount: 1, memberIds: [e.id] }
        ownEvmByAddr.set(key, d)
        out.push(d)
      } else {
        out.push({ ...e, memberIds: [e.id] })
      }
    }
    return out
  }, [entries])

  // Keep device accounts separate from saved recipients and vaults.
  const deviceTabs = useMemo(() => {
    const byDevice = new Map<string, { deviceId: string; label: string; rows: DisplayEntry[] }>()
    for (const e of display) {
      if (e.kind !== "own" || e.vault) continue
      const key = e.deviceId || "unknown"
      const g = byDevice.get(key) || { deviceId: key, label: e.deviceLabel || shortDevice(e.deviceId), rows: [] }
      g.rows.push(e)
      byDevice.set(key, g)
    }
    return Array.from(byDevice.values())
  }, [display])

  // Most recently sent-to first (Send page), then most recently saved.
  const vaultRows = useMemo(() => display.filter(e => !!e.vault), [display])
  const externalRows = useMemo(() => display.filter(e => e.kind === "external" && !e.vault)
    .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0) || (b.savedAt || 0) - (a.savedAt || 0) || b.updatedAt - a.updatedAt), [display])

  const tabs = useMemo(() => {
    // Saved recipients first: always shown, and the tab the Address Book opens on.
    const list: Array<{ id: string; label: string; connected?: boolean; external?: boolean }> =
      [{ id: EXTERNAL_TAB, label: t("contacts", { defaultValue: "Saved recipients" }), external: true }]
    if (vaultRows.length) list.push({ id: VAULT_TAB, label: `${uiText("Vaults")} (${vaultRows.length})` })
    list.push(...deviceTabs.map(g => ({ id: g.deviceId, label: g.label, connected: g.deviceId === connectedDeviceId })))
    return list
  }, [deviceTabs, connectedDeviceId, t, uiText, vaultRows.length])

  // Resolve the active tab: explicit selection if still valid, else Saved recipients.
  const effectiveTab = (activeTab && tabs.some(tb => tb.id === activeTab)) ? activeTab : EXTERNAL_TAB

  const tabRows = useMemo<DisplayEntry[]>(() => {
    if (effectiveTab === EXTERNAL_TAB) return externalRows
    if (effectiveTab === VAULT_TAB) return vaultRows
    return deviceTabs.find(g => g.deviceId === effectiveTab)?.rows || []
  }, [effectiveTab, deviceTabs, externalRows, vaultRows])

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return tabRows.filter(e => matchesAddressBookSearch(e, q, t))
  }, [tabRows, search, t])

  const handleSave = useCallback((ids: string[], label: string) =>
    Promise.all(ids.map(id => saveLabel(id, label))).then(() => {}), [saveLabel])
  const handleCosigner = useCallback((ids: string[], on: boolean) =>
    Promise.all(ids.map(id => setCosigner(id, on))).then(() => {}), [setCosigner])
  const handleRemove = useCallback((ids: string[]) =>
    Promise.all(ids.map(id => remove(id))).then(() => {}), [remove])

  const showRows = tabRows.length > 0 || (!loading && !failed)
  const emptyRecipients = showRows && effectiveTab === EXTERNAL_TAB && externalRows.length === 0
  const hasOwnAddresses = emptyRecipients && deviceTabs.some(group =>
    group.rows.some(e => !isAccountPublicKey(e.address, chainById.get(e.chainId)?.chainFamily)))
  const showCertification = clearSignSupported && (externalRows.length > 0 || effectiveTab === VAULT_TAB)
  const selectTab = (id: string) => {
    setActiveTab(id)
    setSearch("")
  }

  const addButton = (
    <Button size="sm" variant={emptyRecipients ? "solid" : "outline"} borderColor="var(--gold)"
            bg={emptyRecipients ? "var(--gold)" : undefined} color={emptyRecipients ? "var(--ink-0)" : "var(--gold)"}
            borderRadius="10px" px="3" h={emptyRecipients ? "38px" : "34px"} flexShrink={0}
            _hover={{ bg: emptyRecipients ? "var(--gold-2)" : "rgba(233,196,106,0.10)" }} onClick={() => setAddOpen(true)}
            title={t("addAddressHint", { defaultValue: "Add an address to your Address Book" })}>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
      <Text fontSize="12.5px" fontWeight="700">{t("addAddress", { defaultValue: "Add Address" })}</Text>
    </Button>
  )
  return (
    <Box maxW="760px" mx="auto" w="full" px="4">
      <Flex align="center" justify="space-between" wrap="wrap" mb="3" mt="2" gap="2">
        <Flex align="center" gap="3" wrap="wrap">
          <Text as="h1" fontSize="lg" fontWeight="700" color="var(--text-0)">{t("title", { defaultValue: "Address Book" })}</Text>
          <DocsLink href={DOCS_LINKS.addressBook} />
        </Flex>
        {showRows && !emptyRecipients && <Flex gap="2" wrap="wrap">
          {showCertification && <Button size="sm" variant="outline" borderColor={clearSignEnabled ? "var(--teal)" : "var(--line)"} color={clearSignEnabled ? "var(--teal)" : "var(--text-2)"}
                  borderRadius="10px" px="3" h="34px" onClick={toggleClearSign}>
            {clearSignEnabled ? uiText("ClearSign on") : uiText("Enable ClearSign")}
          </Button>}
          {clearSignEnabled && showCertification && <Button size="sm" variant="outline" borderColor="var(--teal)" color="var(--teal)" borderRadius="10px" px="3" h="34px"
                  onClick={reviewCertify} disabled={certifying || !clearSignSupported || certifyUnsupported}
                  title={certifyUnsupported ? uiText("This firmware build cannot certify contacts") : undefined}>{certifying ? uiText("Review on device…") : uiText("Certify contacts")}</Button>}
          {addButton}
        </Flex>}
      </Flex>
      {certifyPreview && (
        <Box position="fixed" inset="0" zIndex={Z.dialog} display="flex" alignItems="center" justifyContent="center" bg="rgba(0,0,0,0.6)"
             onClick={() => setCertifyPreview(null)}>
          <Box bg="kk.cardBg" border="1px solid" borderColor="rgba(72,187,170,0.45)" borderRadius="16px" p="5" w="92%" maxW="540px" maxH="80vh" overflowY="auto"
               boxShadow="0 0 0 1px rgba(72,187,170,0.15), 0 8px 32px rgba(0,0,0,0.6)" onClick={(e) => e.stopPropagation()}>
            <Flex align="center" gap="2.5" mb="1">
              <Flex w="32px" h="32px" borderRadius="full" bg="rgba(72,187,170,0.15)" align="center" justify="center" flexShrink={0}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--teal)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
              </Flex>
              <Text fontSize="md" fontWeight="700" color="var(--text-0)">{uiText("Certify")}{" "}<Text as="span" color="var(--teal)">{certifyPreview.length}</Text>{" "}{uiText("contact")}{certifyPreview.length === 1 ? "" : "s"}?
              </Text>
            </Flex>
            <Text fontSize="xs" color="var(--text-2)" mb="3" pl="42px">{uiText("Your KeepKey signs this list. Sends to these addresses on these networks then show the name on your KeepKey.")}</Text>
            <Text fontSize="10px" color="var(--text-2)" mb="3">{uiText("Certificates cover the displayed destination label, address and network. The device still shows the full destination for each send. Cosigners, thresholds and token support are separate account metadata.")}</Text>
            {certifyPreview.length > 16 && <Text fontSize="11px" color="var(--gold)" mb="3">{uiText("Choose at most 16 destinations by removing entries from this review.")}</Text>}
            {excludedContacts.length > 0 && <Box mb="3">
              <Text fontSize="11px" color="var(--gold)">{t('certificationExcluded', { defaultValue: 'These contacts cannot be certified:' })}</Text>
              {excludedContacts.map((c, i) => <Text key={i} fontSize="11px" color="var(--text-2)">{c.label} ({c.address}): {c.reason}</Text>)}
            </Box>}
            <Flex direction="column" gap="2">
              {certifyPreview.map((c) => {
                const chain = CHAINS.find(ch => caipToNetworkId(ch.caip) === c.network)
                const key = `${c.network}:${c.address}`
                return (
                  <Flex key={key} align="center" gap="3" px="3" py="2.5" borderRadius="12px" bg="var(--ink-0)" border="1px solid" borderColor="var(--line)"
                        borderLeft="3px solid var(--gold)">
                    <AddressIdenticon seed={c.address.toLowerCase()} size={32} />
                    <Box flex="1" minW="0">
                      <Flex align="center" gap="2">
                        <Text fontSize="sm" fontWeight="700" color="var(--gold)" truncate>{c.label}</Text>
                        <Flex align="center" gap="1" px="1.5" py="0.5" borderRadius="6px" bg="rgba(255,255,255,0.05)" flexShrink={0}>
                          {chain && <AssetIcon caip={chain.caip} size={12} alt={chain.symbol} />}
                          <Text fontSize="10px" color="var(--text-1)">{chain?.coin || evmChainLabel(c.network.split(":")[1])?.name || c.network}</Text>
                        </Flex>
                      </Flex>
                      <Text fontSize="xs" color="var(--text-1)" fontFamily="mono" wordBreak="break-all">{c.address}</Text>
                    </Box>
                    <Box as="button" aria-label={`Leave ${c.label} out`} title={uiText("Leave out of this certification")} flexShrink={0}
                         w="26px" h="26px" borderRadius="full" color="var(--text-2)" _hover={{ color: "var(--rose)", bg: "rgba(224,140,123,0.12)" }}
                         onClick={() => setCertifyPreview(prev => {
                           const next = (prev || []).filter(p => `${p.network}:${p.address}` !== key)
                           return next.length ? next : null
                         })}>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" style={{ margin: "0 auto" }}><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
                    </Box>
                  </Flex>
                )
              })}
            </Flex>
            <Flex justify="flex-end" gap="2" mt="4">
              <Button size="sm" variant="outline" borderColor="var(--line)" color="var(--text-1)" onClick={() => setCertifyPreview(null)}>{uiText("Cancel")}</Button>
              <Button size="sm" bg="var(--teal)" color="black" fontWeight="700" disabled={certifyPreview.length > 16} _hover={{ opacity: 0.9 }} onClick={() => certify(certifyPreview)}>{uiText("Certify")}{" "}{certifyPreview.length}{" "}{uiText("on KeepKey")}</Button>
            </Flex>
          </Box>
        </Box>
      )}

      {showCertification && certificationNotice && <Text fontSize="11px" color="var(--text-2)" mb="3">{certificationNotice}</Text>}

      {/* Tabs: one per device + Saved recipients */}
      {tabs.length > 1 && (
        <Flex gap="1" mb="3" overflowX="auto" pb="1" borderBottom="1px solid var(--line)">
          {tabs.map(tb => {
            const active = tb.id === effectiveTab
            return (
              <Flex key={tb.id} as="button" align="center" gap="1.5" px="3" py="2" flexShrink={0}
                    borderBottom="2px solid" borderColor={active ? "var(--gold)" : "transparent"}
                    color={active ? "var(--text-0)" : "var(--text-2)"} fontSize="12.5px" fontWeight={active ? "700" : "500"}
                    _hover={{ color: "var(--text-0)" }} aria-pressed={active} onClick={() => selectTab(tb.id)}>
                {tb.external ? (
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
                ) : tb.id === VAULT_TAB ? null : (
                  <Box w="7px" h="7px" borderRadius="full" bg={tb.connected ? "var(--teal)" : "var(--text-2)"} title={tb.connected ? t("connected", { defaultValue: "Connected" }) : t("watchOnly", { defaultValue: "Watch-only" })} />
                )}
                {/* Device names can be long, so their tabs cut at 140px and show the full name on hover.
                    "Saved recipients" is fixed copy: never cut, it outgrows 140px in Portuguese and French
                    (the tab row scrolls sideways). */}
                {tb.external
                  ? <Text>{tb.label}</Text>
                  : <Text truncate maxW="140px" title={tb.label}>{tb.label}</Text>}
              </Flex>
            )
          })}
        </Flex>
      )}

      {tabRows.length > 0 && <Input value={search} onChange={(e) => setSearch(e.target.value)} aria-label={t("searchPlaceholder")}
             placeholder={t("searchPlaceholder", { defaultValue: "Search label or address…" })}
             size="sm" mb="3" bg="var(--ink-0)" border="1px solid var(--line)" color="var(--text-0)" />}

      <AddressBookReadStatus loading={loading} failed={failed} refetch={refetch} hasRows={tabRows.length > 0} />
      {!showRows ? null : emptyRecipients ? (
        <Flex direction="column" align="center" textAlign="center" py="10" px="4" gap="3" w="full" maxW="440px" mx="auto">
          <Box color="var(--gold)" aria-hidden="true">
            <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <rect x="5" y="2" width="16" height="20" rx="3" />
              <path d="M3 7h4M3 12h4M3 17h4M9 17c.5-3 7.5-3 8 0" />
              <circle cx="13" cy="9" r="2.5" />
            </svg>
          </Box>
          <Text as="h2" fontSize="md" fontWeight="600" color="var(--text-0)">{t("noContacts")}</Text>
          <Text fontSize="sm" color="var(--text-1)">{t("emptyHelp")}</Text>
          {addButton}
          <Text fontSize="xs" color="var(--text-2)">{t(hasOwnAddresses ? "ownAddressesHelp" : "receiveHelp")}</Text>
        </Flex>
      ) : visibleRows.length === 0 ? (
        <Text fontSize="sm" color="var(--text-2)" py="8" textAlign="center">
          {search.trim() ? t("noMatches") : t("noAddresses")}
        </Text>
      ) : (
        <Flex direction="column" gap="1.5">
          {visibleRows.map(e => <Row key={e.id} entry={e} connected={!!tabs.find(tb => tb.id === effectiveTab)?.connected && e.kind === "own"} onSave={handleSave} onRemove={handleRemove} onCosigner={deviceState.isHiddenWallet ? undefined : handleCosigner} />)}
        </Flex>
      )}

      {addOpen && <AddAddressDialog bitcoinOnly={btcOnly} isHiddenWallet={deviceState.isHiddenWallet} onClose={() => setAddOpen(false)} onAdded={() => selectTab(EXTERNAL_TAB)} />}
    </Box>
  )
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)
  // The address shortcut sits inside the row button. Keep its keyboard
  // action separate from the row's disclosure action.
  return (
    <Box as="span" role="button" tabIndex={0} aria-label={label} title={label} cursor="pointer" flexShrink={0}
         onKeyDown={e => {
           if (e.key === "Enter" || e.key === " ") {
             e.preventDefault()
             e.stopPropagation()
             e.currentTarget.click()
           }
         }}
         color={copied ? "var(--teal)" : "var(--text-3)"} _hover={{ color: "var(--text-1)" }}
         onClick={(e) => {
           e.stopPropagation()
           navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => {})
         }}>
      {copied ? (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
      )}
    </Box>
  )
}

function Row({ entry, connected, onSave, onRemove, onCosigner }: {
  entry: DisplayEntry
  connected?: boolean
  onSave: (ids: string[], label: string) => Promise<void> | void
  onRemove: (ids: string[]) => Promise<void> | void
  /** Absent in a passphrase session: co-signers are not saved for hidden wallets. */
  onCosigner?: (ids: string[], on: boolean) => Promise<void> | void
}) {
  const uiText = useUiTranslation()

  const { t } = useTranslation("addressbook")
  const chain = chainById.get(entry.chainId)
  const isOwn = entry.kind === "own"
  const isVault = !!entry.vault
  const accountKey = isAccountPublicKey(entry.address, chain?.chainFamily)
  // Own avatars are seeded by device (so a device's addresses share one identicon);
  // external contacts are seeded by their address.
  const seed = isOwn ? (entry.deviceId || entry.address) : entry.address
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  // The default own label is stored in English ("My RUNE"); edit what is shown.
  const shownLabel = addressBookLabel(entry, t) || ""
  const [draft, setDraft] = useState(shownLabel)
  const [history, setHistory] = useState<AddressBookTx[] | null>(null)

  const toggle = useCallback(() => {
    setExpanded(v => {
      const next = !v
      if (next && history === null) {
        Promise.all(entry.memberIds.map(id =>
          rpcRequest<AddressBookTx[]>("getAddressBookHistory", { entryId: id }, 8000).catch(() => [] as AddressBookTx[])
        )).then(lists => setHistory(lists.flat().sort((a, b) => b.broadcastAt - a.broadcastAt)))
      }
      return next
    })
  }, [entry.memberIds, history])

  return (
    <Box border="1px solid var(--line)" borderRadius="12px" bg="var(--ink-0)" overflow="hidden">
      <Flex as="button" w="full" align="center" gap="3" px="3" py="2.5" textAlign="left"
            _hover={{ bg: "var(--ink-1)" }} onClick={toggle} aria-expanded={expanded}>
        <Box position="relative" flexShrink={0}>
          <AddressIdenticon seed={seed} size={36} />
          {isOwn && (
            <Box position="absolute" bottom="-2px" right="-2px" w="11px" h="11px" borderRadius="full"
                 bg={connected ? "var(--teal)" : "var(--text-2)"} border="2px solid var(--ink-0)"
                 title={connected ? t("connected", { defaultValue: "Connected" }) : t("watchOnly", { defaultValue: "Watch-only" })} />
          )}
        </Box>
        <Flex direction="column" minW="0" flex="1" gap="0.5">
          <Flex align="center" gap="1.5">
            <Text fontSize="13px" fontWeight="600" color="var(--text-0)" truncate>
              {addressBookLabel(entry, t) || t("unlabeled", { defaultValue: "Unlabeled" })}
            </Text>
            {isVault && <VaultIdentityBadge vault={entry.vault!} />}
            {!isOwn && !isVault && (
              <Flex align="center" gap="0.5" px="1" py="0.5" borderRadius="sm" bg="rgba(224,140,123,0.12)" border="1px solid rgba(224,140,123,0.30)" flexShrink={0}>
                <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="var(--rose)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
                <Text fontSize="9px" fontWeight="700" color="var(--rose)" textTransform="uppercase" letterSpacing="0.04em">
                  {t("external", { defaultValue: "External" })}
                </Text>
              </Flex>
            )}
            {entry.isEns && <Text fontSize="9px" color="var(--teal)" px="1" borderRadius="sm" border="1px solid var(--teal)" title={entry.ensName}>ENS</Text>}
            {/* Older Vaults saved the ENS name itself. Never resolve it silently: the user re-adds it and confirms the address. */}
            {entry.networkId.startsWith("eip155:") && isEnsName(entry.address) && (
              <Text fontSize="9px" fontWeight="700" color="var(--rose)" px="1" borderRadius="sm" border="1px solid var(--rose)" title={uiText("Add this name again to confirm the address it points to")}>
                {uiText("Unresolved name")}
              </Text>
            )}
            {entry.cosigner && (
              <Text fontSize="9px" fontWeight="700" color="var(--gold)" textTransform="uppercase" letterSpacing="0.04em" px="1" borderRadius="sm" border="1px solid var(--gold)">
                {t("cosigner", { defaultValue: "Co-signer" })}
              </Text>
            )}
            {entry.networkCount && entry.networkCount > 1 && (
              <Text fontSize="9px" color="var(--text-3)" bg="var(--ink-2)" px="1" borderRadius="sm">
                {entry.networkCount} {t("networksLabel", { defaultValue: "networks" })}
              </Text>
            )}
          </Flex>
          {accountKey ? (
            <Text fontSize="11px" color="var(--text-2)">{t("extendedPublicKey", { ns: "receive" })}</Text>
          ) : <Text fontSize="11px" fontFamily="mono" color="var(--text-2)" wordBreak="break-all" lineHeight="1.4">
            {entry.address}
          </Text>}
          {isVault && <Text fontSize="10px" fontFamily="mono" color="var(--text-2)" wordBreak="break-all">{uiText("Vault ·")}{" "}{chain?.coin || evmChainLabel(entry.networkId.split(":")[1])?.name || entry.networkId} · {entry.vault!.threshold}{" "}{uiText("of")}{" "}{entry.vault!.cosigners.length}{" "}{uiText("cosigners")}{!entry.vault!.receiveEnabled && <> · {entry.vault!.fundingBlockedReason ? uiText(entry.vault!.fundingBlockedReason) : uiText("Not deployed")} · {uiText("do not fund")}</>}</Text>}
          {!isOwn && entry.savedAt && (
            <Text fontSize="10px" color="var(--text-3)">
              {t("addedOn", { defaultValue: "Added {{date}}", date: new Date(entry.savedAt).toLocaleDateString(getDateLocale()) })}
            </Text>
          )}
        </Flex>
        {!accountKey && <CopyButton value={entry.address} label={t("copyAddress", { defaultValue: "Copy address" })} />}
        {chain && !isVault && <AssetIcon caip={chain.caip} size={30} alt={chain.symbol} />}
      </Flex>

      {expanded && (
        <Box px="3" pb="3" pt="1" borderTop="1px solid var(--line)">
          {accountKey && (
            <Box my="3">
              <Text fontSize="xs" color="var(--text-1)" mb="2">{t("receiveHelp")}</Text>
              <Flex align="center" gap="3">
                <Text fontSize="11px" minW="0" fontFamily="mono" color="var(--text-2)" wordBreak="break-all">{entry.address}</Text>
                <CopyButton value={entry.address} label={t("copyPublicKey")} />
              </Flex>
            </Box>
          )}
          {entry.vault && <Box my="3"><VaultIdentityDetails vault={entry.vault} /><Text fontSize="10px" color="var(--gold)" mt="3">{uiText("Send to the vault address above. Cosigner addresses identify its owners.")}</Text></Box>}
          <Flex gap="2" mb="2" mt="2">
            {isVault ? <Text fontSize="10px" color="var(--text-2)">{uiText("Managed from its vault account or Bitcoin policy.")}</Text> : editing ? (
              <>
                <Input value={draft} onChange={(e) => setDraft(e.target.value)} size="xs" flex="1"
                       bg="var(--ink-0)" border="1px solid var(--line)" color="var(--text-0)" maxLength={100}
                       placeholder={t("labelPlaceholder", { defaultValue: "Label" })} />
                <Button {...actionToneProps("primary")} size="xs" onClick={async () => {
                  // Unchanged: keep the stored default so it still follows the language.
                  if (draft.trim() !== shownLabel) await onSave(entry.memberIds, draft.trim())
                  setEditing(false)
                }}>
                  {t("save", { ns: "common", defaultValue: "Save" })}
                </Button>
                <Button size="xs" variant="ghost" color="var(--text-2)" onClick={() => { setDraft(shownLabel); setEditing(false) }}>
                  {t("cancel", { ns: "common", defaultValue: "Cancel" })}
                </Button>
              </>
            ) : (
              <>
                <Button size="xs" variant="ghost" color="var(--text-2)" _hover={{ color: "var(--teal)" }} onClick={() => { setDraft(shownLabel); setEditing(true) }}>
                  {t("edit", { defaultValue: "Edit" })}
                </Button>
                {onCosigner && chain?.chainFamily === "evm" && (
                  <Button size="xs" variant="ghost" color="var(--text-2)" _hover={{ color: "var(--gold)" }} onClick={() => onCosigner(entry.memberIds, !entry.cosigner)}>
                    {entry.cosigner ? t("notCosigner", { defaultValue: "Not a co-signer" }) : t("markCosigner", { defaultValue: "Mark as Safe co-signer" })}
                  </Button>
                )}
                <Button size="xs" variant="ghost" color="var(--text-2)" _hover={{ color: "var(--rose)" }} onClick={() => onRemove(entry.memberIds)}>
                  {t("delete", { defaultValue: "Delete" })}
                </Button>
              </>
            )}
          </Flex>

          <Text fontSize="10px" color="var(--text-3)" textTransform="uppercase" letterSpacing="0.05em" mb="1">
            {t("outboundHistory", { defaultValue: "Outbound history" })}
          </Text>
          {history === null ? (
            <Text fontSize="xs" color="var(--text-2)">{t("loading", { defaultValue: "Loading…" })}</Text>
          ) : history.length === 0 ? (
            <Text fontSize="xs" color="var(--text-2)">{t("noOutbounds", { defaultValue: "No outbound history" })}</Text>
          ) : (
            <Flex direction="column" gap="1">
              {history.map(tx => {
                const txChain = chainByNetwork.get(caipToNetworkId(tx.caip)) || chain
                const url = txChain ? getExplorerTxUrl(txChain.id, tx.txid) : null
                return (
                  <Flex key={tx.id} align="center" justify="space-between" gap="2" fontSize="11px">
                    <Text color="var(--text-2)" fontFamily="mono">{new Date(tx.broadcastAt).toLocaleDateString(getDateLocale())}</Text>
                    <Text color="var(--text-1)" fontFamily="mono" truncate flex="1" textAlign="right">
                      {tx.amount ? `${tx.amount} ${tx.symbol || ""}` : (tx.symbol || "")}
                    </Text>
                    {url && (
                      <Text as="button" color="var(--teal)" onClick={() => rpcRequest("openUrl", { url }).catch(() => {})}>
                        {t("view", { defaultValue: "View" })}
                      </Text>
                    )}
                  </Flex>
                )
              })}
            </Flex>
          )}
        </Box>
      )}
    </Box>
  )
}
