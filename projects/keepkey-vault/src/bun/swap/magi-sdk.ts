import { MAGI_GATEWAY, magiRead, magiAccount } from './magi-gateway'
import { createGatewayMagiLedger, type MagiHiveAsset } from './magi-ledger'
import type { HiveOpTuple } from '../txbuilder/hive-ops'
import type { HiveRcReader, MagiSdk } from './magi'

export async function liquidHiveBalance(username: string, asset: MagiHiveAsset): Promise<bigint> {
  const account = (await magiRead('/hive/account-info/' + magiAccount(username))).account
  const value = asset === 'HIVE' ? account?.balance : account?.hbd_balance
  const parsed = typeof value === 'string' ? /^(\d+)\.(\d{3}) (HIVE|HBD)$/.exec(value) : null
  if (!parsed || parsed[3] !== asset || account.name !== username) throw new Error('Unverified Hive balance')
  return BigInt(parsed[1]) * 1000n + BigInt(parsed[2])
}

export const hiveRcReader: HiveRcReader = {
  async currentMana(username) {
    const data = await magiRead('/hive/rc/' + magiAccount(username))
    if (data.account !== username || !/^-?\d+$/.test(data.currentMana) || !/^\d+$/.test(data.maxRc)) throw new Error('Unverified Hive resource credits')
    return { current: BigInt(data.currentMana), max: BigInt(data.maxRc) }
  },
}

export async function loadMagiLedger() { return createGatewayMagiLedger() }

/** Override every SDK network provider. The built-in Hive provider and Magi
 * defaults make direct third-party requests and must never be selected. */
export async function loadMagiSdk(): Promise<{ sdk: MagiSdk }> {
  const m = await import('@vsc.eco/crosschain-sdk')
  const core = await import('@vsc.eco/crosschain-core')
  const base = MAGI_GATEWAY + '/magi'
  const config = {
    ...m.MAINNET_CONFIG, referral: null, gqlUrl: base, gqlUrls: [base],
    indexerUrl: base + '/indexer', mappingBotUrl: base + '/btc-mapping',
  }
  const client = m.createMagi({
    config, pools: m.createDefaultPoolProvider(undefined, config.indexerUrl),
    balances: { getBalance: async (name, asset) => {
      if (asset !== 'HIVE' && asset !== 'HBD') throw new Error('Unexpected Hive asset')
      return liquidHiveBalance(name, asset)
    } },
  })
  return { sdk: {
    buildQuickSwap: input => client.buildQuickSwap(input as any) as any,
    coinAmount: (decimal, asset) => m.CoinAmount.fromDecimal(decimal, asset),
    getLiquidBalance: liquidHiveBalance,
    checkSwapRc: (username, swapOp) => m.checkSwapRc(client.config, { username, call: m.simCallFromSwapOp(swapOp) }) as any,
    requiredRc: (swapOp) => BigInt(m.simCallFromSwapOp(swapOp).rc_limit || 10_000),
    withSwapOpRcLimit: (swapOp, rcLimit) => core.withSwapOpRcLimit(swapOp, rcLimit) as unknown as HiveOpTuple,
    getBtcDepositAddress: req => client.getBtcDepositAddress(req),
  } }
}
