import type { AddressPortfolio, DashboardTile } from './dashboard-tiles'
import type { DashboardGroup } from '../bun/dashboard-snapshot'
import type { SyncProgress } from './sync-progress'
import type { NftView } from './nfts'
import type { MoneroSendReview, MoneroStatus, EmulatorBuildInfo, EmulatorNextBuild } from './types'
import type { MultisigPolicyPreview,MultisigCosignerExport,BtcPsbtSigned } from "./multisig-policy"
import type { PasswordBankView, PasswordRiskFinding, PasswordRiskKind } from './password-bank'
import type { FileVaultAction, FileVaultResult } from './file-vault'
import type { SafeAccount, SafeContext, SafeCreateParams, SafeProposal, SafeTransfer, SafeTxReview, VaultAddParams, VaultAddReview } from './safe-multisig'
import type { VaultIdentity } from './vault-identity'
import type { MoneroNodeStatus } from './monero-node'
import type { VaultPortfolio } from './vault-portfolio'
import type {ProviderRefreshReason} from './provider-refresh'
import type { VaultAssetRequest, VaultAssetAccount } from './vault-asset-account'
import type { ZcashScanProgress, ZcashShieldedBalance } from './zcash-privacy'
import type { ClearSignReport } from './clearsign-report'
import type { NearDepositIdentity } from './near-deposit'
import type { TxDetailLine } from './tx-clearsign'
import type { ClearSignCentralAssetAuditHistory, ClearSignCentralAssetReview, ClearSignCentralAssetReviewResult, ClearSignCentralContractAudit, ClearSignCentralContractReview, ClearSignCentralStatus, ClearSignProtectionCaseStudy, RuntimeProviderNamed } from './types'
import type { TokenBalance, DeviceStateInfo, FirmwareProgress, FirmwareAnalysis, FatalEvent, PinRequest, CharacterRequest, ChainBalance, BuildTxParams, BuildTxResult, BroadcastResult, BtcAccountSet, BtcScriptType, EvmAddressSet, CustomToken, CustomChain, AppSettings, PasskeyStatus, PasskeyResetResult, PasskeyInventoryView, UpdateInfo, UpdateStatus, TokenVisibilityStatus, PairingRequestInfo, PairedAppInfo, SigningRequestInfo, ApiLogEntry, PioneerChainInfo, ReportMeta, ReportData, AuditReport, AuditPortfolioSnapshot, AuditMode, AuditDerivedAddress, AuditInspectResult, SwapAsset, SwapQuote, SwapQuoteParams, ExecuteSwapParams, SwapResult, SwapHealth, PendingSwap, SwapStatusUpdate, SwapHistoryRecord, SwapHistoryFilter, SwapHistoryStats, SwapUiState, SwapUiCommand, RecentActivity, BuildStakingTxParams, StakingPosition, DefiPosition, NameInfo, NameQuote, BuildNameRegTxParams, ZcashTransaction, ZcashTxBatch, ZcashTexPayment, EmulatorStatus, EmulatorWalletInfo, RegisteredDevice, WcSessionInfo, AddressBookEntry, AddressBookFilter, AddressBookTx, UsbDiagnosticReport, ClearSignEvent, ClearSignCoverageSummary, ClearSignAuditJob, ClearSignSolanaSchemaArtifact, ClearSignSolanaSchemaDraft, ClearSignEvmSchemaDraft, ClearSignEvmSchemaArtifact, ClearSignEvmSignedEntry, ClearSignProviderBundle, RngAuditReport, ClearSignProvider, ClearSignProviderInput, BtcPsbtReview, BtcWatchOnlyAccounts, BtcWatchOnlyPsbt, BtcBroadcastReview, BtcWatchOnlyImport, BtcWatchOnlyReceive, SafeInfo, PendingSafeTx, SolanaNonceInfo, SolanaNonceSetupResult } from './types'

/**
 * RPC Schema for Bun ↔ WebView communication.
 *
 * - bun.requests: Methods the WebView can call on Bun (incoming to Bun)
 * - bun.messages: Messages received by Bun
 * - webview.requests: Methods Bun can call on WebView (incoming to WebView)
 * - webview.messages: Messages received by the WebView (rpc.send from Bun)
 */
// BrowserView.defineRPC checks this schema. Keep the exact method names and
// parameter types instead of adding a catch-all request for unknown payloads.
export type VaultRPCSchema = {
  bun: {
    requests: {
      // ── Device lifecycle ──────────────────────────────────────────
      getDeviceState: { params: void; response: DeviceStateInfo }
      getZcashNu7Support: { params: void; response: { available: boolean; requiredFirmware: '7.17.0'; emulatorOnly: boolean; alphaOnly: true; signerKind: 'alpha-emulator' | 'physical-alpha' | null; sessionId: string; reason?: string } }
      retryConnect: { params: void; response: void }
      requestDeviceUnlock: { params: void; response: void }
      startBootloaderUpdate: { params: void; response: void }
      startFirmwareUpdate: { params: { variant?: 'multi' | 'bitcoin-only'; acknowledgeWipe?: import('./flash-wipe').WipeReason; requireOfficialSignatures?: boolean }; response: void }
      flashFirmware: { params: void; response: void }
      analyzeFirmware: { params: { data: string }; response: FirmwareAnalysis }
      flashCustomFirmware: { params: { data: string }; response: void }
      /** Onboarding breadcrumbs into vault-backend.log: wizard steps and app phase. */
      logOnboarding: { params: { event: string }; response: void }
      resetDevice: { params: { wordCount: 12 | 18 | 24; pin: boolean; passphrase: boolean; diceEntropy?: boolean }; response: void }
      recoverDevice: { params: { wordCount: 12 | 18 | 24; pin: boolean; passphrase: boolean }; response: void }
      loadDevice: { params: { mnemonic: string; pin?: string; passphrase?: boolean; label?: string }; response: void }
      verifySeed: { params: { wordCount: 12 | 18 | 24 }; response: { success: boolean; message: string } }
      verifySeedChallenge: { params: void; response: { positions: number[]; wordCount: number } }
      verifySeedSubmit: { params: { answers: { position: number; word: string }[] }; response: { success: boolean; message: string } }
      applySettings: { params: { label?: string; usePassphrase?: boolean; autoLockDelayMs?: number }; response: void }
      applyPolicy: { params: { policyName: string; enabled: boolean }; response: void }
      requestClearSignReview: { params: { chainId: number; to: string; data: string }; response: { queued: boolean; requestId?: string } }
      changePin: { params: void; response: void }
      removePin: { params: void; response: void }
      sendPin: { params: { pin: string }; response: void }
      sendPassphrase: { params: { passphrase: string }; response: void }
      sendCharacter: { params: { character: string }; response: void }
      sendCharacterDelete: { params: void; response: void }
      sendCharacterDone: { params: void; response: void }

      // ── Wallet operations (hdwallet pass-through) ─────────────────
      getFeatures: { params: void; response: any }
      ping: { params: { msg?: string }; response: any }
      // RNG health test — pulls entropy from the device and scores it. Device
      // interactive past the firmware's press-free budget, so call with a 0
      // timeout. See src/bun/rng-audit.ts for what the result can/cannot prove.
      rngAuditRun: { params: { bytes: number }; response: RngAuditReport }
      // Advanced-mode developer surface for creating and loading RAM-only
      // ClearSign identities. No endpoint persists a trust anchor.
      clearsignGetStudioStatus: { params: void; response: { advancedMode: boolean; firmwareVersion?: string } }
      clearsignAttestorGetPublicKey: { params: void; response: { publicKey: string; fingerprint: string } }
      clearsignBuildSolanaSchema: { params: ClearSignSolanaSchemaDraft; response: ClearSignSolanaSchemaArtifact }
      clearsignInspectSolanaSchema: { params: { payload: string }; response: ClearSignSolanaSchemaArtifact }
      clearsignAttestorSign: { params: { payload: string }; response: { payload: string; signature: string; publicKey: string; fingerprint: string; eventId: string } }
      clearsignLoadSessionSigner: { params: { keyId: number; publicKey: string; alias: string }; response: { ok: true; keyId: number; alias: string; fingerprint: string; eventId: string } }
      clearsignListEvents: { params: { limit?: number; outcome?: ClearSignEvent['outcome']; scope?: 'current-device' | 'all' } | void; response: ClearSignEvent[] }
      clearsignAlphaReview: { params: import('./alpha-review').AlphaReviewCommand; response: import('./alpha-review').AlphaReviewStatus }
      clearsignGetCoverage: { params: void; response: ClearSignCoverageSummary }
      clearsignListAuditJobs: { params: { limit?: number } | void; response: ClearSignAuditJob[] }
      clearsignGetCentralStatus: { params: void; response: ClearSignCentralStatus }
      clearsignGetCentralAssetHistory: { params: { caip: string }; response: ClearSignCentralAssetAuditHistory[] }
      clearsignBuildCentralAssetReview: { params: { caip: string; evidenceHash: string; reviewerPublicKey: string; role: 'semantics-review' | 'security-review'; decision: 'approve' | 'reject' }; response: { statement: Omit<ClearSignCentralAssetReview, 'signature'>; digest: string; canonical: string } }
      clearsignSignCentralReview: { params: Omit<ClearSignCentralAssetReview, 'signature'> | Omit<ClearSignCentralContractReview, 'signature'>; response: ClearSignCentralAssetReview | ClearSignCentralContractReview }
      clearsignGetConfiguredReviewerIdentity: { params: { role: 'semantics-review' | 'security-review' }; response: { role: 'semantics-review' | 'security-review'; publicKey: string; fingerprint: string } }
      clearsignSubmitCentralAssetReview: { params: ClearSignCentralAssetReview; response: ClearSignCentralAssetReviewResult }
      clearsignGetCentralContractAudit: { params: { auditId: string }; response: ClearSignCentralContractAudit }
      clearsignBuildCentralContractReview: { params: { auditId: string; evidenceHash: string; reviewerPublicKey: string; role: 'semantics-review' | 'security-review'; decision: 'approve' | 'reject' }; response: { statement: Omit<ClearSignCentralContractReview, 'signature'>; digest: string; canonical: string } }
      clearsignSubmitCentralContractReview: { params: ClearSignCentralContractReview; response: Record<string, unknown> }
      clearsignGetProtectionCaseStudies: { params: void; response: ClearSignProtectionCaseStudy[] }
      // Provider-key ceremony. The mnemonic is read off the device screen and
      // typed back in; the derived PRIVATE key stays in host memory for this
      // Studio session only (never on disk, never returned to the renderer).
      clearsignDeriveProviderKey: { params: { childMnemonic: string; alias: string; wordCount: number; index: number }; response: { alias: string; publicKeyHex: string; fingerprint: string } }
      clearsignClearProviderKey: { params: void; response: { cleared: boolean } }
      // Runtime-tier EVM v0x02 descriptions signed by the session provider key. Bundles are public only.
      clearsignBuildEvmSchema: { params: { draft: ClearSignEvmSchemaDraft; keyId: number }; response: ClearSignEvmSchemaArtifact }
      clearsignSignEvmSchema: { params: { draft: ClearSignEvmSchemaDraft; keyId: number }; response: ClearSignEvmSignedEntry & { alias: string; publicKeyHex: string; fingerprint: string } }
      clearsignExportProviderBundle: { params: { alias: string; publicKeyHex: string; keyId?: number; signedPayloads: string[] }; response: { filePath: string; bundle: ClearSignProviderBundle } }
      clearsignImportProviderBundle: { params: { json: string }; response: { bundle: ClearSignProviderBundle; entries: ClearSignEvmSignedEntry[] } }
      // Third-party ClearSign providers the user added. The device asks to
      // trust each one per session ("NOT verified by KeepKey"); adding needs
      // AdvancedMode, since the runtime tier does nothing without it.
      clearsignListProviders: { params: void; response: ClearSignProvider[] }
      clearsignAddProvider: { params: ClearSignProviderInput; response: ClearSignProvider[] }
      clearsignRemoveProvider: { params: { id: string }; response: ClearSignProvider[] }
      // Open a URL in the user's default browser (escapes the WebView).
      // The system WebView blocks target=_blank, so explorer/docs links
      // route through here instead. Bun shells out to the OS-native opener.
      openExternal: { params: { url: string }; response: { ok: true } }
      wipeDevice: { params: void; response: any }
      cancelDeferredWipe: { params: void; response: void }
      // Sends a Cancel message to the device — aborts whatever confirm/PIN/
      // passphrase prompt is on screen and frees the transport lock so the
      // user can back out of an in-flight signing flow without unplugging.
      cancelDeviceSigning: { params: void; response: { ok: boolean } }
      cancelForegroundDeviceOperation: { params: void | { swapQuoteId: string }; response: { ok: boolean } }
      // Types defined in types.ts: GetPublicKeysParams, BtcGetAddressParams, EthGetAddressParams, EthSignTxParams, BtcSignTxParams
      getPublicKeys: { params: any; response: any }

      // ── Address derivation ────────────────────────────────────────
      btcGetAddress: { params: any; response: any }
      ethGetAddress: { params: any; response: any }
      cosmosGetAddress: { params: any; response: any } // TODO: type
      thorchainGetAddress: { params: any; response: any } // TODO: type
      mayachainGetAddress: { params: any; response: any } // TODO: type
      osmosisGetAddress: { params: any; response: any } // TODO: type
      xrpGetAddress: { params: any; response: any } // TODO: type
      solanaGetAddress: { params: any; response: any }
      tronGetAddress: { params: any; response: any }
      tonGetAddress: { params: any; response: any }

      // ── Transaction signing ───────────────────────────────────────
      btcSignTx: { params: any; response: any }
      /** PSBT to sign: base64 of the dropped file or pasted text. No network; works offline. */
      btcPsbtAnalyze: { params: { data: string; name?: string; expectedVaultPolicyId?: string }; response: BtcPsbtReview }
      /** Signs only the PSBT bun holds for this review id, in the wallet session it was checked in. */
      btcPsbtSign: { params: { id: string }; response: BtcPsbtSigned }
      btcPsbtShowFile: { params: void; response: void }
      btcMultisigCosigner: {params:{scriptType:'p2wsh'|'p2sh-p2wsh'|'p2sh';accountIndex:number};response:MultisigCosignerExport}
      btcMultisigPolicy: {params:{data:string;name?:string;save?:boolean};response:MultisigPolicyPreview}
      btcMultisigPolicies: {params:void;response:MultisigPolicyPreview[]}
      btcMultisigPolicyDelete: {params:{id:string};response:void}
      /** Watch-only Create PSBT (no device). Accounts come from the saved wallet; chain data from getBtcBackend(). */
      btcWatchOnlyAccounts: { params: { deviceId?: string } | void; response: BtcWatchOnlyAccounts }
      /** Electrum wallet file or bare x/y/zpub (data = text, fileBytes = base64). save=false previews. */
      btcWatchOnlyImport: { params: { data?: string; fileBytes?: string; label?: string; fingerprint?: string; path?: string; save?: boolean }; response: BtcWatchOnlyImport }
      btcWatchOnlyDeviceMatch: { params: { deviceId: string }; response: { match: boolean } }
      btcWatchOnlyReceive: { params: { deviceId?: string } | void; response: BtcWatchOnlyReceive }
      btcWatchOnlyShowAddress: { params: { deviceId: string; index: number }; response: { address: string } }
      btcWatchOnlyBuildPsbt: { params: { deviceId?: string; scriptType: 'p2wpkh' | 'p2sh-p2wpkh' | 'p2pkh' | 'p2tr'; accountIndex: number; to: string; amount: string; isMax: boolean; feeLevel: 1 | 3 | 5 }; response: BtcWatchOnlyPsbt }
      /** Signed PSBT or raw tx hex, base64 of the dropped bytes. send=false reviews, send=true broadcasts. */
      btcBroadcastSigned: { params: { data: string; send?: boolean; backend?: string; backendId?: string }; response: BtcBroadcastReview }
      /** Electrum watch-only export of one loaded account. save=true writes the wallet file to ~/Downloads. fingerprint null = unknown. */
      btcWatchOnlyExport: { params: { accountIndex: number; scriptType: 'p2wpkh' | 'p2sh-p2wpkh' | 'p2pkh' | 'p2tr'; save?: boolean; format?: 'electrum' | 'desktop' }; response: { key: string; fingerprint: string | null; derivation: string; publicWallet: string | null; filePath?: string } }
      ethSignTx: { params: any; response: any }
      ethSignMessage: { params: any; response: any } // TODO: type
      ethSignTypedData: { params: any; response: any } // TODO: type
      ethVerifyMessage: { params: any; response: any } // TODO: type
      cosmosSignTx: { params: any; response: any } // TODO: type
      thorchainSignTx: { params: any; response: any } // TODO: type
      mayachainSignTx: { params: any; response: any } // TODO: type
      osmosisSignTx: { params: any; response: any } // TODO: type
      xrpSignTx: { params: any; response: any } // TODO: type
      solanaSignTx: { params: any; response: any }
      solanaSignOffchainMessage: { params: any; response: any }
      tronSignTx: { params: any; response: any }
      tronSignMessage: { params: any; response: any }
      tronVerifyMessage: { params: any; response: any }
      tronSignTypedHash: { params: any; response: any }
      tonSignTx: { params: any; response: any }
      tonSignMessage: { params: any; response: any }
      hiveGetPublicKey: { params: any; response: any }
      hiveGetRoleKeys: { params: { accountIndex?: number }; response: { owner: string; active: string; posting: string; memo: string } }
      hiveGetAccount: { params: { pubkey: string }; response: { success?: boolean; noAccount?: boolean; account?: { name: string; hive: string; hbd: string; hp?: string; rcPercent?: number } } }
      hiveUsernameAvailable: { params: { name: string }; response: { success: boolean; available: boolean; reason?: string } }
      // Self-serve onboarding (KEEPKEY-187/188): read-only, via api.keepkey.info.
      hiveLookupAccount: { params: { name: string }; response: { found: boolean; account?: import('./hive-onboarding').HiveAccountAuthorities } }
      hiveAccountCreationFee: { params: undefined; response: { fee: string } }
      hiveShowRoleKey: { params: { role: 'owner' | 'active' | 'posting' | 'memo'; accountIndex?: number }; response: { publicKey: string } }
      hiveCreateAccount: { params: { username: string; accountIndex?: number }; response: { status: number; success?: boolean; txid?: string; username?: string; error?: string; retryAfter?: number } }
      hiveSignTx: { params: any; response: any }
      // ── Magi (VSC) swaps: HIVE / HBD / BTC ─────────────────────────────
      // Quotes stay in Bun; the webview executes a quoteId, never operations.
      magiCapability: { params: void; response: { capability: import('./magi-config').HiveOpsCapability } }
      magiQuote: { params: { from: 'HIVE' | 'HBD'; to: import('./magi-config').MagiAsset; amount: string; btcAddress?: string }; response: import('./magi-config').MagiQuoteView }
      magiExecute: { params: { quoteId: string }; response: import('./magi-config').MagiSwapRecord }
      magiRecords: { params: void; response: import('./magi-config').MagiSwapRecord[] }
      magiReviewRetry: { params: { id: string }; response: import('./magi-config').MagiRetryView }
      magiRetry: { params: { reviewId: string }; response: import('./magi-config').MagiSwapRecord }
      magiBalance: { params: void; response: { username: string; hive: string; hbd: string } }
      magiWithdraw: { params: { asset: 'HIVE' | 'HBD'; amount?: string }; response: { txid: string; amount: string; asset: 'HIVE' | 'HBD' } }
      /** BTC → HIVE/HBD. Creates a mapping at Magi: call only when the user continues. */
      magiBtcDepositAddress: { params: { assetOut: 'HIVE' | 'HBD' }; response: { address: string; username: string; assetOut: 'HIVE' | 'HBD' } }

      // ── Pioneer integration ─────────────────────────────────────────
      getBalances: { params: { forceRefresh?: boolean; swapDestCaips?: string[]; userInitiated?: boolean; refreshReason?: ProviderRefreshReason }; response: ChainBalance[] }
      getSyncDiagnostics: {params:void;response:{balanceSync:SyncProgress|null;recentSyncs:SyncProgress[];connectivity:Array<{online:boolean;durationMs:number;checkedAt:number;status?:number;reason?:string}>}}
      /** forceRefresh defaults to TRUE (user-clicked refresh / tx pushes must bypass
       *  Pioneer's cache). Pass false only when Pioneer's cache is known-fresh. */
      getBalance: { params: { chainId: string; forceRefresh?: boolean; refreshReason?: ProviderRefreshReason }; response: ChainBalance }
      verifyTokenBalance: { params: { chainId: string; owner: string; caip: string }; response: { balance: string } }
      buildTx: { params: BuildTxParams; response: BuildTxResult }
      // `to`/`amount`/`symbol`/`caip`/`fromAddress` populate the Address Book
      // (R3/R4/R7). `fromAddress` is also required when broadcasting a custom
      // EVM chain so the recovered signer is checked against the signed request
      // rather than mutable UI selection.
      broadcastTx: { params: { chainId: string; signedTx: any; to?: string; amount?: string; fee?: string; symbol?: string; caip?: string; fromAddress?: string }; response: BroadcastResult }

      // ── DeFi positions (Zapper) ──────────────────────────────────────
      getDefiPositions: { params: { address: string }; response: DefiPosition[] }

      // ── Staking / delegation ─────────────────────────────────────────
      getStakingPositions: { params: { chainId: string; address: string }; response: StakingPosition[] }
      buildDelegateTx: { params: BuildStakingTxParams; response: BuildTxResult }
      buildUndelegateTx: { params: BuildStakingTxParams; response: BuildTxResult }

      // ── THORName / MAYAName registration ──────────────────────────────
      lookupName: { params: { chainId: string; name: string }; response: NameInfo }
      getNameQuote: { params: { chainId: string }; response: NameQuote }
      buildNameRegistrationTx: { params: BuildNameRegTxParams; response: BuildTxResult }

      getMarketData: { params: { caips: string[] }; response: any }
      getFees: { params: { chainId: string }; response: any }
      isEvmContract: { params: { chainId: string; address: string }; response: boolean }

      // ── Bitcoin multi-account ─────────────────────────────────────────
      getBtcAccounts: { params: void; response: BtcAccountSet }
      addBtcAccount: { params: void; response: BtcAccountSet }
      setBtcSelectedXpub: { params: { accountIndex: number; scriptType: BtcScriptType }; response: void }
      getBtcAddressIndices: { params: { xpub: string; scriptType: BtcScriptType }; response: {
        receiveIndex: number
        changeIndex: number
        discoveryAvailable: boolean
        source: 'pioneer' | 'blockbook' | 'core' | 'electrum' | 'esplora' | 'device-only'
        warning?: string
      } }

      // ── UTXO altcoin multi-account (LTC/DOGE/DASH/…) ───────────────────
      // Persist a discovered account's xpubs to the device-scoped pubkey cache
      // so funds beyond account 0 show + spend across reconnect. Non-BTC only
      // (Bitcoin uses the in-memory BtcAccountManager).
      addUtxoAccount: {
        // `find`: a single funded address from Audit. `covered` says whether the
        // provider's address list for that account key includes it (null: the
        // lookup failed). A branch total alone cannot prove it is counted.
        params: { chainId: string; level: number; auditId?: string; find?: { addressNList: number[]; scriptType: string } }
        response: { saved: number; account: number; refreshed?: Array<{ pathStr: string; scriptType: string; balance: string }> | null; covered?: boolean | null }
      }
      // Tracked account indices for a non-BTC UTXO chain: 0 plus anything
      // persisted via addUtxoAccount (asset-page "+" or audit "track").
      getUtxoAccounts: { params: { chainId: string }; response: { accounts: number[] } }

      // ── Accounts of THORChain, Maya, Cosmos, Osmosis, XRP, Solana, TRON, TON ──
      // One path is one account (shared/chain-accounts.ts). The coin's own path comes first and is never removed.
      getChainAccounts: { params: { chainId: string }; response: { accounts: Array<{ path: string; address?: string }> } }
      // Without a path: the next account number. The KeepKey must give an address for it before it is saved.
      addChainAccount: { params: { chainId: string; path?: string }; response: { accounts: Array<{ path: string; address?: string }>; path: string } }
      removeChainAccount: { params: { chainId: string; path: string }; response: { accounts: Array<{ path: string; address?: string }> } }

      // ── EVM multi-address ──────────────────────────────────────────────
      safeList: { params: void | { saved?: boolean }; response: SafeContext }
      safeDiscover: { params: { force?: boolean }; response: import('./safe-multisig').SafeDiscoveryResult }
      listVaults: { params: void; response: VaultIdentity[] }
      listSavedVaults: { params: void; response: VaultIdentity[] }
      getVaultPortfolios: { params: { refresh?: boolean } | void; response: VaultPortfolio[] }
      setVaultTotalInclusion: { params: { vaultId: string; include: boolean }; response: { success: true } }
      vaultAccountGet: { params: VaultAssetRequest; response: VaultAssetAccount }
      safeOpenVaultAccount: { params: VaultAssetRequest; response: VaultAssetAccount }
      vaultAddPreview: { params: VaultAddParams; response: VaultAddReview }
      vaultAddConfirm: { params: { reviewId: string }; response: VaultIdentity }
      checkNearDepositAddress: { params: { chainId: string; address: string }; response: NearDepositIdentity }
      recheckNearSwapDeposit: { params: { quoteId: string }; response: NearDepositIdentity }
      checkVaultDestination: { params: { networkId: string; address: string; assetCaip: string }; response: { allowed: boolean } }
      safePrepareCreate: { params: SafeCreateParams; response: SafeTxReview }
      safeSaveSetup: { params: { reviewId: string }; response: SafeAccount }
      safeInspect: { params: { address: string; name: string }; response: SafeAccount }
      safeImport: { params: { address: string; name: string; expectedOwners: string[]; expectedThreshold: number }; response: SafeAccount }
      safeSync: { params: { address: string }; response: import('./safe-multisig').SafeSyncResult }
      safePublish: { params: { hash: string }; response: { hash: string } }
      safeRefresh: { params: { address: string }; response: SafeAccount }
      safePropose: { params: { safe: string } & SafeTransfer; response: SafeProposal }
      safeImportProposal: { params: { json: string; expectedSafe?: string; expectedAsset?: 'ETH' | 'USDC' }; response: SafeProposal }
      safeSigningData: { params: { hash: string }; response: { addressNList: number[]; typedData: any } }
      safeAddSignature: { params: { hash: string; signature: string }; response: SafeProposal }
      safePrepareExecute: { params: { hash: string }; response: SafeTxReview }
      safeBroadcast: { params: { reviewId: string; signedTx: string }; response: { txid: string; safe: SafeAccount } }
      getEvmAddresses: { params: void; response: EvmAddressSet }
      addEvmAddressIndex: { params: { index?: number }; response: EvmAddressSet }
      removeEvmAddressIndex: { params: { index: number }; response: EvmAddressSet }
      setEvmSelectedIndex: { params: { index: number }; response: void }

      // ── Chain discovery (Pioneer catalog) ──────────────────────────────────
      browseChains: { params: { query?: string; page?: number; pageSize?: number }; response: { chains: PioneerChainInfo[]; total: number; page: number; pageSize: number } }

      // ── Custom tokens & chains ──────────────────────────────────────────
      getLocalTokens: { params: { chainId: string; owner: string }; response: TokenBalance[] }
      addCustomToken: { params: { chainId: string; contractAddress: string }; response: CustomToken & { holdings?: Array<{ address: string; balance: string }> } }
      removeCustomToken: { params: { chainId: string; contractAddress: string }; response: void }
      getCustomTokens: { params: void; response: CustomToken[] }
      setCustomTokenIcon: { params: { chainId: string; contractAddress: string; iconUrl: string }; response: CustomToken }
      addCustomChain: { params: CustomChain; response: void }
      removeCustomChain: { params: { chainId: number }; response: void }
      getCustomChains: { params: void; response: CustomChain[] }

      // ── Token visibility (spam filter) ──────────────────────────────────
      setTokenVisibility: { params: { caip: string; status: TokenVisibilityStatus }; response: void }
      /** The user's name for a token (shown in place of its symbol); empty removes it. */
      setTokenName: { params: { caip: string; symbol: string }; response: void }
      /** Shared dashboard grid (every wallet sees the same tiles). Each entry carries its last known value. */
      getDashboard: { params: void; response: DashboardGroup[] }
      /** What a tile can point at: saved KeepKeys (label, last total) and saved vaults. */
      getDashboardSources: { params: void; response: { devices: Array<{ deviceId: string; label: string; totalUsd: number | null; updatedAt: number }>; vaults: Array<{ id: string; name: string; address: string; chainId: string }> } }
      /** What any address holds, read through the gateway and kept five minutes. networkId `eip155:*` reads every EVM network. */
      getAddressPortfolio: { params: { networkId: string; address: string; force?: boolean }; response: AddressPortfolio }
      saveDashboardTile: { params: DashboardTile; response: void }
      deleteDashboardTile: { params: { id: string }; response: void }
      /** New order of one dashboard's tiles, all ids in one call. */
      reorderDashboardTiles: { params: { dashboardId: string; ids: string[] }; response: void }
      createDashboard: { params: { name: string }; response: { id: string } }
      renameDashboard: { params: { id: string; name: string }; response: void }
      deleteDashboard: { params: { id: string }; response: void }
      /** One dashboard as a shareable file. Accounts, KeepKeys and vaults are left out unless includePrivate. */
      exportDashboard: { params: { dashboardId: string; includePrivate: boolean }; response: string }
      /** One tile as a shareable file (the person asked for exactly this tile). */
      exportDashboardTile: { params: { id: string }; response: string }
      /** A file with a dashboard name becomes a new dashboard; a tile file is added to `dashboardId`. */
      importDashboard: { params: { json: string; dashboardId: string }; response: { added: number; skipped: string[]; dashboardId: string } }
      removeTokenVisibility: { params: { caip: string }; response: void }
      getTokenVisibilityMap: { params: void; response: Record<string, TokenVisibilityStatus> }

      // ── Zcash Shielded (Orchard) ──────────────────────────────────────
      zcashCachedBalance: { params: void; response: { available: number; pending: number } | null }
      // Summary omits the wallet address and viewing key. Peek also avoids
      // starting a helper, verification or scan when checking a quiet scan.
      zcashShieldedStatus: { params: void | { mode: 'summary' | 'peek' }; response: {
        ready: boolean; fvk_loaded: boolean; address: string | null
        fvk: { ak: string; nk: string; rivk: string } | null
        synced_to: number | null; keepkey_release_block: number | null
        verified: boolean; synced: boolean; verifying: boolean
        scanning: boolean; scanProgress: ZcashScanProgress | null; scanFailed: boolean
      } }
      zcashShieldedInit: { params: { account?: number }; response: { fvk: { ak: string; nk: string; rivk: string }; address: string } }
      zcashShieldedScan: { params: { startHeight?: number; fullRescan?: boolean; quick?: boolean }; response: { balance: number; notes_found: number; synced_to: number } }
      // max_send / max_deshield: the most one payment can move, across as many
      // transactions as the 16-action device limit requires.
      /** Chain ids Safe's Transaction Service supports. */
      safeChains: { params: void; response: number[] }
      /** Safes on this chain where this KeepKey's EVM address is an on-chain owner. */
      safeMine: { params: { chainId: number }; response: { owner: string; safes: SafeInfo[]; errors: { address: string; error: string }[] } }
      /** A Safe's on-chain configuration and its pending, locally re-derived proposals. */
      safePending: { params: { chainId: number; address: string }; response: { info: SafeInfo; pending: PendingSafeTx[] } }
      /** Plans a new Safe (owners, threshold) and checks the factory on chain; nothing is signed. */
      safeCreatePlan: { params: { chainId: number; owners: string[]; threshold: number }; response: { plan: { chainId: number; owners: string[]; threshold: number; saltNonce: string; factory: string; singleton: string; fallbackHandler: string; data: string; predicted: string }; ownerCode: Record<string, 'none' | 'contract'>; payer: string; fee: string; balance: string; payerOwnsSafe: boolean; advancedMode: boolean | null; calldataHash: string } }
      /** Deploys the planned Safe from the selected account (AdvancedMode for that one signature) and reads it back. */
      safeCreate: { params: { chainId: number; owners: string[]; threshold: number; saltNonce: string; predicted: string }; response: { address: string; txHash: string } }
      /** Signs a pending proposal on the KeepKey (firmware 7.16+) and posts the signature to Safe's service. */
      safeConfirm: { params: { chainId: number; address: string; safeTxHash: string }; response: { signature: string } }
      zcashShieldedBalance: { params: void; response: ZcashShieldedBalance & { notes_total?: number; keepkey_release_block?: number } }
      // A payment that needs more notes than one transaction can spend is sent
      // as several; `txids` lists them all, `txid` is the last. A tex1
      // recipient (ZIP-320) is paid via a one-time transparent address.
      zcashShieldedSend: { params: { recipient: string; amount: number; memo?: string }; response: { txid: string; txids?: string[]; unsentZat?: number; unsentReason?: string } }
      zcashShieldZec: { params: { amount: number; account?: number }; response: { txid: string; txids: string[] } }
      // Confirmed UTXO total at the user's first-receive t-addr — the only address
      // shieldZec sweeps. Use this (not chain-level getBalance, which sums the
      // whole xpub) to power the Shield page's Available / Max button.
      // - balanceZat = mature only (≥10 conf, what shieldZec can actually spend)
      // - pendingZat = under 10 conf, surfaced so the UI can explain a
      //   discrepancy between the chain-level balance and what's shieldable
      zcashTransparentBalance: {
        params: { account?: number } | void
        response: { address: string; balanceZat: number; pendingZat: number; matureCount: number; pendingCount: number; maxShieldZat: number }
      }
      zcashDeshieldZec: { params: { recipient: string; amount: number; account?: number }; response: { txid: string; txids: string[]; unsentZat?: number; unsentReason?: string } }
      // ZIP-320 TEX payments. `funded` ones hold funds at a one-time address
      // after a failed step 2: complete them or shield the funds back.
      zcashTexPayments: { params: void; response: { payments: ZcashTexPayment[] } }
      zcashTexComplete: { params: { index: number }; response: { txid: string } }
      zcashTexShieldBack: { params: { index: number }; response: { txid: string } }
      // Read-only diagnostic: does the cached shielded balance belong to the
      // connected device? `match: false` ⇒ stale/other-wallet, not spendable here.
      zcashVerifyDevice: { params: { account?: number } | void; response: { match: boolean; deviceAk: string; cachedAk: string | null; cachedAddress: string | null; message: string } }
      zcashGetTransactions: { params: void; response: { transactions: ZcashTransaction[] } }
      zcashBackfillMemos: { params: void; response: { backfilled: number } }
      // Ask the device to derive and display its Orchard UA for this account.
      // No host-cached UA or FVK material is sent for this display flow.
      zcashDisplayAddress: { params: { account?: number }; response: { address: string } }

      // ── Pairing & Signing approval ───────────────────────────────────
      approvePairing: { params: { requestId: string }; response: { apiKey: string } }
      rejectPairing: { params: { requestId: string }; response: void }
      approveSigningRequest: { params: { id: string; allowBlindSigning?: boolean }; response: void }
      rejectSigningRequest: { params: { id: string }; response: void }
      /** Emulator test tape only: the text the approval card rendered. */
      reportSigningCard: { params: { id: string; text: string }; response: void }
      listPairedApps: { params: void; response: PairedAppInfo[] }
      revokePairing: { params: { apiKey: string }; response: void }

      // ── Mobile pairing (via vault.keepkey.com relay) ─────────────────
      generateMobilePairing: { params: void; response: { code: string; expiresAt: number; expiresIn: number; qrPayload: string } }

      // ── API Audit Log ──────────────────────────────────────────────────
      getApiLogs: { params: { limit?: number; offset?: number } | void; response: ApiLogEntry[] }
      clearApiLogs: { params: void; response: void }

      // ── Window Focus ──────────────────────────────────────────────────
      getWindowFocusState: { params: void; response: { refs: number; alwaysOnTop: boolean } }
      forceReleaseWindowFocus: { params: void; response: void }

      // ── App Settings ──────────────────────────────────────────────────
      getAppSettings: { params: void; response: AppSettings }
      setPasswordManagerEnabled: { params: { enabled: boolean }; response: AppSettings }
      setPasskeysEnabled: { params: { enabled: boolean }; response: AppSettings }
      passkeysStatus: { params: void; response: PasskeyStatus }
      passkeysReset: { params: { waitForReplug?: boolean } | void; response: PasskeyResetResult }
      passkeysSetPin: { params: { pin: string }; response: { ok: true } }
      passkeysList: { params: { pin: string }; response: PasskeyInventoryView }
      passkeysDelete: { params: { pin: string; credentialId: string }; response: { ok: true } }
      passkeysSetLabel: { params: { rpHash: string; label: string }; response: { ok: true } }
      passwordBankStatus: { params: void; response: PasswordBankView }
      fileVault: { params: { action: FileVaultAction }; response: FileVaultResult }
      passwordBankUnlock: { params: { create?: boolean; recoverLegacy?: boolean }; response: PasswordBankView }
      passwordBankLock: { params: void; response: PasswordBankView }
      passwordBankGenerate: { params: { count: number; ttlMinutes: number }; response: PasswordBankView }
      passwordBankAssign: { params: { origin: string; account: string; reviewDays: number }; response: PasswordBankView }
      passwordBankRehydrate: { params: { id: string; pending?: boolean; ttlMinutes: number }; response: PasswordBankView }
      passwordBankReveal: { params: { id: string; pending?: boolean }; response: { password: string; expiresAt: number } }
      passwordBankCopy: { params: { id: string; pending?: boolean }; response: void }
      passwordBankRotate: { params: { id: string; action: 'prepare' | 'submitted' | 'verify' | 'cancel'; confirmed?: boolean }; response: PasswordBankView }
      passwordBankReportRisk: { params: { id: string; kind: PasswordRiskKind; source: PasswordRiskFinding['source'] }; response: PasswordBankView }
      passwordBankChange: { params: { id: string }; response: PasswordBankView }
      passwordBankImport: { params: { json: string }; response: PasswordBankView }
      passwordBankSaveBackup: { params: void; response: { filePath: string } }
      markPassphraseIntroShown: { params: void; response: AppSettings }
      markBtcOnboardingShown: { params: void; response: AppSettings }
      setDisabledNetworks: { params: { chainIds: string[] }; response: AppSettings }
      setRestApiEnabled: { params: { enabled: boolean }; response: AppSettings }
      setPioneerApiBase: { params: { url: string }; response: AppSettings }
      setFiatCurrency: { params: { currency: string }; response: AppSettings }
      setNumberLocale: { params: { locale: string }; response: AppSettings }
      setAppLanguage: { params: { language: string }; response: AppSettings }
      setBtcMultisigEnabled: { params: { enabled: boolean }; response: AppSettings }
      setOfflineMode: { params: { enabled: boolean }; response: AppSettings }
      setBtcNode: { params: { enabled: boolean; type: 'blockbook' | 'core'; url: string; rpcUser?: string; rpcPass?: string }; response: AppSettings }
      testBtcNode: { params: { type: 'blockbook' | 'core'; url: string; rpcUser?: string; rpcPass?: string }; response: { ok: boolean; error?: string; chain?: string; blocks?: number; pruned?: boolean; txindex?: boolean; inSync?: boolean; detectedType?: 'blockbook' | 'core' } }
      getBtcNodeStatus: { params: void; response: { active: boolean; kind?: 'blockbook' | 'core'; ok?: boolean; error?: string; height?: number; headers?: number; syncing?: boolean; progress?: number } }
      // Zcash + Hive have no setters — derived on device ready in bun/index.ts.
      // Zcash requires firmware >= 7.17.0 and its sidecar; Hive requires >= 7.15.0.
      setEmulatorEnabled: { params: { enabled: boolean }; response: AppSettings }
      setPreReleaseUpdates: { params: { enabled: boolean }; response: AppSettings }
      setAlphaFirmware: { params: { enabled: boolean }; response: AppSettings }
      setAddressBookClearsignEnabled: { params: { enabled: boolean }; response: AppSettings }
      setPrivateModeEnabled: { params: { enabled: boolean }; response: AppSettings }
      setEvmSimulationRpc: { params: { chainId: number; url: string }; response: AppSettings }
      addPioneerServer: { params: { url: string; label: string }; response: AppSettings }
      removePioneerServer: { params: { url: string }; response: AppSettings }
      setActivePioneerServer: { params: { url: string }; response: AppSettings }

      // ── Accounting ledger ─────────────────────────────────────────────
      /** Current balances per ledger account (asset wallet accounts, equity, income, expenses). */
      getLedgerSummary: { params: void; response: Array<{ accountId: string; accountType: string; asset: string; chainId: string; balance: number }> }
      /** Recent journal entries with their postings. */
      getLedgerJournals: { params: { limit?: number }; response: Array<{ id: string; deviceId: string; description: string; entryType: string; createdAt: number; postings: Array<{ accountId: string; amount: number; asset: string }> }> }

      // ── Reports ──────────────────────────────────────────────────────
      generateReport: { params: void; response: ReportMeta }
      listReports: { params: void; response: ReportMeta[] }
      getReport: { params: { id: string }; response: { meta: ReportMeta; data: ReportData } | null }
      deleteReport: { params: { id: string }; response: void }
      saveReportFile: { params: { id: string; format: 'pdf' | 'csv' | 'cointracker' | 'zenledger' }; response: { filePath: string } }

      // ── Swap ──────────────────────────────────────────────────────────
      getSwappableChainIds: { params: void; response: string[] }
      getSwapAssets: { params: { retry?: boolean } | void; response: SwapAsset[] }
      /** Search Pioneer's full asset discovery DB — includes tokens not in swap pools.
       *  Frontend uses this as a fallback when the in-chain list returns no results. */
      searchSwapAssets: { params: { query: string }; response: SwapAsset[] }
      /** Look up an unknown token by contract address across common chains.
       *  When no chainId is provided, candidate EVM chains are queried in
       *  parallel and any with metadata are returned. The frontend uses this
       *  to auto-add a token when the user pastes a contract into the asset
       *  picker search box. */
      lookupTokenContract: {
        params: { contractAddress: string; chainId?: string }
        response: { hits: SwapAsset[]; reason?: string }
      }
      getSwapHealth: { params: void; response: SwapHealth }
      getSwapQuote: { params: SwapQuoteParams; response: SwapQuote }
      executeSwap: { params: ExecuteSwapParams; response: SwapResult }
      /** One-time Solana durable-nonce account setup. One blind-signed device
       *  signature; the UI must have shown the rent and got consent first. */
      setupSolanaNonce: { params: { rentLamports: string; fromPath?: number[] }; response: SolanaNonceSetupResult }
      /** Build the unsigned swap tx(s) without signing — used to surface the
       *  hdwallet payload on the Confirm Quote screen for auditing. Returns
       *  `approveTx` only when an ERC-20 allowance bump is required, and
       *  `resetApproveTx` (approve 0, signed first) when a smaller allowance is left over. */
      previewSwapBuild: { params: ExecuteSwapParams; response: {
        nearDepositIdentity?: NearDepositIdentity
        resetApproveTx?: any
        approveTx?: any
        unsignedTx: any
        allowance?: { current: string; required: string; sufficient: boolean; spender: string; tokenContract: string }
        balance?: { current: string; required: string; sufficient: boolean; tokenContract?: string }
        clearSignReports?: { approval?: ClearSignReport; transaction?: ClearSignReport }
        runtimeProvider?: RuntimeProviderNamed
        solanaNonce?: SolanaNonceInfo
      } }
      getPendingSwaps: { params: void; response: PendingSwap[] }
      dismissSwap: { params: { txid: string }; response: void }

      // ── Swap History (SQLite-persisted) ─────────────────────────────
      getSwapByTxid: { params: { txid: string; watchOnly?: boolean; deviceId?: string }; response: PendingSwap | null }
      /** Single on-demand Pioneer poll for one swap. Used by SwapDialog while
       *  open — there is no background polling timer (by design). */
      refreshSwap: { params: { txid: string; rescan?: boolean; watchOnly?: boolean; deviceId?: string }; response: PendingSwap | null }
      /** Read-only diagnostic for a single swap: local state + raw Pioneer
       *  response + rescan response, with protocol divergence flagged. Used
       *  by the SwapDialog "Debug" affordance and dev-tools introspection.
       *  Returns null when called from a passphrase-wallet session, or for
       *  any txid tagged as a passphrase swap. */
      debugSwapLookup: { params: { txid: string }; response: {
        txid: string
        pioneerBaseUrl: string | undefined
        local: PendingSwap | null
        pioneer: { ok: boolean; status: number | null; raw: any; error?: string }
        pioneerRescan: { ok: boolean; status: number | null; raw: any; error?: string }
        divergence?: { vaultProtocol: string; pioneerProtocol: string }
      } | null }
      getSwapHistory: { params: SwapHistoryFilter | void; response: SwapHistoryRecord[] }
      getSwapHistoryStats: { params: void; response: SwapHistoryStats }
      exportSwapReport: { params: { fromDate?: number; toDate?: number; format: 'pdf' | 'csv' }; response: { filePath: string } }

      // ── Swap UI mirror (WebView publishes its visible state to Bun) ──
      // Fire-and-forget from the SwapDialog; Bun caches the latest snapshot
      // so REST /api/v2/swap/state can read what the user sees.
      publishSwapUiState: { params: SwapUiState; response: void }

      // ── Address Book (SQLite-persisted, unified across all wallets) ──────
      // own entries are auto-seeded from connected wallets (R2); external entries
      // are auto-created on manual sends (R4). Identity = (walletId, networkId, address).
      listAddressBook: { params: AddressBookFilter | void; response: AddressBookEntry[] }
      // Instant form-fill detection (R5): is this recipient a known own wallet or
      // saved contact? Returns the matching entry (logo/label) or null (new address).
      matchAddress: { params: { networkId: string; address: string }; response: AddressBookEntry | null }
      // Manually add (or relabel) an external contact. networkId picks the chain;
      // the address is normalized + the row scoped to the current wallet.
      resolveAddressBookEns: { params: { networkId: string; name: string }; response: import('./ens').ResolvedEnsContact }
      addAddressBook: { params: { networkId: string; address: string; label?: string; cosigner?: boolean; expectedAddress?: string }; response: AddressBookEntry | null }
      updateAddressBook: { params: { id: string; label?: string; note?: string; cosigner?: boolean }; response: boolean }
      deleteAddressBook: { params: { id: string }; response: void }
      getAddressBookHistory: { params: { entryId: string }; response: AddressBookTx[] }
      certifyAddressBook: { params: { only?: { network: string; address: string }[] } | void; response: { revision: number; count: number; root: string; fingerprint: string } }
      previewAddressBookCertification: { params: void; response: import('./types').AddressBookCertificationPreview }

      // ── Recent Activity ──────────────────────────────────────────────────
      // limit omitted = every row for the wallet (the activity list shows full history)
      getRecentActivity: { params: { limit?: number; chainId?: string; watchOnly?: boolean; deviceId?: string } | void; response: RecentActivity[] }
      getWatchOnlyHistoryChains: { params: { deviceId?: string }; response: string[] }
      scanChainHistory: { params: { chainId: string; watchOnly?: boolean; deviceId?: string }; response: { count: number; /** Not scanned by design: no history for this chain here. */ skipped?: boolean } }
      // True while the engine's startup/background bulk history scan is in flight,
      // so the activity UI can show "Syncing…" instead of a false "no activity".
      getActivityScanState: { params: void; response: { running: boolean } }
      getTxDetails: { params: { networkId: string; txid: string; walletId?: string }; response: TxDetailLine[] | null }
      dismissActivity: { params: { id: string }; response: void }
      clearRecentActivity: { params: void; response: void }

      // ── Balance cache (instant portfolio) ─────────────────────────────
      // NFTs (KEEPKEY-215): getNfts reads the DB only; scanNfts is the user's "Scan for NFTs".
      getNfts: { params: { chainId: string }; response: NftView }
      scanNfts: { params: { chainId: string; force?: boolean }; response: NftView }
      getNftImage: { params: { imageId: string }; response: { dataUrl: string } }
      addNft: { params: { chainId: string; id: string; name?: string; imageUrl?: string }; response: NftView }
      removeNft: { params: { chainId: string; id: string }; response: NftView }
      getCachedBalances: { params: void; response: { balances: ChainBalance[]; updatedAt: number; staleReasons?: string[] } | null }

      // ── Watch-only mode ──────────────────────────────────────────────
      checkWatchOnlyCache: { params: void; response: { available: boolean; deviceLabel?: string; lastSynced?: number } }
      watchOnlySetView: { params: { active: boolean; deviceId?: string }; response: { bitcoinOnly: boolean } }
      getWatchOnlyBalances: { params: { deviceId?: string } | void; response: ChainBalance[] | null }
      refreshWatchOnlyBalances: { params: { deviceId?: string; refreshReason?: ProviderRefreshReason } | void; response: ChainBalance[] | null }
      getWatchOnlyPubkeys: { params: { deviceId?: string } | void; response: Array<{ chainId: string; path: string; xpub: string; address: string }> }

      // ── Registered devices (device history) ──────────────────────────
      getRegisteredDevices: { params: void; response: RegisteredDevice[] }
      forgetDevice: { params: { deviceId: string }; response: void }

      // ── Factory Reset ──────────────────────────────────────────────────
      factoryReset: { params: void; response: void }

      // ── Sweep (non-standard BTC path recovery) ──────────────────────
      sweepScan: { params: { accountRange?: [number, number]; mismatchAccounts?: number; currentMaxAccount?: number; higherAccountScanLimit?: number; gapLimitReceive?: number; gapLimitChange?: number; higherReceiveLimit?: number; streamProgress?: boolean }; response: { scanId: string } }
      sweepGetStatus: { params: { scanId: string }; response: any }
      sweepExecute: { params: { scanId: string; destinationAddress?: string; dryRun?: boolean }; response: any }

      // ── Balance Audit (multi-chain "where's my money" wizard) ───────
      auditStart: { params: { mode?: AuditMode; snapshot?: AuditPortfolioSnapshot }; response: { auditId: string } }
      auditGetStatus: { params: { auditId: string }; response: AuditReport }
      auditScanBtc: { params: { auditId: string }; response: { started: boolean } }
      auditSweep: { params: { auditId: string; destinationAddress?: string; dryRun?: boolean }; response: any }
      auditDismiss: { params: { auditId: string }; response: void }
      // Per-chain walkthrough: derive + balance-check account/index levels, and custom paths.
      auditScanLevels: { params: { chainId: string; fromLevel?: number; count?: number }; response: { results: AuditDerivedAddress[] } }
      // UTXO altcoins (DOGE/LTC/BCH/…): xpub-based per-account scan (Pioneer gap scan).
      auditScanUtxoAccounts: { params: { chainId: string; fromLevel?: number; count?: number }; response: { results: AuditDerivedAddress[] } }
      auditDeriveCustom: { params: { chainId: string; addressNList: number[]; scriptType?: string }; response: AuditDerivedAddress }
      auditScanPaths: { params: { chainId: string; paths: number[][]; scriptType?: string }; response: { results: AuditDerivedAddress[] } }
      // Sweep one funded address-level find to the chain's standard receive address (dryRun quotes first).
      auditSweepPath: { params: { chainId: string; addressNList: number[]; scriptType?: string; expectedAddress: string; destinationAddress?: string; dryRun?: boolean }; response: any }
      auditInspectPath: { params: { chainId: string; addressNList: number[]; scriptType?: string }; response: AuditInspectResult }

      // ── Emulator (macOS only — Keychain-encrypted flash) ────────────
      moneroGetStatus: { params: Record<string, never>; response: MoneroStatus }
      moneroConnect: { params: { restoreHeight?: number }; response: MoneroStatus }
      moneroSuggestRestoreHeight: { params: { daemonUrl?: string }; response: { tipHeight: number; restoreHeight: number; marginBlocks: number } }
      moneroGetAddress: { params: { showDisplay: boolean; minor?: number }; response: { address: string; network: 'mainnet'; displayed: boolean; minor: number } }
      moneroSyncKeyImages: { params: Record<string, never>; response: MoneroStatus }
      moneroPrepareSend: { params: { address: string; amountAtomic?: string; max?: boolean }; response: MoneroSendReview }
      moneroSend: { params: { prepareId: string }; response: { txid: string } }
      moneroRetryRelay: { params: undefined; response: { txid: string } }
      moneroDiscardPending: { params: { confirm: boolean }; response: { outcome: 'discarded' | 'sent' | 'superseded'; txid: string } }
      setMoneroEnabled: { params: { enabled: boolean }; response: AppSettings }
      setMoneroNode: { params: { daemonUrl: string; restoreHeight: number; mode?: 'local' | 'remote' }; response: AppSettings }
      moneroNodeStatus: { params: void; response: MoneroNodeStatus }
      moneroNodeConfigure: { params: { dataDir: string }; response: MoneroNodeStatus }
      moneroNodeStart: { params: void; response: MoneroNodeStatus }
      moneroNodeStop: { params: void; response: MoneroNodeStatus }
      emulatorPair: { params: void; response: EmulatorStatus }
      emulatorInit: { params: { flashName?: string } | void; response: EmulatorStatus }
      emulatorStop: { params: void; response: EmulatorStatus }
      emulatorSave: { params: void; response: void }
      emulatorStatus: { params: void; response: EmulatorStatus }
      /** Read-only current frame, only for this sole active emulator signing session. */
      signingReviewFrame: { params: { signingId: string; deviceId: string }; response: { frame: string; deviceId: string } | null }
      emulatorListBuilds: { params: void; response: { builds: EmulatorBuildInfo[]; selected: string | null; next: EmulatorNextBuild } }
      emulatorSelectBuild: { params: { id: string }; response: { builds: EmulatorBuildInfo[]; selected: string } }
      /** id null: the bundled (or user-installed) library. */
      emulatorActivateBuild: { params: { id: string | null }; response: { status: EmulatorStatus; flashName: string } }
      /** Refuses the running wallet unless stopIfRunning (Settings' "Delete Flash", which says so). */
      emulatorDeleteFlash: { params: { name: string; stopIfRunning?: boolean }; response: EmulatorStatus }
      /** Bring the running emulator's window to the front, or reopen it if it was closed. */
      emulatorShowWindow: { params: void; response: { window: 'focused' | 'reopened' } }
      emulatorListWallets: { params: void; response: EmulatorWalletInfo[] }
      emulatorImportWallet: { params: { name: string; mnemonic: string; label?: string }; response: EmulatorStatus }
      /** buildId: omitted keeps the selected build; null is the bundled library. */
      emulatorSwitchWallet: { params: { name: string; buildId?: string | null }; response: EmulatorStatus }
      /** Store a content-addressed emulator build, then select it for the next start. */
      emulatorInstallDylib: { params: { data: string }; response: { path: string; size: number; buildId: string; emulatorEnabled: boolean } }
      /** Wipes the active flash and loads a freshly generated mnemonic. */
      emulatorCreateWallet: { params: { wordCount?: 12 | 18 | 24 }; response: { seedDisplayed: true } }
      emulatorGetMnemonic: { params: void; response: string | null }
      /** Emulator-only: display live recovery words in its window; no words in the RPC reply. */
      emulatorRevealSeed: { params: void; response: { seedDisplayed: true; flashName: string } }
      /** Emulator-only: capture the current OLED frame as a PNG on disk (visual proof for automated test drivers). */
      emulatorCaptureFrame: { params: { label?: string; dir?: string } | void; response: { path: string } }

      // ── WalletConnect (native v2) ────────────────────────────────────
      wcPair: { params: { uri: string }; response: void }
      wcGetSessions: { params: void; response: WcSessionInfo[] }
      wcDisconnectSession: { params: { topic: string }; response: void }
      // User responses to a pending pair-approval prompt. id is the proposal id.
      wcApprovePair: { params: { id: string }; response: void }
      wcRejectPair: { params: { id: string }; response: void }

      // ── Utility ───────────────────────────────────────────────────────
      getSupportReport: { params: import('./support-report-schema').SupportOptions & {deviceView?: string; appPhase?: string}; response: import('./support-report-schema').SupportPreview }
      saveSupportReport: { params: {json: import('./support-report-schema').SupportReport}; response: void }
      openUrl: { params: { url: string }; response: void }
      getPendingDeepLink: { params: void; response: string | null }
      consumePendingDeepLink: { params: void; response: void }

      // ── Linux: udev rules auto-fix ───────────────────────────────
      // Writes /etc/udev/rules.d/51-keepkey.rules via pkexec so the user
      // can talk to the device without re-running the app as root.
      installLinuxUdevRules: { params: void; response: { success: boolean; error?: string } }

      // ── Windows USB troubleshooter (read-only diagnostic) ────────────
      // Runs read-only PowerShell + libusb checks to explain why a connected
      // KeepKey isn't detected on Windows. Collects no wallet data. See
      // src/bun/windows-usb-probe.ts.
      runUsbDiagnostic: { params: void; response: UsbDiagnosticReport }

      // ── App Updates ────────────────────────────────────────────────────
      checkForUpdate: { params: void; response: UpdateInfo }
      downloadUpdate: { params: void; response: void }
      applyUpdate: { params: void; response: void }
      getUpdateInfo: { params: void; response: UpdateInfo | null }
      getAppVersion: { params: void; response: { version: string; channel: string } }
      pingPioneer: { params: void; response: { online: boolean; host?: string; networkUp?: boolean } }
      // ── REST API UI-active gate ────────────────────────────────
      // Frontend signals whether the Vault UI window is open so the REST API
      // (port 1646) won't serve pubkeys/addresses to 3rd-party apps unless
      // the user's UI is present. `viewDeviceId` scopes serving to the device
      // the user currently has open (incl. watch-only views).
      uiSetActive: { params: { active: boolean; viewDeviceId?: string | null }; response: void }
      uiHeartbeat: { params: { viewDeviceId?: string | null } | void; response: void }

      // ── Window controls (custom titlebar) ──────────────────────
      windowClose: { params: void; response: void }
      windowMinimize: { params: void; response: void }
      windowMaximize: { params: void; response: void }
      windowGetFrame: { params: void; response: { x: number; y: number; width: number; height: number } }
      windowSetPosition: { params: { x: number; y: number }; response: void }
      windowSetFrame: { params: { x: number; y: number; width: number; height: number }; response: void }
    }
    messages: Record<string, never>
  }
  webview: {
    requests: Record<string, never>
    messages: {
      'balance-sync-progress': SyncProgress
      'device-state': DeviceStateInfo
      'firmware-progress': FirmwareProgress
      'rng-audit-progress': { collected: number; total: number }
      'pin-request': PinRequest
      'character-request': CharacterRequest
      'passphrase-request': Record<string, never>
      'pin-error': { code?: number; message?: string }
      'recovery-error': { message: string; errorType: 'pin-mismatch' | 'invalid-mnemonic' | 'bad-words' | 'word-not-found' | 'cancelled' | 'unknown'; autoRetrying?: boolean }
      'reset-error': { message: string; errorType: 'pin-mismatch' | 'cancelled' | 'unknown' }
      'btc-accounts-update': BtcAccountSet
      'evm-addresses-update': EvmAddressSet
'update-status': UpdateStatus
      // severity defaults to 'error' (hard failure — server unreachable). 'warning'
      // carries soft fault info (some chains degraded/stale, data still shown);
      // 'none' clears faults only for checkedChainIds after a clean fetch.
      'pioneer-error': {
        message: string
        url: string
        severity?: 'error' | 'warning' | 'none'
        degradedChains?: string[]
        staleChains?: string[]
        staleMinutes?: number
        // chainId-granular fault info for the Audit wizard (symbols above are for
        // the banner). Symbols collide across chains, so the audit matches by id.
        degradedChainIds?: string[]
        staleChainIds?: string[]
        unresolvedFaultCount?: number
        /** Chains covered by this response, so a single-chain recovery cannot clear unrelated errors. */
        checkedChainIds?: string[]
        /** A complete report for the current portfolio, including unmapped errors. */
        fullSnapshot?: boolean
        /** Unmapped actual errors; unresolvedFaultCount also includes ordinary stale metadata. */
        unresolvedErrorCount?: number
      }
      'pair-request': PairingRequestInfo
      'pair-dismissed': Record<string, never>
      'signing-request': SigningRequestInfo
      'signing-dismissed': { id: string }
      /** The approved card (same id), redescribed while the device signs: phase unchanged. */
      'signing-updated': SigningRequestInfo
      'api-log': ApiLogEntry
      'report-progress': { id: string; message: string; percent: number }
      // Live per-path progress for the audit "unusual paths" (sweep) scan, so the
      // panel can stream what it's checking. scanId scopes it to one scan.
      'audit-sweep-progress': {
        scanId: string
        phase: 'deriving' | 'found'
        current?: number
        total?: number
        pathStr: string
        scriptType: string
        category?: string
        address?: string
        balanceSats?: number
      }
      'walletconnect-uri': string
      'wc-sessions': WcSessionInfo[]
      'wc-pair-request': { id: string; peerName: string; peerUrl: string; peerIcon: string; chains: string[]; methods: string[] }
      'wc-pair-dismiss': { id: string }
      // Warm-path deep link: backend hands the URI to the frontend so the panel
      // can mount *before* the WC session_proposal arrives. The pair-approval
      // modal lives inside WalletConnectPanel.
      'wc-deep-link-pair': { uri: string }
      'swap-update': SwapStatusUpdate
      'swap-complete': PendingSwap
      /** Finer-grained substage during executeSwap. The coarse `phase` enum
       *  (approving/signing/broadcasting) is too narrow for ERC-20 flows that
       *  go approve-sign → approve-broadcast → wait-receipt → swap-sign →
       *  swap-broadcast. Without this signal the UI shows "Approving token…
       *  1/2 Waiting on KeepKey" for the entire flow including the swap step.
       *  Stages match the SwapSubStage type in src/bun/swap.ts. */
      'swap-substage': { stage: 'approve-signing' | 'approve-broadcasting' | 'approve-waiting-receipt' | 'swap-signing' | 'swap-signing-nonce' | 'swap-broadcasting'
        quoteId?: string
        /** At approve-signing / swap-signing: the EVM transaction the device signs now. */
        tx?: { chainId: number; to?: string; value?: string; data?: string; gasLimit?: string; gasPrice?: string; maxFeePerGas?: string; clearSign: boolean } }
      /** REST → SwapDialog command. Lets external clients drive the dialog
       *  the same way a user click would: open it, set a field, request a
       *  re-quote, or close it. Signing/broadcast are NEVER triggered this
       *  way — the user must press Sign in the dialog. */
      'swap-cmd': SwapUiCommand
      'scan-progress': ZcashScanProgress
      'balance-updated': ChainBalance
      /** A broadcast or swap settlement made this chain's shown balance out of date. */
      'balance-stale': { chainId: string }
      /** Terminal scan results also reach tabs opened while a scan was running. */
      'zcash-rescan-complete': { syncedTo: number | null; notesFound: number }
      'zcash-scan-failed': { error: string }
      'zcash-wallet-verified': { address: string }
      /** The engine's background history scan (fired on every device-ready)
       *  finished. The activity UI refetches on this so freshly-indexed txs
       *  replace the "No indexed activity yet" placeholder without a manual
       *  navigate-away. inserted/chains are for logging/telemetry only. */
      'activity-scan-complete': { inserted: number; chains: number }
      /** Activity rows changed: a send/broadcast (in-app or REST), swap status,
      *  a scan, or a watched tx's confirmations. Activity views refetch
      *  getRecentActivity. Coalesced backend-side (one push per burst). */
      'activity-changed': {}
      /** Seed-staleness purge: the backend detected the in-memory wallet data
       *  belonged to a DIFFERENT seed than the device (passphrase toggle,
       *  hidden↔standard transition, cached-passphrase reconnect) and dropped
       *  it. Frontend must clear displayed balances immediately (showing the
       *  wrong wallet's funds is the bug) and force-refresh from the device. */
      'wallet-data-purged': { reason: string }
      /** Audit-specific staleness push (only AuditDialog consumes it) for events
       *  that must invalidate an open wizard WITHOUT the dashboard-wide
       *  wallet-data-purged churn — e.g. needs_passphrase, which fires on every
       *  passphrase-protected unlock incl. the standard empty-passphrase wallet.
       *  markAuditsStale alone is invisible to a COMPLETED audit (status stays
       *  'complete' and the dialog has stopped polling), so the UI needs this. */
      'audit-stale': { reason: string }
      /** Pioneer push notification: a transaction arrived on a watched address.
       *  Frontend resyncs the affected chain (matched by networkId) regardless of
       *  direction, and shows a toast only for inbound payments (type === 'incoming').
       *  `chain` is CAIP-19, `networkId` is CAIP-2 — networkId is the reliable key. */
      /** KEEPKEY-233: a watched tx the chain rejected after broadcast (Cosmos code != 0,
       *  XRP tec*, Tron revert, Solana err, EVM receipt status 0). Sent once per tx. */
      'tx-failed': { chainId: string; txid: string }
      'tx-push-received': { chain?: string; networkId?: string; address?: string; txid?: string; type?: 'incoming' | 'outgoing' | 'confirmed' | 'activity'; balanceRefreshHandled?: boolean }
      'pioneer-server-changed': AppSettings
      /** The backend changed a setting on its own (Zcash/Hive follow the connected firmware). The UI re-reads its settings. */
      'settings-changed': AppSettings
      /** SSE event-stream connection status. 'connected' = watching addresses; 'disconnected' = no stream. */
      'stream-status': { connected: boolean; watching: number; sessionId?: string }
      'token-visibility-changed': { caip: string; status: 'visible' | 'hidden' | null }
      // Address Book mutated (own-sync inserted rows, or a send created/updated a
      // recipient) — frontend re-fetches the list.
      'addressbook-changed': Record<string, never>
      'vaults-changed': Record<string, never>
      'sweep-progress': { scanId: string; current: number; total: number; phase: string; foundCount: number; foundSats: number }
      'shield-progress': { step: string; detail?: string; batch?: ZcashTxBatch }
      'deshield-progress': { step: string; detail?: string; batch?: ZcashTxBatch }
      'send-progress': { step: string; detail?: string; batch?: ZcashTxBatch }
      // Fires whenever the device emits a ButtonRequest (any flow). UI flows
      // that are mid-signing use this to switch from "device computing" to
      // "press the button on your KeepKey".
      'device-button-request': {}
      /** Zcash signing: messages streamed to the device so far, of `total`. */
      'zcash-device-progress': { done: number; total: number; phase: 'confirm' | 'output' | 'input' | 'action' }
      'emulator-status': EmulatorStatus
      /** Bun hit an uncaught error. App process stays alive (handlers are non-exit);
       *  UI should surface a recovery prompt and let the user reload / reconnect. */
      'fatal': FatalEvent
      'window-focus-changed': { refs: number; alwaysOnTop: boolean }
    }
  }
}
