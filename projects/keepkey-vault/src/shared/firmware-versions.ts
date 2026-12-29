import { MONERO_FEATURE } from './flags'

/**
 * Firmware Version Map — tracks features introduced in each firmware release.
 *
 * Used by the upgrade preview UI to show users what they gain from a firmware update.
 * Only versions that introduce notable user-facing features need entries.
 */

export interface FirmwareFeature {
  /** Short title: "Solana Support" */
  title: string
  /** One-line description */
  description: string
  /** Chain IDs from chains.ts that this feature enables (for logo display) */
  chains?: string[]
  /** Brand color override for the feature highlight */
  color?: string
  /** Icon key: 'chain' shows chain logos, 'security' shows a shield, 'performance' shows a bolt */
  icon?: 'chain' | 'security' | 'performance' | 'feature'
  /** Feature is announced but not yet available */
  comingSoon?: boolean
  /** One plain line for compact release timelines (flash dialog). The long
   *  title/description stay for the full notes. */
  short?: { title: string; description: string }
}

export interface FirmwareVersionInfo {
  /** Release version, or `null` for a feature that's been announced but
   *  postponed (no scheduled release). Null entries are documentation only —
   *  the upgrade-preview helpers skip them, so they never surface as features
   *  "gained" by any real upgrade. */
  version: string | null
  /** Release date (display only) */
  date?: string
  /** Headline shown at top of upgrade preview */
  headline: string
  /** Features introduced in this version */
  features: FirmwareFeature[]
}

/**
 * Map of firmware versions to their notable features.
 * Ordered newest-first. Only versions with user-visible features are listed.
 */
export const FIRMWARE_VERSION_MAP: FirmwareVersionInfo[] = [
  {
    version: '7.17.0',
    headline: MONERO_FEATURE ? 'Monero, Zcash Nu7 and DigiByte Taproot' : 'Zcash Nu7 and DigiByte Taproot',
    features: [
      ...(MONERO_FEATURE ? [{
        title: 'Monero Support',
        short: { title: 'Monero', description: 'XMR addresses and a view-only balance. Turn it on in Settings.' },
        description: 'Adds Monero (XMR) address generation and wallet monitoring with device-approved view-key access. Enable Monero in Settings to get started.',
        chains: ['monero'],
        color: '#FF6600',
        icon: 'chain' as const,
      }] : []),
      {
        title: 'Zcash Support',
        short: { title: 'Zcash NU7', description: 'Send and receive transparent ZEC. Shielded sends come later.' },
        description: 'Zcash Nu7 transparent signing on the reviewed 7.17 alpha emulator and supported physical alpha firmware. Private-pool sends remain unqualified in KeepKey Desktop.',
        chains: ['zcash'],
        color: '#ECB244',
        icon: 'chain',
      },
      {
        title: 'DigiDollar Support',
        short: { title: 'DigiDollar', description: 'DigiByte Taproot signing, the base for DigiDollar.' },
        description: 'Adds the DigiByte Taproot signing foundation required for DigiDollar. DigiDollar accounts remain gated until transaction construction, indexing, and script-path redemption pass release acceptance.',
        chains: ['digibyte'],
        color: '#315BCA',
        icon: 'chain',
        comingSoon: true,
      },
    ],
  },
  {
    version: '7.15.0',
    headline: 'EVM transaction insight and Hive support',
    features: [
      {
        // Not cosmetic and not optional: on 7.14.1 and earlier, EIP-1559
        // transactions on any chain with chainId >= 256 hash only the low byte
        // of the chain id, so the signature recovers to a stranger's address
        // and the transaction is rejected. Base/Arbitrum/Avalanche are all
        // affected. This is the concrete answer to "why should I update?".
        title: 'EVM signing fix (Base, Arbitrum, Avalanche)',
        short: { title: 'EVM on large chain IDs', description: 'Base, Arbitrum and Avalanche sign correctly.' },
        description: 'Fixes transaction signing on networks with large chain IDs. On earlier firmware these transactions were rejected by the network.',
        color: '#627EEA',
        icon: 'feature',
      },
      {
        title: 'Transaction Insight',
        short: { title: 'Transaction Insight', description: 'Contract calls described on the device, not hex.' },
        // Phase 1 ships with NO built-in verification keys: signers are loaded
        // at runtime and the device labels them "NOT verified by KeepKey"
        // (firmware signed_metadata.c). So this is a readability feature, not
        // an authenticity one — "know exactly what you're approving" claimed
        // the authenticity the device's own warning screen exists to deny.
        // Phase 2 pins an anchor and the claim can strengthen then.
        description: 'Contract calls decoded on-device before signing, so you read a description instead of raw hex. The device shows who provided the description and marks it unverified.',
        color: '#805AD5',
        icon: 'feature',
      },
      {
        title: 'Hive Support',
        short: { title: 'Hive', description: 'Accounts, transfers and account creation.' },
        // Landed: v7.15.0-rc28 (f31a7437e) carries lib/firmware/hive.c and
        // registers all 7 Hive handlers in messagemap.def (HiveGetPublicKey(s),
        // HiveSignTx, HiveSignAccountCreate/Update, HiveSignMessage,
        // HiveSignOperations). Verified against the tag, not the branch.
        comingSoon: false,
        description: 'Send, receive, and sign Hive transactions with sponsor-backed account onboarding.',
        chains: ['hive'],
        color: '#E31337',
        icon: 'chain',
      },
    ],
  },
  {
    version: '7.14.1',
    date: '2026-05',
    headline: 'Solana, Tron & TON support',
    features: [
      {
        title: 'TON Off-Chain Signing',
        description: 'Support for off-chain message format 2 (extended UTF-8) and improved TON signing.',
        chains: ['ton'],
        color: '#0088CC',
        icon: 'chain',
      },
    ],
  },
  {
    version: '7.14.0',
    date: '2026-03',
    headline: 'New chains',
    features: [
      {
        title: 'Solana Support',
        description: 'Send, receive, and sign Solana transactions directly from your KeepKey.',
        chains: ['solana'],
        color: '#14F195',
        icon: 'chain',
      },
      {
        title: 'Tron (TRX) Support',
        description: 'Full Tron network support — send, receive, and sign TRX transactions.',
        chains: ['tron'],
        color: '#FF0013',
        icon: 'chain',
      },
      {
        title: 'TON Support',
        description: 'Send and receive TON with hardware-secured key derivation.',
        chains: ['ton'],
        color: '#0088CC',
        icon: 'chain',
      },
    ],
  },
  {
    // BIP-85 was slated for 2026-04 but postponed — no release assigned yet.
    // A null version keeps it documented here without advertising it under any
    // shipped firmware. It previously carried '7.15.0', colliding with the real
    // 7.15.0 entry above and falsely appearing in the 7.15.0 upgrade preview.
    version: null,
    headline: 'BIP-85 Deterministic Entropy',
    features: [
      {
        title: 'BIP-85 Deterministic Entropy',
        description: 'Derive child mnemonics from your master seed — create isolated wallets without extra backups.',
        color: '#48BB78',
        icon: 'security',
      },
    ],
  },
]

/**
 * Get features introduced between two firmware versions (exclusive of `from`, inclusive of `to`).
 * Returns features newest-first. If `from` is null, returns all features up to `to`.
 */
export function getUpgradeFeatures(from: string | null, to: string): FirmwareFeature[] {
  const features: FirmwareFeature[] = []
  for (const entry of FIRMWARE_VERSION_MAP) {
    if (!entry.version) continue                              // postponed/unscheduled — not part of any upgrade path
    if (versionCompare(entry.version, to) > 0) continue       // skip versions newer than target
    if (from && versionCompare(entry.version, from) <= 0) break // stop at current version
    features.push(...entry.features)
  }
  return features
}

/**
 * Get the version info for a specific firmware version.
 */
export function getVersionInfo(version: string): FirmwareVersionInfo | undefined {
  return FIRMWARE_VERSION_MAP.find(v => v.version === version)
}

/**
 * Get all version infos between two versions (features the user will gain).
 */
export function getUpgradeVersions(from: string | null, to: string): FirmwareVersionInfo[] {
  const versions: FirmwareVersionInfo[] = []
  for (const entry of FIRMWARE_VERSION_MAP) {
    if (!entry.version) continue                              // postponed/unscheduled — not part of any upgrade path
    if (versionCompare(entry.version, to) > 0) continue
    if (from && versionCompare(entry.version, from) <= 0) break
    versions.push(entry)
  }
  return versions
}

/**
 * On-device firmware hash → version map.
 *
 * The device reports SHA-256(meta_descriptor + app_code) which equals the
 * full-file SHA-256 of the downloadable .bin. This is different from the
 * manifest's hashes.firmware which are payload-only (skip 256-byte KPKY header).
 *
 * Every entry is reproducible from a published release asset:
 *   bun scripts/verify-firmware-hashes.ts
 * CI gates on that script. Two entries were wrong when it was first run
 * (v7.5.1 and v7.14.1 -- the then-current shipping release), which is the
 * argument for never hand-adding a row here again.
 *
 * NOTE: the releases' HASHES.txt labels the PAYLOAD hash (tail -c +257) as
 * the "device-verifiable build hash". That label is misleading -- the
 * payload hash is for comparing a reproducible build against the signed
 * release. The device reports the FULL-FILE hash.
 *
 * Used to resolve firmware version in bootloader mode where the device can't
 * report version numbers. Unknown hashes indicate custom/unsigned firmware.
 *
 * The bitcoin-only firmware is a parallel lineage with its OWN full-file
 * hashes, tagged `vX.Y.Z-bitcoin-only` here (the GitHub release tag is plain
 * vX.Y.Z). In bootloader mode this suffix is the only way Desktop can tell a
 * bitcoin-only device from a multi-chain one; read it with releaseInfo().
 */
export const ONDEVICE_FIRMWARE_HASHES: Record<string, string> = {
  'd380357b7403064d7b1ea963dc56032239541a21ef0b7e08082fb36ed470de82': 'v6.0.0',
  '699f75ae5936977bf4f9df0478afe40106ea21bc2d94746bbe244a7832d4c5ca': 'v6.0.1',
  '14cf71b0872a5c3cda1af2007aafd9bd0d5401be927e08e5b226fe764334d515': 'v6.0.2',
  '61c157a7fbc22f4d9825909ac067277a94e44c174e77db419fbb78b361fbf4ea': 'v6.0.4',
  '4246ff0e1b71a2a6b3e89e2cfd0882dc207f96b2516640d6c5fff406c02097bf': 'v6.1.0',
  'f9dfd903e6d4d8189409a72b9d31897ca1753a4000a24cc1c9217f4b8141403c': 'v6.1.1',
  '0158073bb527b3b14148641722e77346ecec66a12fc4a5b4457dc0559c63169e': 'v6.2.0',
  '5bcbeecea0a1c78cbd11344bb31c809072a01cb775f1e42368ef275888012208': 'v6.2.2',
  '0e2463b777f39dc8b450aca78f55b3355e906c69d19b59e84052786c5fa8f78c': 'v6.3.0',
  '0ef1b51a450fafd8e0586103bda38526c5d012fc260618b8df5437cba7682c5b': 'v6.4.0',
  '89d1b5230bbca2e02901b091cbd77207d0636e6f1956f6f27a0ecb10c43cce3d': 'v6.5.1',
  '85a44f1872b4b4ed0d5ff062711cfd4d4d69d9274312c9e3780b7db8da9072e8': 'v6.6.0',
  '24071db7596f0824e51ce971c1ec39ac5a07e7a5bcaf5f1b33313de844e25580': 'v6.7.0',
  '6a5e2bcf98aeafbb2faa98ea425ac066a7b4733e5b9edb29e544bad659cb3766': 'v7.0.3',
  'd8b2b43eada45ded399f347289750a7083081186b37158b85eab41a38cbc6e50': 'v7.1.0',
  'eb3d8853d549671dee532b51363cffdfa2038bc7730117e72dc17bb1452de4db': 'v7.1.1',
  'aa5834bb591c40dffd5e083797fe25e6d5591199a781220025fa469a965d0279': 'v7.1.2',
  '7a52fa75be2e3e9794c4a01e74fc2a68cd502aace13fca1f272d5296156f1499': 'v7.1.4',
  '2b7edd319536076e0a00058d0cfd1b1863c8d616ba5851668796d04966df8594': 'v7.1.7',
  '72838adfe3762760dbbbadd74c8914b783660ea0ef3b8fe340e4a663442c5549': 'v7.1.8',
  'c6cf79e7c2cc1b9cf7eca57aacaab5310b4dd0eff1559cda307295d753251eff': 'v7.2.1',
  'efcdcb32f199110e9a38010bc48d2acc66da89d41fb30c7d0b64c1ef74c90359': 'v7.3.2',
  '43472b6fc1a3c9a2546ba771af830005f5758acbd9ea0679d4f20d480f63a040': 'v7.4.0',
  '08b1153a6e9ba5f45776094d62c8d055632d414a38f0c70acd1e751229bf097c': 'v7.5.0',
  '8b39576047c2a69155893afaf675ad9ac71affca3ea786b2eca5500ce8df389b': 'v7.5.1',
  'a94ba237468243929e0363a1bd2f48914580abfe2a90abbb533b0a201c434d54': 'v7.5.2',
  'b4022a002278d1c00ccea54eb4d03934542ac509d03d77c0b7a8b8485b731f11': 'v7.6.0',
  '1eb79470f73e40464d5e689e5008dddb47e7eb53bc87c50b1de4f3f150ed36bf': 'v7.7.0',
  '31c1cdd945a7331e01b3cced866cb28add5b49eef87c2bbc08370e5aa7daf9bf': 'v7.8.0',
    // v7.9.0 REMOVED, do not re-add. It was never released -- there is no such
  // tag in keepkey-firmware (tags go v7.8.0 -> v7.9.1) and no artifact anywhere
  // that reproduces the hash it carried (387ec4c8...). It arrived in a bulk UI
  // commit, and a hash nobody can recompute is exactly what this table must not
  // contain: its only possible effect was to mark some unknown firmware as an
  // official release that does not exist.
  'fc13cb3a405fdee342ebd0d945403b334f0c43ba19771fdabd0e81caf85a63f7': 'v7.9.1',
  '24cca93ef5e7907dc6d8405b8ab9800d4e072dd9259138cf7679107985b88137': 'v7.9.3',
  '518ad41643ee8a0aa6a6422f8534ac94f56cd65bc637aea4db7f3fdbb53255c3': 'v7.10.0',
  '446fd7ac54e0ba2d54ed1d98ef9455b01f6b9be50de7db817a50e9a3cf0c6e3d': 'v7.14.0',
  'f40fe1b74949a9e091269536b27cd53bbb8a5c1c428a6c36ff7d5c6bf6845f46': 'v7.14.1',
  'caa53bd48e7a6c1f01dcf20ac434cefad0d72ea93a7b0ca688072f36a19d68df': 'v7.14.2',
  // Bitcoin-only build, release v7.14.3 asset firmware.keepkey.bitcoin-only.bin.
  '74b6b2d03e38aa8fe646fb8c8016cb4e7be1793d1ce9493c2bbe5759a85ecbec': 'v7.14.3-bitcoin-only',
  // Pre-release: bundled and offered only on the beta channel (Alpha Firmware toggle).
  '99ebac75902b285678c235ec3cb0a9de2d2bc1181c0d47db6a9ae14cf035879c': 'v7.16.0',
  // v7.14.0 unsigned builds (custom firmware)
  '75dc509a90f70a1f0025a9c5451532f407c4f78df5ef7d1d7b9b2ef9b9740e19': 'v7.14.0-solana',
  '02def01217709269ff39c2c4745179e45c9c6892b19299de6cdd2f2becfddc87': 'v7.14.0-bip85',
  '8ed86d578019f127998215268b75165b92c52948647a8b31949e4f311d695d3d': 'v7.14.0-zcash',
  '84c94eb69193d8bdf6be48992b852f25c3b30f0ea133019491849825137aca2f': 'v7.14.0-zcash-askneg',
  'cab8446a1d17dd847938476be282e6e45041cece750afcdb089f63fa4ba5a248': 'v7.14.0-zcash-widereduction',
}

/**
 * Resolve firmware version from on-device hash. Returns version string or null for custom firmware.
 */
export function resolveOndeviceFirmwareVersion(hash: string | undefined): string | null {
  if (!hash) return null
  return ONDEVICE_FIRMWARE_HASHES[hash] ?? null
}

/**
 * Version and variant named by a hash-table tag:
 * 'v7.14.3-bitcoin-only' -> { version: '7.14.3', bitcoinOnly: true }.
 * Unsigned in-house tags (v7.14.0-zcash) are multi-chain builds.
 */
export function releaseInfo(tag: string): { version: string; bitcoinOnly: boolean } | null {
  const m = tag.match(/^v?(\d+\.\d+\.\d+)(-bitcoin-only)?/)
  return m ? { version: m[1], bitcoinOnly: !!m[2] } : null
}

/** Compare semver strings: returns -1 (a<b), 0 (a==b), 1 (a>b) */
export function versionCompare(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const va = pa[i] || 0
    const vb = pb[i] || 0
    if (va < vb) return -1
    if (va > vb) return 1
  }
  return 0
}

/** Monero receiving preview requires the setting and firmware 7.17 or newer. Signing additionally requires its device capability. */
export const MONERO_MIN_FIRMWARE = '7.17.0'
export const firmwareSupportsMonero = (version?: string | null): boolean => MONERO_FEATURE && !!version && versionCompare(version, MONERO_MIN_FIRMWARE) >= 0

/** HiveSignMessage and HiveSignOperations first ship in firmware 7.17.0; 7.15 and 7.16 answer "Unknown message". */
export const HIVE_OPERATIONS_MIN_FIRMWARE = '7.17.0'
/** 7.16 pages long confirm text; 7.15 cuts a Hive public key short on the screen. */
export const HIVE_FULL_KEY_DISPLAY_MIN_FIRMWARE = '7.16.0'
export const firmwareShowsFullHiveKeys = (version?: string | null): boolean => !!version && versionCompare(version, HIVE_FULL_KEY_DISPLAY_MIN_FIRMWARE) >= 0
export const firmwareSupportsHiveOperations = (version?: string | null): boolean => !!version && versionCompare(version, HIVE_OPERATIONS_MIN_FIRMWARE) >= 0
