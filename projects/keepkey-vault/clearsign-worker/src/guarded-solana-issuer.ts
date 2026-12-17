import { GUARDED_SOLANA_ISSUER } from '../../src/shared/flags'
import { CLEARSIGN_SCOPE_SOLANA, inspectAlphaCertificate, PRODUCTION_ROOT_PUBLIC_KEY } from '../../src/bun/clearsign-alpha-ceremony'
import { EXTENDED_CERTIFIED_SOLANA_LUT_MAX } from '../../src/bun/solana-certified-policy'
import {
  PRODUCTION_SOLANA_DELEGATE_PUBLIC_KEY, PUMP_SWAP_SELL_KEY, verifyPumpSwapSellApproval,
} from '../../src/bun/solana-pump-swap-approval'
import { resolveCanonicalLutAccounts } from '../../src/bun/solana-lut-resolver'
import { parseSolanaMessage, parseSolanaTx, solanaMessageSlice } from '../../src/bun/solana-tx'
import { issueReviewedPumpSwapSellProof } from './solana-pump-swap'
import { createResilientSolanaAltFetcher, type SolanaRpcConfig } from './solana-rpc'

interface Env extends SolanaRpcConfig {
  CLEARSIGN_PUMP_SWAP_SELL_REVIEW_SIGNATURE?: string
  CLEARSIGN_SOLANA_CERTIFICATE_HEX?: string
  CLEARSIGN_SOLANA_DELEGATE_PRIVATE_KEY?: string
}

const deny = (status: number, error: string) => Response.json({
  classification: status === 503 ? 'UNAVAILABLE' : 'OPAQUE', error,
}, { status, headers: { 'cache-control': 'no-store' } })

/** Private issuer binding. The public catalog Worker holds no delegate key. */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!GUARDED_SOLANA_ISSUER) return deny(503, 'guarded Solana issuer is disabled')
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/v1/solana/certify') {
      return deny(404, 'not found')
    }
    if (!env.CLEARSIGN_SOLANA_CERTIFICATE_HEX || !env.CLEARSIGN_SOLANA_DELEGATE_PRIVATE_KEY ||
      !verifyPumpSwapSellApproval(PRODUCTION_ROOT_PUBLIC_KEY, PRODUCTION_SOLANA_DELEGATE_PUBLIC_KEY,
        env.CLEARSIGN_PUMP_SWAP_SELL_REVIEW_SIGNATURE)) {
      return deny(503, 'guarded Solana issuer is pending root approval or provisioning')
    }

    let body: { rawTx?: string; catalogKey?: string; guardedSchema?: boolean; maxLutAccounts?: number }
    let messageBytes: Uint8Array
    let message: ReturnType<typeof parseSolanaMessage>
    try {
      const text = await request.text()
      if (text.length > 4_096) return deny(413, 'request too large')
      body = JSON.parse(text)
      if (body?.catalogKey !== PUMP_SWAP_SELL_KEY || body?.guardedSchema !== true ||
        body.maxLutAccounts !== EXTENDED_CERTIFIED_SOLANA_LUT_MAX) {
        return deny(422, 'only an explicitly requested guarded PumpSwap sale is eligible')
      }
      if (typeof body.rawTx !== 'string' || body.rawTx.length > 1_644) {
        return deny(422, 'invalid Solana transaction size')
      }
      const tx = Buffer.from(body.rawTx, 'base64')
      if (tx.toString('base64') !== body.rawTx) return deny(422, 'invalid Solana transaction encoding')
      messageBytes = solanaMessageSlice(tx, parseSolanaTx(tx))
      message = parseSolanaMessage(messageBytes)
    } catch {
      return deny(422, 'malformed Solana transaction')
    }
    if (message.version !== 'v0' || !message.altEntries.length) return deny(422, 'guarded sale requires certified lookup accounts')

    try {
      const certificate = env.CLEARSIGN_SOLANA_CERTIFICATE_HEX.replace(/^0x/i, '').toLowerCase()
      const cert = inspectAlphaCertificate(certificate, undefined, PRODUCTION_ROOT_PUBLIC_KEY)
      if (cert.chainId !== CLEARSIGN_SCOPE_SOLANA || cert.delegatePublicKey !== PRODUCTION_SOLANA_DELEGATE_PUBLIC_KEY) {
        return deny(503, 'guarded Solana delegate is unprovisioned')
      }
      const resolution = await resolveCanonicalLutAccounts(message, createResilientSolanaAltFetcher(env),
        EXTENDED_CERTIFIED_SOLANA_LUT_MAX)
      const proof = await issueReviewedPumpSwapSellProof(env, messageBytes, resolution.accounts, {
        certificate, rootPublicKey: PRODUCTION_ROOT_PUBLIC_KEY, delegateKey: env.CLEARSIGN_SOLANA_DELEGATE_PRIVATE_KEY,
      })
      if ('error' in proof) return deny(422, proof.error!)
      return Response.json({
        catalogKey: PUMP_SWAP_SELL_KEY,
        success: true,
        classification: 'VERIFIED',
        schema: { payload: proof.schema.schemaPayload, signature: proof.schema.schemaSignature, signerKeyId: proof.schema.keyId },
        certificate,
        alias: proof.schema.alias,
        fingerprint: proof.schema.fingerprint,
        transactionShape: message.version,
        lookupTableCount: message.altEntries.length,
        lutProof: {
          accounts: resolution.accounts.map(account => account.toString('base64')),
          signature: proof.lutProof.lutSignature,
          signerKeyId: proof.lutProof.keyId,
        },
      }, { headers: { 'cache-control': 'no-store' } })
    } catch {
      return deny(503, 'guarded Solana proof could not be produced')
    }
  },
}
