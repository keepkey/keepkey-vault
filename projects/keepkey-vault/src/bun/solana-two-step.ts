/**
 * Only Desktop-built, single-signer transfers and explicitly matched deposits
 * reach this path. Never expose it as a flag on a dApp signing request.
 */
import { createHash, createPublicKey, verify } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import bs58 from 'bs58'
import { buildClearSignReport, type ClearSignReport } from '../shared/clearsign-report'
import { hasCompleteCertifiedSolanaEnvelope } from './solana-certified-policy'
import type { CertifiedSolanaProof } from './solana-certified-registry'
import { simulateSolanaEffects, solanaRpc } from './solana-effects'
import { reviewSolanaRc15, solanaLookupCount, SYSTEM_PROGRAM } from './solana-firmware-review'
import {
  parseSolanaMessage, parseSolanaTx, replaceSolanaBlockhash, serializeSolanaMessage,
  SOLANA_MAX_TX_BYTES, solanaMessageSlice,
} from './solana-tx'

// Features.Capability.CAPABILITY_SOLANA_TWO_STEP_SIGNING. hdwallet also
// checks live Features under the same transport lock as both review phases.
export const SOLANA_TWO_STEP_CAPABILITY = 36
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
const COMMITMENT = 'confirmed'
export interface SolanaLifetime {
  blockhash: string
  lastValidBlockHeight: number
  minContextSlot: number
}

type Envelope = Pick<CertifiedSolanaProof, 'schema' | 'certificate' | 'lutProof'>
type Request = { rawTx: string; addressNList: number[]; allowBlindSigning?: boolean } & Partial<Envelope>
interface TwoStepInput {
  wallet: any
  unsignedTx: Request
  endpoint: string
  owner: string
  checkSession: () => void
  reviewFinal: (tx: Request, report?: ClearSignReport) => Promise<void>
  preparedReport?: ClearSignReport
  refreshEvidence?: (rawTx: string) => Promise<Envelope>
}

export function solanaTwoStepAvailable(wallet: any, capabilities: number[] | undefined, isEmulator: boolean): boolean {
  return !isEmulator && capabilities?.includes(SOLANA_TWO_STEP_CAPABILITY) === true &&
    typeof wallet?.solanaSignTxTwoStep === 'function'
}

async function checkCluster(endpoint: string): Promise<void> {
  if (await solanaRpc(endpoint, 'getGenesisHash', []) !== MAINNET_GENESIS) throw new Error('Expected Solana mainnet RPC')
}

function height(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

async function freshLifetime(endpoint: string, reviewedSlot: number): Promise<SolanaLifetime> {
  const result = await solanaRpc(endpoint, 'getLatestBlockhash', [{ commitment: COMMITMENT, minContextSlot: reviewedSlot }])
  const { blockhash, lastValidBlockHeight } = result?.value ?? {}
  const minContextSlot = result?.context?.slot
  if (typeof blockhash !== 'string' || blockhash.length > 44 || bs58.decode(blockhash).length !== 32 || !bs58.decode(blockhash).some(b => b !== 0) ||
      !height(minContextSlot) || minContextSlot < reviewedSlot || !height(lastValidBlockHeight)) throw new Error('Invalid Solana blockhash response')
  return { blockhash, lastValidBlockHeight, minContextSlot }
}

export async function verifySolanaLifetime(endpoint: string, lifetime: SolanaLifetime): Promise<void> {
  const config = { commitment: COMMITMENT, minContextSlot: lifetime.minContextSlot }
  const [current, valid] = await Promise.all([
    solanaRpc(endpoint, 'getBlockHeight', [config]),
    solanaRpc(endpoint, 'isBlockhashValid', [lifetime.blockhash, config]),
    checkCluster(endpoint),
  ])
  if (!height(current) || current >= lifetime.lastValidBlockHeight || valid?.value !== true ||
      !height(valid?.context?.slot) || valid.context.slot < lifetime.minContextSlot) {
    throw new Error('Solana blockhash expired or could not be verified. Review a new transaction.')
  }
}

function inspect(tx: Request, owner: string) {
  if (typeof tx.rawTx !== 'string' || tx.rawTx.length > 4 * Math.ceil(SOLANA_MAX_TX_BYTES / 3)) throw new Error('Invalid Solana transaction size')
  const wire = Uint8Array.from(Buffer.from(tx.rawTx, 'base64'))
  if (Buffer.from(wire).toString('base64') !== tx.rawTx || wire.length > SOLANA_MAX_TX_BYTES ||
      wire[0] !== 1 || wire.subarray(1, 65).some(b => b !== 0)) {
    throw new Error('Two-step review requires one empty signature slot')
  }
  const bytes = solanaMessageSlice(wire, parseSolanaTx(wire))
  const parsed = parseSolanaMessage(bytes, true)
  const path = tx.addressNList
  const signer = parsed.staticAccounts[0]
  if (parsed.version === 'v1' || parsed.header.numRequiredSignatures !== 1 ||
      !Buffer.from(serializeSolanaMessage(parsed)).equals(bytes) || bs58.encode(signer) !== owner ||
      !Array.isArray(path) || ![3, 4].includes(path.length) || path[0] !== 0x8000002c || path[1] !== 0x800001f5 ||
      path.some(n => !Number.isInteger(n) || n < 0x80000000 || n > 0xffffffff)) {
    throw new Error('Unsupported Solana message or signer for two-step review')
  }
  if (tx.allowBlindSigning || Object.keys(tx).some(key => ![
    'rawTx', 'addressNList', 'allowBlindSigning', 'schema', 'certificate', 'lutProof',
  ].includes(key))) throw new Error('Unsupported two-step signing metadata')
  const certified = hasCompleteCertifiedSolanaEnvelope(tx)
  const keys = tx.lutProof?.accounts.map(key => Uint8Array.from(Buffer.from(key, 'base64'))) ?? []
  const review = reviewSolanaRc15(parsed, keys)
  if (review === 'malformed' || keys.length > 8 || keys.length !== solanaLookupCount(parsed) ||
      (!certified && (review !== 'verified' || tx.schema || tx.certificate || tx.lutProof))) {
    throw new Error('Solana two-step signing requires a fully verified review')
  }
  for (const ix of parsed.instructions) {
    const program = parsed.staticAccounts[ix.programIdIndex]
    if (bs58.encode(program) === SYSTEM_PROGRAM && ix.data.length >= 4 &&
        [4, 5, 6, 7, 12].includes(Buffer.from(ix.data).readUInt32LE(0))) {
      throw new Error('Cannot refresh a Solana nonce transaction')
    }
  }
  return { wire, bytes, signer, blockhash: bs58.encode(parsed.recentBlockhash), certified }
}

// Simulations provide a second check for changed effects. They never grant
// signing permission. Ask the RPC to use the actual message on both passes.
async function reviewEffects(tx: Request, owner: string, endpoint: string, bytes: Uint8Array) {
  const [simulation, fee] = await Promise.all([
    simulateSolanaEffects(tx.rawTx, owner, endpoint, false, tx.lutProof?.accounts ?? []),
    solanaRpc(endpoint, 'getFeeForMessage', [Buffer.from(bytes).toString('base64'), { commitment: 'confirmed' }]),
  ])
  const slot = Number(simulation.stateReference.blockOrSlot)
  // getFeeForMessage supplies the fee on RPCs which omit it in simulation.
  // Never return a configured endpoint (which may contain credentials).
  if (!simulation.fee && height(fee?.value)) simulation.fee = { asset: 'SOL', amount: String(fee.value) }
  simulation.stateReference.endpoint = 'Solana mainnet'
  const report = buildClearSignReport({
    requestedLevel: 'P3', descriptor: { source: 'none', authenticated: false }, simulation,
  })
  if (report.protectionLevel === 'P0' || simulation.status === 'revert' || simulation.status === 'unavailable' ||
      report.transactionFingerprint !== createHash('sha256').update(bytes).digest('hex') ||
      !height(slot) || !height(fee?.context?.slot) || !height(fee?.value) || (simulation.fee && simulation.fee.amount !== String(fee.value)) ||
      simulation.authorityChanges.length || !simulation.assetChanges.length ||
      simulation.unknowns.some(u => u.code !== 'PROGRAM_STATE_CHANGES_UNINTERPRETED' || u.severity === 'danger') || simulation.warnings.some(w => w.severity === 'danger')) {
    throw new Error('Could not verify the Solana transaction effects and fee')
  }
  return {
    slot, report, fee: fee.value, status: simulation.status, debitsAndCredits: simulation.assetChanges,
    programs: simulation.invokedCode, warnings: simulation.warnings, unknowns: simulation.unknowns,
  }
}

export async function prepareSolanaTransferReport(tx: Request, owner: string, endpoint: string) {
  const start = inspect(tx, owner)
  if (start.certified) throw new Error('Expected a native SOL transfer')
  await checkCluster(endpoint)
  return (await reviewEffects(tx, owner, endpoint, start.bytes)).report
}

// The browser and Desktop reviewed these exact effects before the device
// operation. Only time and slot may advance on the repeat simulation.
function assertPreparedReport(prepared: ClearSignReport, current: ClearSignReport) {
  const { stateReference: a, ...first } = prepared.simulation
  const { stateReference: b, ...second } = current.simulation
  if (prepared.transactionFingerprint !== current.transactionFingerprint || current.protectionLevel !== 'P3' ||
      Number(b.blockOrSlot) < Number(a.blockOrSlot) || !isDeepStrictEqual(first, second)) {
    throw new Error('The approved SOL transfer or fee changed. Review the transfer again.')
  }
}

export async function signSolanaTwoStep(input: TwoStepInput) {
  const { wallet, owner, endpoint, checkSession, reviewFinal, refreshEvidence } = input
  const original = structuredClone(input.unsignedTx)
  const start = inspect(original, owner)
  if (start.certified !== !!refreshEvidence) throw new Error('Missing or unexpected Solana proof refresh')
  checkSession()
  const derived = await wallet.solanaGetAddress({ addressNList: [...original.addressNList], showDisplay: false })
  if ((typeof derived === 'string' ? derived : derived?.address) !== owner) throw new Error('Solana signing account changed')
  await checkCluster(endpoint)
  const { slot: reviewedSlot, report: originalReport, ...initialEffects } = await reviewEffects(original, owner, endpoint, start.bytes)
  if (input.preparedReport) assertPreparedReport(input.preparedReport, originalReport)
  checkSession()

  // A transport timeout can win a race with an outstanding RPC request.
  // A late reply may never start a new proof request or record an approval.
  let active = true
  const checkReview = () => {
    if (!active) throw new Error('Solana review ended')
    checkSession()
  }
  let consumed = false
  let final: { wire: Uint8Array; bytes: Uint8Array; lifetime: SolanaLifetime } | undefined
  let result: { signature: Uint8Array }
  try {
    result = await wallet.solanaSignTxTwoStep(
      { ...structuredClone(original), rawTx: Buffer.from(start.bytes).toString('base64') },
      bs58.decode(MAINNET_GENESIS),
      async () => {
        if (consumed) throw new Error('Solana refresh was already requested')
        consumed = true
        checkReview()
        const lifetime = await freshLifetime(endpoint, reviewedSlot)
        checkReview()
        if (lifetime.blockhash === start.blockhash) throw new Error('Solana RPC did not provide a newer blockhash')
        const candidate = replaceSolanaBlockhash(start.wire, bs58.decode(lifetime.blockhash))
        if (!candidate) throw new Error('Solana transaction is not refreshable')
        const rawTx = Buffer.from(candidate).toString('base64')
        const refreshed: Request = { ...original, rawTx }
        if (refreshEvidence) {
          const proof = await refreshEvidence(rawTx)
          checkReview()
          // Only the transaction-bound LUT signature may change. The firmware
          // re-verifies it over the new message before the physical hold.
          if (!isDeepStrictEqual(proof.schema, original.schema) || proof.certificate !== original.certificate ||
              !isDeepStrictEqual(proof.lutProof?.accounts, original.lutProof?.accounts) ||
              proof.lutProof?.signerKeyId !== original.lutProof?.signerKeyId ||
              (original.lutProof && original.lutProof.signature === proof.lutProof?.signature)) {
            throw new Error('Solana proof identity or lookup accounts changed during review')
          }
          if (proof.lutProof) refreshed.lutProof = structuredClone(proof.lutProof)
        }
        const next = inspect(refreshed, owner)
        const { slot, report, ...effects } = await reviewEffects(refreshed, owner, endpoint, next.bytes)
        if (slot < lifetime.minContextSlot || !isDeepStrictEqual(initialEffects, effects)) throw new Error('Solana transaction effects or fee changed during review')
        checkReview()
        await verifySolanaLifetime(endpoint, lifetime)
        checkReview()
        await reviewFinal(structuredClone(refreshed), report)
        checkReview()
        final = { wire: next.wire, bytes: next.bytes, lifetime }
        return { ...structuredClone(refreshed), rawTx: Buffer.from(next.bytes).toString('base64') }
      },
    )
  } finally {
    active = false
  }
  if (!final || !(result?.signature instanceof Uint8Array) || result.signature.length !== 64) {
    throw new Error('Missing Solana refresh or signature')
  }
  const signature = Uint8Array.from(result.signature)
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(start.signer).toString('base64url') }, format: 'jwk' })
  if (!verify(null, final.bytes, key, signature)) throw new Error('Invalid signature on refreshed Solana message')
  checkSession()
  final.wire.set(signature, 1)
  return { signature, serializedTx: Buffer.from(final.wire).toString('base64'), lifetime: final.lifetime }
}
