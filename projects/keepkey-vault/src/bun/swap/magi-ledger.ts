import { magiAccount, magiRead } from './magi-gateway'
import type { HiveOpTuple } from '../txbuilder/hive-ops'

export type MagiHiveAsset = 'HIVE' | 'HBD'

/** Milli-units (3 decimals). */
export interface MagiBalance { hive: bigint; hbd: bigint; blockHeight?: number }

export interface MagiWithdrawal {
	id: string
	asset: MagiHiveAsset
	amount: bigint
	to: string
	status: string
	blockHeight?: number
}

/** Everything the swap flow needs from Magi's ledger. Swappable in tests. */
export interface MagiLedger {
	getBalance(username: string): Promise<MagiBalance>
	/** True once the deposit transfer with this Hive txid is in the ledger. */
	isDepositCredited(hiveTxId: string): Promise<boolean>
	listWithdrawals(username: string): Promise<MagiWithdrawal[]>
	buildWithdraw(params: { username: string; asset: MagiHiveAsset; amount: bigint }): HiveOpTuple
}

export const MAGI_NET_ID = 'vsc-mainnet'

/** "3.710" from 3710n. */
export function formatMilli(milli: bigint): string {
	const neg = milli < 0n
	const v = neg ? -milli : milli
	return `${neg ? '-' : ''}${v / 1000n}.${(v % 1000n).toString().padStart(3, '0')}`
}

function toMilli(v: unknown): bigint {
	if (typeof v === 'bigint') return v
	if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v)
	if (typeof v === 'string' && /^-?\d+$/.test(v)) return BigInt(v)
	// Some ledger rows may carry a decimal string ("0.087"); accept it too.
	if (typeof v === 'string' && /^\d+\.\d{1,3}$/.test(v)) {
		const [i, f] = v.split('.')
		return BigInt(i!) * 1000n + BigInt(f!.padEnd(3, '0'))
	}
	throw new Error('Invalid Magi balance')
}

/** The withdrawal op. Pure: the device clear-signs it via HiveSignOperations. */
export function buildMagiWithdrawOp(params: { username: string; asset: MagiHiveAsset; amount: bigint }): HiveOpTuple {
	if (!/^[a-z][a-z0-9.-]{2,15}$/.test(params.username)) throw new Error('Invalid Hive account name')
	if (params.amount <= 0n) throw new Error('Withdrawal amount must be greater than zero')
	const did = `hive:${params.username}`
	return ['custom_json', {
		required_auths: [params.username],
		required_posting_auths: [],
		id: 'vsc.withdraw',
		json: JSON.stringify({
			from: did,
			to: did,
			amount: formatMilli(params.amount),
			asset: params.asset.toLowerCase(),
			net_id: MAGI_NET_ID,
		}),
	}]
}

export function createGatewayMagiLedger(): MagiLedger {
  return {
    async getBalance(username) {
      const b = await magiRead('/magi/balance/' + magiAccount(username))
      if (b.account !== username || b.hive == null || b.hbd == null) throw new Error('Unverified Magi balance')
      return { hive: toMilli(b.hive), hbd: toMilli(b.hbd), blockHeight: b.blockHeight ?? undefined }
    },
    async isDepositCredited(id) {
      if (!/^[0-9a-f]{40}$/i.test(id)) throw new Error('Invalid Hive transaction id')
      const r = await magiRead('/magi/deposit/' + id.toLowerCase())
      return r.txid?.toLowerCase() === id.toLowerCase() && r.credited === true
    },
    async listWithdrawals(username) {
      const data = await magiRead('/magi/withdrawals/' + magiAccount(username))
      if (data.account !== username || !Array.isArray(data.withdrawals)) throw new Error('Invalid Magi withdrawal response')
      return data.withdrawals.map((r: any) => {
        const asset = String(r.asset).toUpperCase()
        if (asset !== 'HBD' && asset !== 'HIVE') throw new Error('Unknown withdrawal asset')
        return {
          id: String(r.id), asset, amount: toMilli(r.amount), to: String(r.to ?? ''),
          status: String(r.status ?? ''), blockHeight: r.block_height ?? undefined,
        }
      })
    },
    buildWithdraw: buildMagiWithdrawOp,
  }
}
