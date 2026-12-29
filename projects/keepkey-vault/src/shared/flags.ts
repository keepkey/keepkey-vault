/**
 * Build-time feature flags shared by both bundles.
 * Importable by both the bun/ backend (`../shared/flags`) and mainview/ frontend
 * (`../../shared/flags`).
 */

/**
 * EVM clear-signing "insight": fetch a Pioneer-signed calldata metadata blob and
 * attach it to EthereumSignTx so the device renders decoded contract-call pages
 * instead of raw hex. Default OFF; every call site additionally requires the
 * connected device's firmware to be >= 7.15.0.
 */
export const EVM_INSIGHT = false

/**
 * Bitcoin-only onboarding: during setup of a new KeepKey, let the user pick
 * Bitcoin-only vs Multi-chain firmware on the first (bootloader) page; the
 * firmware step installs the choice. Bitcoin-only flashes the signed bitcoin-only
 * build bundled in firmware-bundle/ (manifest firmwareBitcoinOnly) and is
 * effectively ONE-WAY: a bitcoin-only seed is locked to bitcoin-only firmware
 * (storage band 10017). The picker hides itself when the manifest has no
 * bitcoin-only entry.
 */
export const BITCOIN_ONLY_ONBOARDING = true

/**
 * True when the connected device runs bitcoin-only firmware, per its Features
 * `firmware_variant` string (set in firmware fsm_msg_common.h). Drives the
 * BTC-only UI restriction. NOT gated by BITCOIN_ONLY_ONBOARDING — the UI must
 * restrict to Bitcoin whenever btc-only firmware is actually detected, however
 * it got there. ("bitcoin-only-locked" is multi-chain firmware refusing a
 * btc-only seed — a different state, not handled here.)
 */
export const isBitcoinOnlyVariant = (variant?: string): boolean =>
  variant === 'KeepKeyBTC' || variant === 'EmulatorBTC'

/**
 * Idle auto-lock delay written to the device at setup, in milliseconds.
 *
 * This is an IDLE timer that only runs while the device is powered: after this
 * long with no interaction, the device clears its cached PIN and re-prompts.
 * Unplugging locks the device immediately regardless — the PIN cache lives in
 * RAM and dies with power — so this value has no bearing on a disconnected
 * device.
 *
 * Firmware clamps to a 30s minimum (storage.c storage_setAutoLockDelayMs) and
 * has no maximum below the uint32 millisecond ceiling (~49 days). Users can
 * change it per-device in Settings → Security; this constant is only the value
 * a freshly set-up or recovered device starts with.
 */
export const DEFAULT_AUTO_LOCK_MS = 3_600_000 // 1 hour

/**
 * Development only until signed XMR firmware is available. Both compilers
 * substitute a boolean. Direct source tests exercise the development path.
 */
declare const __KEEPKEY_MONERO_DEV__: boolean
export const MONERO_FEATURE = typeof __KEEPKEY_MONERO_DEV__ === 'undefined'
  ? typeof process !== 'undefined' && process.env.NODE_ENV === 'test'
  : __KEEPKEY_MONERO_DEV__

/**
 * Auto-lock applied to the device just before a seed recovery.
 *
 * Firmware 7.14.2 auto-locks away from the home screen too, and a typed letter
 * does not reset its idle timer, so a cipher recovery is silently aborted when
 * the stored delay runs out (10 min on a wiped device). The delay sent inside
 * RecoveryDevice is only written when the recovery completes, so it cannot
 * help. Sending ApplySettings first does; the recovery then commits
 * DEFAULT_AUTO_LOCK_MS as usual.
 */
export const RECOVERY_AUTO_LOCK_MS = 7_200_000 // 2 hours

/** Choices offered in Settings → Security. Firmware minimum is 30s. */
export const AUTO_LOCK_CHOICES: ReadonlyArray<{ ms: number; labelKey: string }> = [
	{ ms: 60_000, labelKey: '1 minute' },
	{ ms: 600_000, labelKey: '10 minutes' },
	{ ms: 1_800_000, labelKey: '30 minutes' },
	{ ms: 3_600_000, labelKey: '1 hour' },
	{ ms: 14_400_000, labelKey: '4 hours' },
	{ ms: 86_400_000, labelKey: '24 hours' },
]

// Source-only opt-ins for disposable development and QA builds.
export const FILE_VAULT = false
export const PASSWORD_BANK_ROTATION = false
export const GUARDED_SOLANA_ISSUER = false

// Pending support in shipping Hive firmware. Require a separate build opt-in per flow.
export const MAGI_SWAPS = false
export const HIVE_POSTING_AUTHORITY = false
