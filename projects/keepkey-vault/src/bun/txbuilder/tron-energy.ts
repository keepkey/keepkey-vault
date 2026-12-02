import { balanceErrorMessage } from '../../shared/send-balance-errors'

/** Bytes of bandwidth a signed one-contract tx uses: the serialized Transaction
 * (raw_data and one 65-byte signature, each with its tag and length) plus the
 * 64-byte result slot java-tron adds per contract. */
export function tronTxBandwidthBytes(rawDataHex: string): number {
  const rawLen = rawDataHex.length / 2
  let varintLen = 1
  for (let n = rawLen; n >= 0x80; n >>>= 7) varintLen++
  return 1 + varintLen + rawLen + 1 + 1 + 65 + 64
}

/** The most TRX a TRC-20 transfer can burn. Energy the account lacks is paid in
 * TRX, up to fee_limit; with no simulation the whole fee_limit counts. Bandwidth
 * is paid in TRX for the whole tx when neither staked nor free bandwidth alone
 * covers it (java-tron does not add the two together). */
export function tronTrc20BurnSun(input: {
  estimate?: { used: number; priceSun: number }
  feeLimitSun: number
  txBytes: number
  bytePriceSun: number
  /** getaccountresource response. */
  resources: any
}): bigint {
  const n = (v: unknown) => Number(v) || 0
  const r = input.resources ?? {}
  let energySun = input.feeLimitSun
  if (input.estimate) {
    const energyAvailable = Math.max(0, n(r.EnergyLimit) - n(r.EnergyUsed))
    // USDT's dynamic-energy penalty moves every maintenance cycle: the simulated
    // energy is an estimate, so ask for 20% more (integer math, no float drift).
    const energyShort = Math.max(0, Math.ceil(input.estimate.used * 6 / 5) - energyAvailable)
    energySun = Math.min(energyShort * input.estimate.priceSun, input.feeLimitSun)
  }
  const staked = n(r.NetLimit) - n(r.NetUsed)
  const free = n(r.freeNetLimit) - n(r.freeNetUsed)
  let bandwidthSun = 0
  if (staked < input.txBytes && free < input.txBytes) {
    if (!(input.bytePriceSun > 0)) throw new Error('Cannot verify TRX balance for the bandwidth fee: no transaction fee price from the chain')
    bandwidthSun = input.txBytes * input.bytePriceSun
  }
  return BigInt(Math.ceil(energySun)) + BigInt(bandwidthSun)
}

/** Refuse a transfer whose possible burn exceeds the TRX balance: on chain it
 * would run out of energy, revert, and still burn what the account had. */
export function assertTronFeeAffordable(burnSun: bigint, balanceSun: bigint): void {
  if (burnSun > balanceSun) {
    throw new Error(balanceErrorMessage('gas', { symbol: 'TRX', have: Number(balanceSun) / 1e6, need: Number(burnSun) / 1e6 }))
  }
}
