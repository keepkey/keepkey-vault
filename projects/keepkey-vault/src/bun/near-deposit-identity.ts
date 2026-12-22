import { validateAddress } from '../shared/address-validation'
import type { ChainDef } from '../shared/chains'
import { nearNetwork, sameNearDeposit, type NearDepositIdentity } from '../shared/near-deposit'
import { signedOneClickDeposit } from './one-click-signature'
import { nearIntentsSaysUnknownAddress, swapDepositAddressFromTx } from './swap-parsing'

// Reviewed origin namespaces from https://1click.chaindefuser.com/v0/tokens.
// Only infer the network. Never infer identity from an address prefix, token
// symbol, unsigned chainDepositAddresses, or Pioneer metadata.
export function oneClickOrigin(asset: string): string | undefined {
  const omft = /^nep141:(eth|arb|base|gnosis)(?:-0x[a-f0-9]{40})?\.omft\.near$/.exec(asset)
  if (omft) return omft[1]
  const omdep = /^nep141:(avax|bnb|pol|base)(?:-0x[a-f0-9]{40})?\.omdep\.near$/.exec(asset)
  if (omdep) return omdep[1] === 'bnb' ? 'bsc' : omdep[1]
  const native = /^nep141:(btc|bch|ltc|doge|zec|dash|xrp)\.omft\.near$/.exec(asset)
  if (native) return native[1]
  const other = /^nep141:(sol|tron)(?:-[a-f0-9]{40})?\.omft\.near$/.exec(asset)
  if (other) return other[1]
  const omni = /^nep245:v2_1\.omni\.hot\.tg:(10|56|137|43114)_[1-9A-HJ-NP-Za-km-z]{20,28}$/.exec(asset)
  if (omni) return nearNetwork('eip155:' + omni[1])
  if (asset === '1cs_v1:btc:native:coin') return 'btc'
  if (/^1cs_v1:base:erc20:0x[a-fA-F0-9]{40}$/.test(asset)) return 'base'
  if (/^1cs_v1:bsc:bep20:0x[a-fA-F0-9]{40}$/.test(asset)) return 'bsc'
  if (/^1cs_v1:sol:spl:[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(asset)
    || /^nep141:sol-0x[a-f0-9]{40}\.omdep\.near$/.test(asset)) return 'sol'
}

export function depositVerdict(proof: ReturnType<typeof signedOneClickDeposit>,
  address: string, network: string): NearDepositIdentity['verdict'] {
  const source = nearNetwork(network)
  if (!proof || !source) return 'unverified'
  const origin = oneClickOrigin(proof.originAsset)
  if (!origin) return 'unverified'
  return origin === source && sameNearDeposit(network, proof.address, address) ? 'verified' : 'mismatch'
}

/** Keep the provider record inside Bun for existing refund/payout checks.
 * Only identity crosses the address-check RPC. An outage is never a negative. */
export async function readNearDeposit(address: string, caip: string) {
  const network = caip.split('/')[0]
  const identity: NearDepositIdentity = { address, network, verdict: 'unverified' }
  let status: any
  let httpStatus: number | undefined
  let failure: unknown
  try {
    const response = await fetch(
      'https://1click.chaindefuser.com/v0/status?depositAddress=' + encodeURIComponent(address),
      { signal: AbortSignal.timeout(8000), redirect: 'error', credentials: 'omit', cache: 'no-store' },
    )
    httpStatus = response.status
    const body = await response.json() as any
    if (response.ok && body && typeof body === 'object' && !Array.isArray(body)) {
      status = body
      identity.verdict = depositVerdict(signedOneClickDeposit(body.quoteResponse), address, network)
    } else if (nearIntentsSaysUnknownAddress(httpStatus, body, { address, network })) {
      status = null
      identity.verdict = 'not-found'
    }
  } catch (error) {
    if (!httpStatus) failure = error
  }
  return { identity, status, httpStatus, failure }
}

/** The actual payment can differ from a quote's advertised deposit. Only
 * recognize canonical transfers on the selected source network. */
export async function readNearEvmDeposit(tx: { to?: string; data?: string; value?: string; chainId?: number },
  caip: string, network: string) {
  const address = swapDepositAddressFromTx(tx, caip)
  if (!address) return
  if (network !== caip.split('/')[0] || network !== 'eip155:' + Number(tx.chainId)) {
    const identity: NearDepositIdentity = { address, network, verdict: 'mismatch' }
    return { identity, status: undefined }
  }
  return readNearDeposit(address, network)
}

/** Send is opt-in. Only the recipient address is sent to 1Click. */
export async function checkNearDepositAddress(chain: ChainDef | undefined, address: string): Promise<NearDepositIdentity> {
  if (!chain || !nearNetwork(chain.networkId) || typeof address !== 'string' || address !== address.trim()
    || address.length > 160 || !validateAddress(address, chain).valid) {
    throw new Error('Unsupported network or invalid deposit address')
  }
  return (await readNearDeposit(address, chain.networkId)).identity
}
