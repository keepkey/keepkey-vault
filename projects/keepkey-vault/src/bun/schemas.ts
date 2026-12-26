import { z } from 'zod'
import { classifyUtxoOutput } from '../shared/utxoOutput'
import { MAX_ACCOUNT_INDEX, MAX_PATH_ELEMENT } from '../shared/bip32-account'

// ═══════════════════════════════════════════════════════════════════════
// Shared primitives
// ═══════════════════════════════════════════════════════════════════════

/** One raw BIP32 path element: 0 to 2^32 - 1. A negative or larger value would be changed on the way to the device, so
 *  the path shown would not be the path used. */
const PathElement = z.number().int().min(0).max(MAX_PATH_ELEMENT)
/** A raw BIP32 path sent by a client. */
const RawPath = z.array(PathElement)

/** BIP32 address path — array of 3-6 hardened/unhardened integers (TON uses 6) */
export const AddressNList = RawPath.min(3).max(6)

/** 0x-prefixed Ethereum address (40 hex chars) */
export const EthAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/)

/** 0x-prefixed hex string (any length) */
export const HexString = z.string().regex(/^0x[0-9a-fA-F]*$/)

/** BTC input script type enum */
export const BTCInputScriptType = z.enum([
  'p2pkh', 'p2sh-p2wpkh', 'p2wpkh', 'p2tr', 'p2sh', 'p2wsh',
])

/** Chain ID — accept string or number, keep as-is (rest-api.ts handles conversion) */
export const ChainIdInput = z.union([z.string(), z.number()])

// ═══════════════════════════════════════════════════════════════════════
// Request schemas
// - Read-only endpoints use .passthrough() for SDK backward compat
// - Signing endpoints use .strip() to drop unknown fields before wallet
// ═══════════════════════════════════════════════════════════════════════

/** Shared address request (9 address endpoints) */
export const AddressRequest = z.object({
  address_n: AddressNList,
  show_display: z.boolean().optional(),
  coin: z.string().optional(),
  script_type: z.string().optional(),
}).passthrough()

/** POST /system/info/get-entropy */
export const GetEntropyRequest = z.object({
  size: z.number().int().min(1).max(8192),
}).strict()

/** POST /auth/pair */
export const PairRequest = z.object({
  name: z.string().min(1),
  url: z.string().optional(),
  imageUrl: z.string().optional(),
  /** Stable per-install id — preferred identity for dedup/idempotent pairing. */
  clientId: z.string().optional(),
}).passthrough()

/** POST /eth/sign-transaction */
export const EthSignTransactionRequest = z.object({
  to: z.string(),
  value: z.string().optional(),
  data: z.string().optional(),
  nonce: z.string().optional(),
  gas: z.string().optional(),
  gas_limit: z.string().optional(),
  gasLimit: z.string().optional(),
  gasPrice: z.string().optional(),
  gas_price: z.string().optional(),
  maxFeePerGas: z.string().optional(),
  max_fee_per_gas: z.string().optional(),
  maxPriorityFeePerGas: z.string().optional(),
  max_priority_fee_per_gas: z.string().optional(),
  chainId: ChainIdInput.optional(),
  chain_id: ChainIdInput.optional(),
  // Either from or addressNList must be provided
  from: z.string().optional(),
  addressNList: RawPath.optional(),
  address_n_list: RawPath.optional(),
  // EVM clear-signing metadata (firmware 7.14+)
  txMetadata: z.object({
    signedPayload: z.string(),
    keyId: z.number().int().optional(),
  }).optional(),
  erc7730: z.object({
    primaryDefinitionId: z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/),
    definitions: z.array(z.object({
      definitionId: z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/),
      // Firmware accepts at most 16 KiB of program plus bounded proof/certificate framing.
      envelope: z.string().regex(/^(0x)?(?:[0-9a-fA-F]{2})+$/).max(35_000),
      kind: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
      chainId: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      contractAddress: z.string().regex(/^(0x)?[0-9a-fA-F]{40}$/).optional(),
      selectorOrTypeHash: z.string().regex(/^(0x)?(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{64})$/).optional(),
    }).strict()).min(1).max(32),
  }).strict().optional(),
}).strip().refine(
  d => d.from || d.addressNList || d.address_n_list,
  { message: 'Missing from address or addressNList' },
)

/** POST /eth/clearsign/load-signer — load a runtime clear-sign signer (RAM-only, user-confirmed) */
const LoadClearsignSignerBody = z.object({
  keyId: z.number().int().min(1).max(3),          // slot 0 = built-in production key, not loadable
  pubkey: z.string().regex(/^(0x)?[0-9a-fA-F]{66}$/), // 33-byte compressed secp256k1 hex
  alias: z.string().min(1).max(31).regex(/^[A-Za-z0-9 _-]+$/), // shown on the device trust screen
  // Optional identity logo (1bpp mono RLE, <=384 bytes hex) + its dimensions;
  // shown on the trust screen and led before every clear-sign it vouches for.
  icon: z.string().regex(/^(0x)?[0-9a-fA-F]{2,768}$/).optional(),
  iconWidth: z.number().int().min(1).max(64).optional(),
  iconHeight: z.number().int().min(1).max(64).optional(),
}).strip().refine(
  // icon + its dimensions travel together: firmware rejects an icon without
  // dimensions, and dimensions without an icon are silently dropped.
  (v) => [v.icon, v.iconWidth, v.iconHeight].filter((x) => x !== undefined).length % 3 === 0,
  { message: 'icon, iconWidth, and iconHeight must all be present or all absent' },
)
// Signers are never persisted (the firmware refuses it): an old caller that
// still asks gets a clear 400 rather than a silently dropped flag.
export const LoadClearsignSignerRequest = z.unknown().superRefine((raw, ctx) => {
  const persist = (raw as { persist?: unknown } | null)?.persist
  if (persist !== undefined && persist !== false) ctx.addIssue({
    code: 'custom', path: ['persist'],
    message: 'persistent ClearSign signers are not supported; signers are RAM-only for this session',
  })
}).pipe(LoadClearsignSignerBody)

/** POST /eth/sign-typed-data */
export const EthSignTypedDataRequest = z.object({
  address: z.string().min(1),
  typedData: z.any(),
}).strip().refine(
  d => d.typedData !== undefined && d.typedData !== null,
  { message: 'Missing typedData' },
)

/** POST /eth/sign */
export const EthSignRequest = z.object({
  address: z.string().min(1),
  message: HexString,
}).strip()

/** POST /eth/verify */
export const EthVerifyRequest = z.object({
  address: z.string().min(1),
  message: z.string().min(1),
  signature: z.string().min(1),
}).passthrough()

/** POST /utxo/sign-transaction */
// Path components must fit in 32 bits unsigned. Outputs are validated and normalized before review.
// A multisig cosigner suffix (multisig.pubkeys[].addressNList) is checked here with the same rule hdwallet applies before
// signing (unhardened, at most 8 levels), so a bad request gets a clear 400 at the API instead of a signer error.
const MultisigPubkey = z.object({ addressNList: z.array(z.number().int().min(0).max(MAX_ACCOUNT_INDEX)).max(8).optional() }).passthrough()
const UtxoMultisig = z.object({ pubkeys: z.array(MultisigPubkey).optional() }).passthrough()
const UtxoSignEntry = z.object({ addressNList: RawPath.optional(), address_n: RawPath.optional(), multisig: UtxoMultisig.nullish() }).passthrough()
// Script types the device accepts, as hdwallet names them, plus the segwit
// multisig names p2wsh / p2sh-p2wsh, which the handler sends as p2wpkh /
// p2sh-p2wpkh with the multisig object (deviceScriptType). Anything else would
// fail inside hdwallet with a 500, so it is a 400 here. Spend outputs to an
// address carry no script type to the device, so theirs is not checked.
export const UTXO_SCRIPT_TYPES = ['p2pkh', 'cashaddr', 'p2sh', 'p2sh-p2wpkh', 'p2wpkh', 'p2tr', 'p2wsh', 'p2sh-p2wsh'] as const
/** Change/transfer outputs: hdwallet's output translator has no cashaddr. */
const UTXO_OUTPUT_SCRIPT_TYPES: readonly string[] = UTXO_SCRIPT_TYPES.filter(t => t !== 'cashaddr')
const SEGWIT_MULTISIG = new Set(['p2wsh', 'p2sh-p2wsh'])
const btoaUtf8 = (text: string) => Buffer.from(text).toString('base64')
export const UtxoSignTransactionRequest = z.object({
  coin: z.string().optional(),
  inputs: z.array(UtxoSignEntry).min(1),
  outputs: z.array(UtxoSignEntry).min(1),
  // A swap memo beside the outputs, as plain text: SwapKit, ShapeShift and the Pioneer SDK. Becomes an output below.
  opReturnData: z.string().nullish(),
  version: z.number().int().optional(),
  locktime: z.number().int().optional(),
  // Zcash Nu7 transparent plan: the marker selects Desktop's validated signer, which checks every field itself.
  zcashTransparent: z.literal(true).optional(),
  expiry: z.number().int().optional(),
  versionGroupId: z.number().int().optional(),
  branchId: z.number().int().optional(),
}).strip().superRefine((tx, ctx) => {
  const check = (entry: any, path: (string | number)[], allowed: readonly string[]) => {
    // hdwallet's toProtoMultisig asserts these; a request that fails them is a 400, not a 500.
    const ms = entry?.multisig
    if (ms) {
      const n = Array.isArray(ms.pubkeys) ? ms.pubkeys.length : 0
      if (n < 2 || n > 15) ctx.addIssue({ code: 'custom', path: [...path, 'multisig', 'pubkeys'], message: 'multisig needs 2 to 15 public keys' })
      else if (!Number.isInteger(ms.m) || ms.m < 1 || ms.m > n) ctx.addIssue({ code: 'custom', path: [...path, 'multisig', 'm'], message: `multisig m must be an integer from 1 to ${n}` })
    }
    const type = entry?.scriptType
    if (type === undefined) return
    if (!allowed.includes(type)) {
      ctx.addIssue({ code: 'custom', path: [...path, 'scriptType'], message: `unsupported script type; use one of ${allowed.join(', ')}` })
    } else if (SEGWIT_MULTISIG.has(type) && !ms) {
      ctx.addIssue({ code: 'custom', path: [...path, 'scriptType'], message: `${type} is a multisig script type and needs a multisig object` })
    }
  }
  if (tx.opReturnData) {
    if (Buffer.byteLength(tx.opReturnData) > 80) ctx.addIssue({ code: 'custom', path: ['opReturnData'], message: 'A memo can have at most 80 bytes' })
    if (tx.outputs.some(output => output.opReturnData != null && output.opReturnData !== btoaUtf8(tx.opReturnData!)))
      ctx.addIssue({ code: 'custom', path: ['opReturnData'], message: 'The memo differs from the memo in the outputs' })
  }
  tx.inputs.forEach((input, i) => check(input, ['inputs', i], UTXO_SCRIPT_TYPES))
  tx.outputs.forEach((output, i) => {
    const path = ['outputs', i]
    const classification = classifyUtxoOutput(output)
    if (classification.kind === 'invalid') {
      ctx.addIssue({ code: 'custom', path, message: classification.error })
      return
    }
    if (classification.kind === 'change' || classification.kind === 'transfer') check(output, path, UTXO_OUTPUT_SCRIPT_TYPES)
    if (classification.kind === 'memo') {
      if (output.amount !== undefined && output.amount !== '0' && output.amount !== 0)
        ctx.addIssue({ code: 'custom', path: [...path, 'amount'], message: 'A memo must have zero value' })
      try { atob(output.opReturnData as string) } catch {
        ctx.addIssue({ code: 'custom', path: [...path, 'opReturnData'], message: 'Memo data must be base64' })
      }
    } else if (!['number', 'string'].includes(typeof output.amount) || !/^\d+$/.test(String(output.amount)) || !Number.isSafeInteger(Number(output.amount))) {
      // hdwallet passes this value to the protocol as a Number.
      ctx.addIssue({ code: 'custom', path: [...path, 'amount'], message: 'Output amount must be an exact nonnegative integer' })
    }
  })
}).transform(({ opReturnData: memo, ...tx }) => {
  const coin = tx.coin || 'Bitcoin'
  // hdwallet compares this with the previous transaction as text.
  const inputs = tx.inputs.map(input => typeof input.amount === 'number' ? { ...input, amount: String(input.amount) } : input)
  const outputs = tx.outputs.map((output): Record<string, unknown> => {
    const normalized = { ...output }
    if (normalized.opReturnData === null) delete normalized.opReturnData
    if (normalized.opReturnData !== undefined && normalized.amount === undefined) normalized.amount = '0'
    if (coin === 'BitcoinCash' && typeof normalized.address === 'string' && !normalized.address.startsWith('bitcoincash:'))
      normalized.address = 'bitcoincash:' + normalized.address
    return normalized
  })
  if (memo && !outputs.some(output => output.opReturnData !== undefined)) outputs.push({ amount: '0', opReturnData: btoaUtf8(memo) })
  return { ...tx, coin, inputs, outputs }
})

/** POST /api/v2/tx/build — browser extension asks Desktop to build a native send.
 *  Only these fields reach the builder; xpubs, fee levels and swap flags a
 *  client sends are stripped. scriptType names one of the user's own UTXO
 *  accounts (validated per chain: unknown → 400 SCRIPT_TYPE_UNSUPPORTED). */
export const TxBuildRequest = z.object({
  caip: z.string().min(1),
  to: z.string().min(1),
  amount: z.string().optional(),
  isMax: z.boolean().optional(),
  memo: z.string().max(256).optional(),
  accountIndex: z.number().int().min(0).max(MAX_ACCOUNT_INDEX).optional(),
  scriptType: z.string().max(32).optional(),
}).strip()

/** Cosmos-family amino signDoc */
const CosmosSignDoc = z.object({
  account_number: z.union([z.string(), z.number()]),
  chain_id: z.string(),
  fee: z.any().optional(),
  memo: z.string().optional(),
  msgs: z.array(z.any()).optional(),
  msg: z.array(z.any()).optional(),
  sequence: z.union([z.string(), z.number()]),
}).passthrough()

/** Cosmos-family amino sign request (19 endpoints) */
export const CosmosAminoSignRequest = z.object({
  signerAddress: z.string().min(1),
  signDoc: CosmosSignDoc,
}).strip()

/** POST /xrp/sign-transaction — minimum required fields for RippleSignTx */
export const XrpSignRequest = z.object({
  payment: z.object({
    amount: z.union([z.string(), z.number()]),
    destination: z.string().min(1),
    destinationTag: z.union([z.string(), z.number()]).optional(),
  }).passthrough(),
  // tx (StdTx wrapper) + lastLedgerSequence are read by hdwallet's rippleSignTx
  // (tx.value.fee/msg, lastLedgerSequence). Without them in the shape, .strip()
  // deletes them and signing throws "undefined is not an object (msg.tx.value)".
  tx: z.any(),
  lastLedgerSequence: z.union([z.string(), z.number()]),
  sequence: z.union([z.string(), z.number()]),
  fee: z.union([z.string(), z.number()]).optional(),
  flags: z.number().optional(),
  addressNList: RawPath.optional(),
}).strip()

/** POST /solana/sign-transaction — sign a raw Solana transaction */
export const SolanaLutProof = z.object({
  /** Base64-encoded 32-byte keys in canonical writable-then-readonly order. */
  accounts: z.array(z.string().min(1)).min(1).max(8),
  /** Base64-encoded 64-byte signature over the transaction-bound LUT preimage. */
  signature: z.string().min(1),
  /** Runtime slot 0-3, or the root-certified delegate sentinel. */
  signerKeyId: z.union([z.number().int().min(0).max(3), z.literal(0x80)]),
}).strict()

/**
 * Reusable KKSOLSC1 instruction schema. Unlike the swap descriptor this is not
 * bound to one transaction — it describes how to read a program's instruction,
 * so one signature serves every future call to that program.
 */
export const SolanaInstructionSchema = z.object({
  /** Base64-encoded canonical KKSOLSC1 schema payload. */
  payload: z.string().min(1),
  /** Base64-encoded 64-byte compact secp256k1 signature over SHA256(payload). */
  signature: z.string().min(1),
  /** Device ClearSign signer slot (0 = built-in, 1..3 = user-loaded). */
  signerKeyId: z.union([z.number().int().min(0).max(3), z.literal(0x80)]),
}).strict()

/** x402 v2 SVM exact PaymentRequirements needed for device-verifiable payTo. */
export const SolanaX402Requirements = z.object({
  scheme: z.literal('exact'),
  network: z.literal('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'),
  asset: z.string().min(32).max(44),
  amount: z.string().regex(/^\d+$/),
  payTo: z.string().min(32).max(44),
  maxTimeoutSeconds: z.number().int().positive(),
  extra: z.object({
    feePayer: z.string().min(32).max(44),
    memo: z.string().optional(),
    recentBlockhash: z.string().min(32).max(44).optional(),
    lastValidBlockHeight: z.string().regex(/^\d+$/).optional(),
  }).strict(),
}).strict()

export const SolanaSignRequest = z.object({
  address_n: RawPath.optional(),
  addressNList: RawPath.optional(),
  raw_tx: z.string().min(1),
  /** Transaction-bound LUT account proof. Omitted for self-contained messages. */
  lutProof: SolanaLutProof.optional(),
  /** Reusable, signer-attested instruction schema. Partial schemas rejected. */
  schema: SolanaInstructionSchema.optional(),
  /** 139-byte KeepKey root certificate (hex or base64). */
  certificate: z.string().min(1).optional(),
  /**
   * Optional x402 PaymentRequirements. Vault cross-checks these fields against
   * the signed zero-LUT v0 bytes before forwarding device display metadata.
   */
  x402: SolanaX402Requirements.optional(),
  // One-shot opaque-signing consent is intentionally not part of the public
  // REST contract. Unknown fields are stripped; the Vault UI grants consent.
}).strip().refine(
  (v) => {
    const signerIds = [v.lutProof?.signerKeyId, v.schema?.signerKeyId]
      .filter((id): id is number => id !== undefined)
    const certified = signerIds.some(id => id === 0x80)
    const runtime = signerIds.some(id => id !== 0x80)
    return !runtime || !certified
  },
  { message: 'runtime and root-certified Solana signer IDs cannot be mixed' },
).refine(
  (v) => {
    const certified = v.lutProof?.signerKeyId === 0x80 || v.schema?.signerKeyId === 0x80
    return certified === (v.certificate !== undefined)
  },
  { message: 'certificate is required exactly when lutProof or schema uses signerKeyId 0x80' },
)

/** POST /tron/sign-transaction — sign a raw Tron transaction */
export const TronSignRequest = z.object({
  address_n: RawPath.optional(),
  addressNList: RawPath.optional(),
  raw_tx: z.string().min(1),
  // Untrusted side channel: the card reads raw_tx, never these.
  to_address: z.string().optional(),
  amount: z.string().optional(),      // amount in SUN
}).strip()

/**
 * POST /ton/sign-transaction — sign a TON v4R2 body-cell hash.
 * raw_tx is the 32-byte hash (hex or base64) the device signs blind. With
 * to_address, amount, seqno and expire_at (bounce, memo, workchain optional)
 * Desktop rebuilds the body and checks it hashes to raw_tx: a match is shown
 * as that transfer and the fields go to the device; a mismatch is refused.
 */
export const TonSignRequest = z.object({
  address_n: RawPath.optional(),
  addressNList: RawPath.optional(),
  raw_tx: z.string().min(1),
  to_address: z.string().optional(),
  amount: z.string().optional(),      // nanoTON, decimal
  seqno: z.number().int().min(0).max(0xffffffff).optional(),
  expire_at: z.number().int().min(0).max(0xffffffff).optional(),
  bounce: z.boolean().optional(),
  memo: z.string().optional(),
  workchain: z.number().int().optional(),
}).strip()

/** POST /hive/sign-message — Keychain signBuffer: sign SHA256(message bytes) on-device (fw 7.17.0+) */
export const HiveSignMessageRequest = z.object({
  /** SLIP-0048 path; defaults to posting role m/48'/13'/4'/0'/0' (dApp login) */
  address_n: RawPath.optional(),
  addressNList: RawPath.optional(),
  /** Message payload. Default: UTF-8 text. If is_text=false, hex (optional 0x). */
  message: z.string().min(1),
  is_text: z.boolean().optional(),
}).strip()

/** POST /hive/sign-operations — generic parsed-op signing over the device clear-sign op table (fw 7.17.0+) */
export const HiveSignOperationsRequest = z.object({
  /** SLIP-0048 path; role auto-selected from op tier when omitted */
  address_n: RawPath.optional(),
  addressNList: RawPath.optional(),
  /** condenser-style tuples: [["vote", {...}], ...] — max 4, single tier */
  operations: z.array(z.tuple([z.string(), z.record(z.string(), z.any())])).min(1).max(4),
  /**
   * Optional exact TaPoS header. Send all three or none: with them the Vault
   * signs exactly this header (no Pioneer fetch) or refuses it; never alters it.
   * Bounds and expiry are checked in txbuilder/hive-ops.ts exactHiveHeader.
   */
  ref_block_num: z.number().int().min(0).max(0xffff).optional(),
  ref_block_prefix: z.number().int().min(0).max(0xffffffff).optional(),
  /** Hive time "YYYY-MM-DDTHH:MM:SS" (UTC) or unix seconds */
  expiration: z.union([z.number().int().min(0).max(0xffffffff), z.string().min(1).max(32)]).optional(),
  /** 32-byte chain id hex; only with an exact header. Default: Hive mainnet (beeab0de…) */
  chain_id: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
}).strip()

/** POST /hive/sign-transfer — Graphene transfer op, serialized + signed on-device (fw 7.15.0+) */
export const HiveSignTransferRequest = z.object({
  /** SLIP-0048 path; defaults to active role m/48'/13'/1'/0'/0' */
  address_n: RawPath.optional(),
  addressNList: RawPath.optional(),
  ref_block_num: z.number().int().min(0).max(0xffff),
  ref_block_prefix: z.number().int().min(0).max(0xffffffff),
  /** Unix seconds (TaPoS expiration) */
  expiration: z.number().int().min(0),
  from: z.string().min(1).max(16),
  to: z.string().min(1).max(16),
  /** Integer milli-units (3 decimals): 1.000 HIVE = 1000. Capped at
   *  MAX_SAFE_INTEGER — .int() alone admits floats like 1e20 that are already
   *  precision-mangled before serialization. */
  amount: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  asset_symbol: z.enum(['HIVE', 'HBD']).optional(),
  /** Firmware rejects memos > 440 chars */
  memo: z.string().max(440).optional(),
  /** 32-byte chain id hex override; firmware defaults to Hive mainnet (beeab0de…) */
  chain_id: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
}).strip()

// ── Message-signing surface (firmware 7.14.1+) ──────────────────────

// 65-byte recoverable secp256k1 signature, hex with optional 0x prefix.
const HEX_SIG_65 = /^(0x)?[0-9a-fA-F]{130}$/

/** POST /tron/sign-message — TIP-191 personal_sign */
export const TronSignMessageRequest = z.object({
  address_n: RawPath.optional(),
  addressNList: RawPath.optional(),
  /** Message payload. Default: encoded as UTF-8 bytes. If is_text=false,
   *  expect hex (with or without 0x prefix). */
  message: z.string().min(1),
  /** Default: true. Pass false to send `message` as raw hex bytes instead of UTF-8. */
  is_text: z.boolean().optional(),
  show_display: z.boolean().optional(),
}).strip()

/** POST /tron/verify-message — TIP-191 verify */
export const TronVerifyMessageRequest = z.object({
  address: z.string().min(1),
  /** 65-byte recoverable signature (r || s || v), hex with optional 0x. */
  signature: z.string().regex(HEX_SIG_65),
  /** Message payload. Default: encoded as UTF-8 bytes. If is_text=false,
   *  expect hex (with or without 0x prefix). */
  message: z.string().min(1),
  /** Default: true. Pass false to interpret `message` as raw hex bytes instead of UTF-8. */
  is_text: z.boolean().optional(),
}).strip()

/** POST /tron/sign-typed-hash — TIP-712 hash mode */
export const TronSignTypedHashRequest = z.object({
  address_n: RawPath.optional(),
  addressNList: RawPath.optional(),
  /** 32-byte domainSeparator hash, hex (with or without 0x) */
  domain_separator_hash: z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/),
  /** 32-byte message hash, hex; omit for primaryType=EIP712Domain */
  message_hash: z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/).optional(),
}).strip()

/** POST /ton/sign-message — bare Ed25519 (firmware fences behind AdvancedMode) */
export const TonSignMessageRequest = z.object({
  address_n: RawPath.optional(),
  addressNList: RawPath.optional(),
  /** Message payload. Default: encoded as UTF-8 bytes. If is_text=false,
   *  expect hex (with or without 0x prefix). */
  message: z.string().min(1),
  /** Default: true. Pass false to send `message` as raw hex bytes instead of UTF-8. */
  is_text: z.boolean().optional(),
  show_display: z.boolean().optional(),
}).strip()

/** POST /solana/sign-offchain-message — domain-separated envelope */
export const SolanaSignOffchainMessageRequest = z.object({
  address_n: RawPath.optional(),
  addressNList: RawPath.optional(),
  /** Message payload. Default: encoded as UTF-8 bytes (max 1212 chars).
   *  If is_text=false, expect hex (max 2424 chars = 1212 bytes; with or
   *  without 0x prefix). 1212 is the spec ceiling for formats 0 and 1;
   *  firmware rejects above this anyway, but enforcing here surfaces the
   *  error pre-USB-roundtrip. */
  message: z.string().min(1).max(2424),
  /** Default: true. Pass false to send `message` as raw hex bytes instead of UTF-8. */
  is_text: z.boolean().optional(),
  /** Off-chain spec version. Only 0 is currently defined. */
  version: z.number().int().min(0).max(0).optional(),
  /** 0 = restricted ASCII, 1 = UTF-8 limited (max 1212 bytes). 2 is rejected device-side. */
  message_format: z.number().int().min(0).max(1).optional(),
  show_display: z.boolean().optional(),
}).strip()

/**
 * POST /ton/build-transfer — build an unsigned TON v4R2 transfer.
 * Returns the 32-byte body hash (hex) the device should sign plus the
 * internal state the vault needs to assemble the signed BOC after.
 * Clients don't need BOC/Cell awareness — they just pipe the result's
 * `bodyHash` into /ton/sign-transaction and the full build object into
 * /ton/finalize-transfer.
 *
 * `amountNano` is a decimal string (BigInt-compatible) — floats drop
 * precision past ~15 digits and a v4R2 transfer can easily exceed that.
 * `publicKeyHex` is only needed when the wallet isn't activated yet;
 * TON's first tx carries a StateInit that deploys the v4R2 contract.
 */
export const TonBuildTransferRequest = z.object({
  fromAddress: z.string().min(1),
  toAddress: z.string().min(1),
  amountNano: z.string().min(1),
  memo: z.string().optional(),
  publicKeyHex: z.string().optional(),
}).strip()

/**
 * POST /ton/finalize-transfer — assemble the signed BOC from a prior
 * build + device signature and broadcast to TonCenter. Collapses the
 * two-step "assemble then broadcast" flow into one call so clients don't
 * have to re-serialize the build object twice over the wire.
 *
 * `signature` is 64 bytes of Ed25519 output, hex-encoded (matches what
 * /ton/sign-transaction returns).
 */
export const TonFinalizeTransferRequest = z.object({
  // tonBuildResult — shape mirrors TonBuildResult in txbuilder/ton.ts.
  // We don't re-validate every internal field here because the client
  // just echoes back what /ton/build-transfer produced; Zod's passthrough
  // preserves _internal verbatim. Any tampering breaks the cellHash
  // check implicitly during assembly, which is a safer failure mode than
  // a schema diff drifting out of sync with the builder.
  build: z.object({}).passthrough(),
  signature: z.string().regex(/^[0-9a-fA-F]{128}$/, 'signature must be 64-byte hex'),
  broadcast: z.boolean().optional(),
}).strip()

/** POST /solana/decode-transaction — decode only, no device, no signing */
export const SolanaDecodeRequest = z.object({
  raw_tx: z.string().min(1, 'raw_tx (base64 serialized transaction) is required'),
}).strip()

/** POST /clearsign/report — simulation-backed Vault report, never signs. */
export const ClearSignReportRequest = z.discriminatedUnion('chain', [
  z.object({
    chain: z.literal('evm'),
    chainId: z.number().int().positive().max(0xffffffff),
    from: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    to: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
    data: z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/).optional(),
    value: z.string().regex(/^0x[0-9a-fA-F]+$/).optional(),
    gas: z.string().regex(/^0x[0-9a-fA-F]+$/).optional(),
    gasPrice: z.string().regex(/^0x[0-9a-fA-F]+$/).optional(),
    maxFeePerGas: z.string().regex(/^0x[0-9a-fA-F]+$/).optional(),
    maxPriorityFeePerGas: z.string().regex(/^0x[0-9a-fA-F]+$/).optional(),
    nonce: z.string().regex(/^0x[0-9a-fA-F]+$/).optional(),
    hasErc7730: z.boolean().optional(),
  }).strict(),
  z.object({
    chain: z.literal('solana'),
    raw_tx: z.string().min(1),
    owner: z.string().min(32).max(44),
    hasCertifiedSchema: z.boolean().optional(),
  }).strict(),
])

const Hash32 = z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/)
const PromotionCandidate = z.object({
  source: z.enum(['sourcify', 'erc7730-registry', 'anchor-idl', 'program-registry']),
  address: z.string().min(1).max(128), selectorOrDiscriminator: z.string().min(1).max(66),
  name: z.string().min(1).max(128), signature: z.string().max(512).optional(),
  inputs: z.array(z.object({ name: z.string().max(128), type: z.string().min(1).max(128) }).strict()).max(64),
  accounts: z.array(z.object({ name: z.string().min(1).max(128), writable: z.boolean().optional(), signer: z.boolean().optional() }).strict()).max(64).optional(),
  erc7730Display: z.object({
    intent: z.string().min(1).max(128), interpolatedIntent: z.union([z.string().min(1).max(512), z.literal(false).transform(() => undefined)]).optional(),
    hasIncludes: z.boolean(), requiredOrExcluded: z.boolean(), fieldsTruncated: z.boolean(),
    fields: z.array(z.object({
      path: z.string().max(256).optional(), label: z.string().max(128).optional(), format: z.string().max(64).optional(),
      hasParams: z.boolean(), visible: z.string().max(128).optional(), encrypted: z.boolean(),
    }).strict()).max(64),
  }).strict().optional(),
  matchQuality: z.string().max(64).optional(), verifiedAt: z.string().max(64).optional(), provenance: z.string().min(1).max(1024),
}).strict()

export const ClearSignPromotionBundleRequest = z.object({
  version: z.literal(1), shapeKey: z.string().min(1).max(128), chain: z.enum(['Ethereum', 'Solana']),
  candidate: PromotionCandidate, identityHash: Hash32.transform(value => value.replace(/^0x/, '').toLowerCase()),
  createdAt: z.number().int().positive(), expiresAt: z.number().int().positive(),
  fixtures: z.array(z.object({
    transactionFingerprint: Hash32, payloadHash: Hash32, decodedFieldsHash: Hash32, effectsHash: Hash32,
    provenance: z.enum(['user-opt-in', 'operator-reproduction', 'public-chain']),
  }).strict()).min(1).max(100),
  mutations: z.array(z.object({
    id: z.string().min(1).max(128), kind: z.enum(['truncation', 'selector-or-discriminator', 'field-boundary', 'account-privilege', 'chain-or-contract']),
    fixtureHash: Hash32, expected: z.enum(['reject', 'different-display', 'different-effect']),
    observed: z.enum(['reject', 'different-display', 'different-effect', 'unexpected-pass']),
  }).strict()).max(100),
  deviceOracle: z.object({ firmwareVersion: z.string().min(1).max(64), artifactHash: Hash32, transcriptHash: Hash32, passed: z.boolean() }).strict(),
}).strict()

const ClearSignFixturePlanBase = {
  payloadHex: z.string().regex(/^(0x)?(?:[0-9a-fA-F]{2})+$/).max(65_538),
  transactionFingerprint: Hash32,
  selectorOrDiscriminator: z.string().regex(/^(0x)?(?:[0-9a-fA-F]{2})+$/).max(66),
  decodedFields: z.unknown(), effects: z.unknown(),
  provenance: z.enum(['user-opt-in', 'operator-reproduction', 'public-chain']),
}

const ClearSignFinding = z.object({
  code: z.string(), message: z.string(), severity: z.enum(['info', 'warning', 'danger']),
})

/** POST /clearsign/report response (shared/clearsign-report.ts ClearSignReport). */
export const ClearSignReportResponse = z.object({
  version: z.literal(1),
  generatedAt: z.number(),
  chain: z.enum(['Ethereum', 'Solana']),
  transactionFingerprint: z.string(),
  protectionLevel: z.enum(['P0', 'P1', 'P2', 'P3', 'P4', 'P5']),
  headline: z.string(),
  descriptor: z.object({
    source: z.enum(['none', 'native', 'runtime', 'certified', 'erc7730']),
    authenticated: z.boolean(),
    format: z.enum(['ERC7730', 'EVM_METADATA', 'KKSOLSC1', 'FIRMWARE_NATIVE']).optional(),
    label: z.string().optional(),
    artifactHash: z.string().optional(),
    codeIdentityBound: z.boolean().optional(),
    expiresAt: z.number().optional(),
    resolution: z.string().optional(),
    provider: z.object({
      alias: z.string().optional(),
      fingerprint: z.string().optional(),
      keyId: z.number().int().optional(),
      status: z.enum(['requested', 'supplied']),
    }).optional(),
  }),
  simulation: z.object({
    version: z.literal(1),
    chain: z.enum(['Ethereum', 'Solana']),
    transactionFingerprint: z.string(),
    status: z.enum(['success', 'revert', 'incomplete', 'unavailable']),
    assetChanges: z.array(z.unknown()),
    authorityChanges: z.array(z.unknown()),
    invokedCode: z.array(z.unknown()),
    warnings: z.array(ClearSignFinding),
    unknowns: z.array(ClearSignFinding),
  }).passthrough(),
  findings: z.array(ClearSignFinding),
  limitations: z.array(ClearSignFinding),
  claims: z.array(z.object({
    source: z.enum(['transaction-bytes', 'authenticated-definition', 'simulation']),
    statement: z.string(),
  })),
  definitionReview: z.object({}).passthrough().optional(),
  rating: z.object({}).passthrough().optional(),
})

/** Opt-in raw material is used only to create an ephemeral device-oracle plan. */
export const ClearSignFixturePlanRequest = z.discriminatedUnion('chain', [
  z.object({
    ...ClearSignFixturePlanBase, chain: z.literal('Ethereum'),
    context: z.object({ chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), contract: EthAddress }).strict(),
  }).strict(),
  z.object({
    ...ClearSignFixturePlanBase, chain: z.literal('Solana'),
    context: z.object({
      accountPrivileges: z.array(z.object({
        index: z.number().int().nonnegative().max(255), signer: z.boolean(), writable: z.boolean(),
      }).strict()).min(1).max(255),
    }).strict(),
  }).strict(),
])

export const ClearSignPromotionReviewRequest = z.object({
  bundleHash: Hash32.transform(value => value.replace(/^0x/, '').toLowerCase()),
  reviewerPublicKey: z.string().regex(/^(0x)?(?:[0-9a-fA-F]{66}|[0-9a-fA-F]{130})$/),
  role: z.enum(['semantics-review', 'security-review']), decision: z.enum(['approve', 'reject']),
  reviewedAt: z.number().int().positive(), signature: z.string().regex(/^(0x)?[0-9a-fA-F]{130}$/),
}).strict()

export const ClearSignPromotionRevokeRequest = z.object({ bundleHash: Hash32, reason: z.string().min(1).max(240) }).strict()
export const ClearSignPromotionEvaluateRequest = z.object({ bundleHash: Hash32 }).strict()
export const ClearSignArtifactImportRequest = z.object({
  bundleHash: Hash32.transform(value => value.replace(/^0x/, '').toLowerCase()),
  payloadHex: z.string().regex(/^(0x)?[0-9a-fA-F]+$/).max(4096),
  signatureHex: z.string().regex(/^(0x)?[0-9a-fA-F]{128}$/),
  recovery: z.union([z.literal(27), z.literal(28)]).optional(),
  certificateHex: z.string().regex(/^(0x)?[0-9a-fA-F]{278}$/),
}).strict()
export const ClearSignArtifactRevokeRequest = z.object({ bundleHash: Hash32, reason: z.string().min(1).max(240) }).strict()

/** POST /solana/sign-message — sign an arbitrary message (firmware type 754) */
export const SolanaSignMessageRequest = z.object({
  address_n: RawPath.optional(),
  addressNList: RawPath.optional(),
  message: z.string().min(1),
  show_display: z.boolean().optional(),
  /** The account the dapp believes it is signing with (base58). When present
   *  and different from the device's derived address → 409 (stale account). */
  pubkey: z.string().optional(),
  address: z.string().optional(),
}).strip()


/** POST /system/info/get-public-key */
export const GetPublicKeyRequest = z.object({
  address_n: AddressNList,
  ecdsa_curve_name: z.string().optional(),
  show_display: z.boolean().optional(),
  coin_name: z.string().optional(),
  // p2wsh / p2sh-p2wsh export the account's standard xpub (as p2sh already
  // does), the key the app's multisig cosigner export uses.
  // An empty string meant "default" to hdwallet (p2pkh), so it still does.
  script_type: z.preprocess(v => v === '' ? undefined : v, z.enum(UTXO_SCRIPT_TYPES).optional()),
}).passthrough()

/** POST /system/apply-settings */
export const ApplySettingsRequest = z.object({
  label: z.string().optional(),
  use_passphrase: z.boolean().optional(),
  autolock_delay_ms: z.number().optional(),
}).passthrough()

/** POST /system/change-pin */
export const ChangePinRequest = z.object({
  remove: z.boolean().optional(),
}).passthrough()

/** POST /system/apply-policies — passthrough (varies per policy) */
export const ApplyPoliciesRequest = z.object({}).passthrough()

/** POST /system/initialize/reset-device */
export const ResetDeviceRequest = z.object({
  word_count: z.number().int().optional(),
  label: z.string().optional(),
  pin_protection: z.boolean().optional(),
  passphrase_protection: z.boolean().optional(),
}).passthrough()

/** POST /system/initialize/recover-device */
export const RecoverDeviceRequest = z.object({
  word_count: z.number().int().optional(),
  label: z.string().optional(),
  pin_protection: z.boolean().optional(),
  passphrase_protection: z.boolean().optional(),
}).passthrough()

/** Validate the fields accepted by hdwallet before forwarding a load request. */
export const LoadDeviceRequest = z.object({
  mnemonic: z.string().min(1),
  label: z.string().optional(),
  passphrase: z.boolean().optional(),
  pin: z.string().optional(),
  skipChecksum: z.boolean().optional(),
}).strip()

/** POST /system/recovery/pin */
export const SendPinRequest = z.object({
  pin: z.string().min(1),
}).passthrough()

/** POST /system/recovery/character — one ciphered character during cipher recovery.
 *  `seq` is the value the caller last read from GET /system/recovery/state; the
 *  server rejects the send (409) if it no longer matches the device's current
 *  CharacterRequest, so a stale/duplicated/reordered send can't corrupt the word. */
export const SendCharacterRequest = z.object({
  character: z.string().min(1).max(1),
  seq: z.number().int().min(0),
}).passthrough()

// ── Zcash Shielded (Orchard) ─────────────────────────────────────────

/** POST /api/zcash/shielded/init */
export const ZcashInitRequest = z.object({
  seed_hex: z.string().optional(),
  from_device: z.boolean().optional(),
  account: z.number().int().min(0).max(MAX_ACCOUNT_INDEX).optional(),
}).passthrough()

/** POST /api/zcash/shielded/display-address */
export const ZcashDisplayAddressRequest = z.object({
  account: z.number().int().min(0).max(MAX_ACCOUNT_INDEX).optional(),
}).passthrough()

/** POST /api/zcash/shielded/scan */
export const ZcashScanRequest = z.object({
  start_height: z.number().int().min(0).optional(),
  // Discard the cached note set and re-derive from `start_height` (or the
  // KeepKey release block when omitted). Used by the "Repair wallet" flow.
  full_rescan: z.boolean().optional(),
}).passthrough()

/** POST /api/zcash/shielded/build */
export const ZcashBuildRequest = z.object({
  recipient: z.string().min(1),
  amount: z.number().positive().max(2_100_000_000_000_000),
  account: z.number().int().min(0).max(MAX_ACCOUNT_INDEX).optional(),
  memo: z.string().optional(),
}).passthrough()

/** POST /api/zcash/shielded/finalize */
export const ZcashFinalizeRequest = z.object({
  signatures: z.array(z.string().regex(/^[0-9a-fA-F]{128}$/)).min(1),
}).passthrough()

/** POST /api/zcash/shielded/broadcast */
export const ZcashBroadcastRequest = z.object({
  raw_tx: z.string().min(1),
}).passthrough()

/** POST /api/pubkeys/batch */
export const BatchPubkeysRequest = z.object({
  paths: z.array(z.object({
    address_n: RawPath,
    type: z.string().optional(),
    script_type: z.string().optional(),
    coin: z.string().optional(),
    networks: z.array(z.string()).optional(),
    note: z.string().optional(),
  }).passthrough()),
}).passthrough()

// ═══════════════════════════════════════════════════════════════════════
// Response schemas — soft validation (log warning, never block)
// ═══════════════════════════════════════════════════════════════════════

/** ETH sign-transaction response */
export const EthSignTransactionResponse = z.object({
  v: z.union([z.number(), z.string()]),
  r: z.string(),
  s: z.string(),
  serialized: z.string(),
  /** The ClearSign report shown at approval, when the signing gate built one. */
  clearSignReport: ClearSignReportResponse.optional(),
}).passthrough()

/** UTXO sign-transaction response */
export const UtxoSignTransactionResponse = z.object({
  serializedTx: z.string(),
}).passthrough()

/** Cosmos-family amino sign response */
export const CosmosAminoSignResponse = z.object({
  signature: z.any(),
  serialized: z.any().optional(),
  signed: z.any(),
}).passthrough()

/** GET /system/info/get-features response */
export const FeaturesResponse = z.object({
  vendor: z.string().optional(),
  device_id: z.string().optional(),
  label: z.string().nullable().optional(),
  initialized: z.boolean().optional(),
}).passthrough()

/** POST /system/info/get-public-key response */
export const GetPublicKeyResponse = z.object({
  xpub: z.string(),
}).passthrough()

// ═══════════════════════════════════════════════════════════════════════
// REST v2 data schemas (balances, market, UTXOs, tx, network, swap)
// ═══════════════════════════════════════════════════════════════════════

export const PortfolioBalancesRequest = z.object({
  pubkeys: z.array(z.object({
    caip: z.string(),
    pubkey: z.string(),
    scriptType: BTCInputScriptType.optional(),
  })).min(1),
}).passthrough()

export const MarketInfoRequest = z.object({
  caips: z.array(z.string()).min(1),
}).passthrough()

export const SearchAssetsRequest = z.object({
  q: z.string().min(1),
  limit: z.number().int().positive().optional(),
}).passthrough()

export const ListUnspentRequest = z.object({
  network: z.string(),
  xpub: z.string(),
  scriptType: BTCInputScriptType.optional(),
}).passthrough()

export const PubkeyInfoRequest = z.object({
  network: z.string(),
  xpub: z.string(),
  scriptType: BTCInputScriptType.optional(),
}).passthrough()

export const TxHistoryRequest = z.object({
  queries: z.array(z.object({
    pubkey: z.string(),
    caip: z.string(),
    scriptType: BTCInputScriptType.optional(),
  })).min(1),
}).passthrough()

export const BroadcastRequest = z.object({
  networkId: z.string(),
  serialized: z.string(),
}).passthrough()

export const NetworkIdRequest = z.object({
  networkId: z.string(),
}).passthrough()

export const NetworkAddressRequest = z.object({
  networkId: z.string(),
  address: z.string(),
}).passthrough()

export const TokenDecimalsRequest = z.object({
  networkId: z.string(),
  contractAddress: z.string(),
}).passthrough()

export const StakingRequest = z.object({
  network: z.string(),
  address: z.string(),
}).passthrough()

export const SwapQuoteRequest = z.object({
  sellAsset: z.string(),
  buyAsset: z.string(),
  sellAmount: z.string(),
  senderAddress: z.string(),
  recipientAddress: z.string(),
  slippage: z.number().optional(),
}).passthrough()

// ── Headless swap (BEX swap epic) — POST /api/v2/swap/{quote,execute} ──
// Match SwapQuoteParams / ExecuteSwapParams in shared/types.ts. passthrough()
// keeps forward-compat with tracker fields the executor reads as fallbacks.
const SwapAmount = z.string().max(200).regex(/^\d+(?:\.\d+)?$/).refine(value => Number.isFinite(Number(value)) && Number(value) > 0, 'Amount must be a positive decimal')
export const SwapQuoteHeadlessRequest = z.object({
  fromCaip: z.string(),
  toCaip: z.string(),
  amount: SwapAmount,
  fromAddress: z.string().min(1),
  toAddress: z.string().min(1),
  fromEvmAddressIndex: z.number().int().min(0).max(MAX_ACCOUNT_INDEX).optional(),
  slippageBps: z.number().int().min(10).max(5000).optional(),
  isMax: z.boolean().optional(),
  feeLevel: z.number().optional(),
}).passthrough()

export const SwapExecuteHeadlessRequest = z.object({
  quoteId: z.string().min(1),
  riskAcknowledged: z.boolean().optional(),
  slippageAcknowledged: z.boolean().optional(),
  fromChainId: z.string(),
  toChainId: z.string(),
  fromCaip: z.string(),
  toCaip: z.string(),
  amount: SwapAmount,
  memo: z.string(),
  inboundAddress: z.string(),
  expectedOutput: z.string(),
  router: z.string().optional(),
  expiry: z.number().int().positive().optional(),
  isMax: z.boolean().optional(),
  feeLevel: z.number().optional(),
  fromAddressOverride: z.string().optional(),
  toAddressOverride: z.string().optional(),
  fromEvmAddressIndex: z.number().int().min(0).max(MAX_ACCOUNT_INDEX).optional(),
  integration: z.string().optional(),
  swapper: z.string().optional(),
  tokenDecimals: z.number().optional(),
  // Durable nonce for opaque Solana swaps. REST defaults to 'off' (see rest-swap.ts):
  // the one-time setup needs on-screen consent that a headless caller cannot give.
  solanaNonceMode: z.enum(['auto', 'off']).optional(),
}).passthrough()

// ── Swap UI control (REST → SwapDialog) ────────────────────────────────
// Mirrors SwapUiCommand discriminated union in shared/types.ts.

const SwapSeedFields = {
  fromAsset: z.string().optional(),
  toAsset: z.string().optional(),
  amount: z.string().optional(),
  slippageBps: z.number().int().min(10).max(5000).optional(),
  inputMode: z.enum(['crypto', 'fiat']).optional(),
  isMax: z.boolean().optional(),
  useCustomAddress: z.boolean().optional(),
  customToAddress: z.string().optional(),
}

export const SwapUiOpenRequest = z.object(SwapSeedFields).passthrough()
export const SwapUiSetRequest = z.object(SwapSeedFields).passthrough()

// ═══════════════════════════════════════════════════════════════════════
// Sweep tool schemas
// ═══════════════════════════════════════════════════════════════════════

export const SweepScanRequest = z.object({
  accountRange: z.tuple([z.number().int().min(0), z.number().int().max(9)]).optional(),
  mismatchAccounts: z.number().int().min(0).max(5).optional(),
  currentMaxAccount: z.number().int().min(0).max(19).optional(),
  higherAccountScanLimit: z.number().int().min(0).max(19).optional(),
}).passthrough()

export const SweepExecuteRequest = z.object({
  scanId: z.string(),
  destinationAddress: z.string().optional(),
  dryRun: z.boolean().optional(),
}).strip()
