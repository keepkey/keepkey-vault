import { createHash } from 'node:crypto'
import bs58 from 'bs58'
import { signCertifiedSolanaLutAttestation } from '../../src/bun/solana-certified-lut'
import { certifiedSolanaSchemaApplies } from '../../src/bun/solana-certified-match'
import { EXTENDED_CERTIFIED_SOLANA_LUT_MAX } from '../../src/bun/solana-certified-policy'
import { PUMP_SWAP_DEPLOYMENT_SLOT, PUMP_SWAP_PROGRAM_DATA, PUMP_SWAP_SELL_KEY, reviewedPumpSwapSellSchema } from '../../src/bun/solana-pump-swap-approval'
import { CERTIFIED_SOLANA_CATALOG, signCertifiedSolanaSchema } from '../../src/bun/solana-certified-schema'
import { parseSolanaMessage, type SolanaInstruction } from '../../src/bun/solana-tx'
import { deriveAssociatedTokenAddress } from '../../src/bun/solana-x402'
import { createResilientSolanaAccountFetcher, type SolanaRpcConfig } from './solana-rpc'

const SALE = CERTIFIED_SOLANA_CATALOG[PUMP_SWAP_SELL_KEY]
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const SYSTEM = '11111111111111111111111111111111'
const WSOL = 'So11111111111111111111111111111111111111112'
const ROUTER_PROGRAM_SLOTS = [
  [11, TOKEN_2022], [12, TOKEN], [13, SYSTEM], [14, ATA], [24, TOKEN],
  [16, 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA'],
  [23, 'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ'],
] as const

const UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111'
const UPGRADE_AUTHORITY = '7gZufwwAo17y5kg8FMyJy2phgpvv9RSdzWtdXiWHjFr8'
const AUDITED_CONTEXT_SLOT = 472798782

export async function routerStillAudited(env: SolanaRpcConfig): Promise<boolean> {
  // The loader updates the deployment slot on every bytecode upgrade. Use
  // the finalized Program and ProgramData headers from the same bank.
  const fetchAccounts = createResilientSolanaAccountFetcher(env, 'base64', (value, key) => {
    const executable = key === SALE.programId
    if (!value || value.owner !== UPGRADEABLE_LOADER || value.executable !== executable ||
      value.data?.[1] !== 'base64' || typeof value.data[0] !== 'string') return undefined
    const data = Buffer.from(value.data[0], 'base64')
    return data.toString('base64') === value.data[0] ? data : undefined
  }, fetch, undefined, {
    commitment: 'finalized',
    minContextSlot: AUDITED_CONTEXT_SLOT,
    dataSlice: { offset: 0, length: 45 },
  })
  const [program, programData] = await fetchAccounts([SALE.programId, PUMP_SWAP_PROGRAM_DATA])
  return !!program && program.length === 36 && program.readUInt32LE(0) === 2 &&
    bs58.encode(program.subarray(4)) === PUMP_SWAP_PROGRAM_DATA &&
    !!programData && programData.length === 45 && programData.readUInt32LE(0) === 3 &&
    programData.readBigUInt64LE(4) === BigInt(PUMP_SWAP_DEPLOYMENT_SLOT) && programData[12] === 1 &&
    bs58.encode(programData.subarray(13)) === UPGRADE_AUTHORITY
}

export function reviewedPumpSwapSellLayout(
  message: ReturnType<typeof parseSolanaMessage>,
  sale: SolanaInstruction,
  lookupKeys: readonly Uint8Array[],
): boolean {
  if (message.version !== 'v0' || message.header.numRequiredSignatures !== 1 ||
    message.staticAccounts.length !== 19 || lookupKeys.length !== EXTENDED_CERTIFIED_SOLANA_LUT_MAX ||
    certifiedSolanaSchemaApplies(message, SALE, lookupKeys.length, { maxLutAccounts: EXTENDED_CERTIFIED_SOLANA_LUT_MAX, allowGuardedSchema: true }) !==
      message.instructions.indexOf(sale)) return false

  const keys = [...message.staticAccounts, ...lookupKeys].map(key => bs58.encode(key))
  const slot = (position: number) => keys[sale.accountIndices[position]]
  const amounts = Buffer.from(sale.data)
  if (new Set(keys).size !== keys.length || sale.accountIndices[1] !== 0 ||
    amounts.readBigUInt64LE(8) === 0n || amounts.readBigUInt64LE(16) === 0n ||
    slot(4) !== WSOL || slot(3) === WSOL ||
    ROUTER_PROGRAM_SLOTS.some(([position, expected]) => slot(position) !== expected)) return false

  const trader = slot(1)
  const derive = (mint: string, program: string) => bs58.encode(
    deriveAssociatedTokenAddress(bs58.decode(trader), bs58.decode(mint), bs58.decode(program)),
  )
  const receive = slot(6)
  if (slot(5) !== derive(slot(3), TOKEN_2022) || receive !== derive(WSOL, TOKEN)) return false

  const setup = [trader, receive, trader, WSOL, SYSTEM, TOKEN]
  return message.instructions.slice(0, message.instructions.indexOf(sale)).some(ix =>
    keys[ix.programIdIndex] === ATA && ix.data.length === 1 && ix.data[0] === 1 &&
    ix.accountIndices.length === setup.length &&
    ix.accountIndices.every((key, index) => keys[key] === setup[index]),
  )
}

export async function issueReviewedPumpSwapSellProof(
  env: SolanaRpcConfig,
  messageBytes: Uint8Array,
  lookupKeys: Buffer[],
  signer: { certificate: string; delegateKey: string; rootPublicKey: string },
) {
  const message = parseSolanaMessage(messageBytes)
  const index = certifiedSolanaSchemaApplies(message, SALE, lookupKeys.length, { maxLutAccounts: EXTENDED_CERTIFIED_SOLANA_LUT_MAX, allowGuardedSchema: true })
  if (index === undefined || !reviewedPumpSwapSellLayout(message, message.instructions[index], lookupKeys)) {
    return { error: 'unreviewed PumpSwap sale accounts or setup' } as const
  }
  if (!await routerStillAudited(env)) {
    return { error: 'PumpSwap router deployment differs from the audited version' } as const
  }
  const schemaHash = createHash('sha256').update(reviewedPumpSwapSellSchema()).digest()
  const messageHash = createHash('sha256').update(messageBytes).digest()
  const { certificate, delegateKey, rootPublicKey } = signer
  const schema = signCertifiedSolanaSchema(certificate, delegateKey, SALE, rootPublicKey)
  const lutProof = signCertifiedSolanaLutAttestation(certificate, delegateKey, messageHash, lookupKeys,
    rootPublicKey, EXTENDED_CERTIFIED_SOLANA_LUT_MAX, schemaHash)
  return { schema, lutProof }
}
