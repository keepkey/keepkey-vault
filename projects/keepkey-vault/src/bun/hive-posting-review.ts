import { hiveRolePath } from '../shared/chains'
import { isValidHiveAccountName, isValidHivePublicKey, type HiveAccountAuthorities } from '../shared/hive-onboarding'
import type { SigningRequestInfo } from '../shared/types'
import { lookupHiveAccount } from './hive-chain'
import {
  PostingAuthorityError, planPostingAuthority, parseSignedAccountUpdate,
  assertSignedMatchesPlan, signedAccountUpdateJson, type DeviceRoleKeys,
} from './hive-posting-authority'
import { exactHiveHeader, HIVE_MAINNET_CHAIN_ID } from './txbuilder/hive-ops'
import { assembleSignedHiveTx, broadcastSignedHiveTx, hiveTxId } from './txbuilder/hive-broadcast'
import { magiRead } from './swap/magi-gateway'

export const HIVE_GATEWAY_ORIGIN = 'https://api.keepkey.info'

function validatePosting(chain: HiveAccountAuthorities | null, account: string) {
  if (!chain || chain.name !== account) throw new PostingAuthorityError(404, 'Hive account not found')
  const p = chain.posting
  const validWeight = (n: number) => Number.isSafeInteger(n) && n > 0
  if (!p || !validWeight(p.weight_threshold) || !p.key_auths.length && !p.account_auths.length ||
      p.account_auths.some(([name, weight]) => !isValidHiveAccountName(name) || !validWeight(weight)) ||
      p.key_auths.some(([key, weight]) => !isValidHivePublicKey(key) || !validWeight(weight))) {
    throw new PostingAuthorityError(502, 'Incomplete Hive posting authority')
  }
  // The current device emits empty account metadata. Do not approve losing a profile.
  if (chain.json_metadata !== '') throw new PostingAuthorityError(409, 'This account update cannot preserve the existing Hive profile')
  return chain
}

export async function prepareHiveRevocation(id: string, account: string, wallet: any, assertCurrent: () => void) {
  if (!isValidHiveAccountName(account)) throw new PostingAuthorityError(400, 'Invalid Hive account name')
  if (typeof wallet.hiveSignAccountUpdate !== 'function' || typeof wallet.hiveGetPublicKey !== 'function') {
    throw new PostingAuthorityError(501, 'This KeepKey cannot sign Hive account updates')
  }
  const device = {} as DeviceRoleKeys
  for (const role of ['owner', 'active', 'posting', 'memo'] as const) {
    assertCurrent()
    const result = await wallet.hiveGetPublicKey({ addressNList: hiveRolePath(role, 0), showDisplay: false })
    if (!isValidHivePublicKey(result?.publicKey)) throw new PostingAuthorityError(502, 'Invalid Hive device key')
    device[role] = result.publicKey
  }
  const read = async () => {
    assertCurrent()
    const chain = await lookupHiveAccount(account, HIVE_GATEWAY_ORIGIN)
    assertCurrent()
    // This is an unsigned preview only. The caller cannot authorize removals.
    return planPostingAuthority({
      chain: validatePosting(chain, account), device, postingKey: device.posting,
      change: 'revoke',
    })
  }
  const plan = await read()
  const review: NonNullable<SigningRequestInfo['hivePostingReview']> = {
    account, postingKey: device.posting, previousThreshold: plan.before.weight_threshold,
    droppedApps: [...plan.droppedApps],
    droppedKeys: plan.before.key_auths.map(([key]) => key).filter(key => key !== device.posting),
  }
  const unchanged = async () => {
    const current = await read()
    if (JSON.stringify(current) !== JSON.stringify(plan)) throw new PostingAuthorityError(409, 'Hive posting access changed. Review it again.')
  }
  let consumed = false
  return {
    review,
    async execute(approved: SigningRequestInfo, prompt: (fn: () => Promise<any>) => Promise<any>) {
      if (consumed || approved.id !== id || approved.method !== '/hive/posting-authority' ||
          approved.hivePostingReview !== review) throw new PostingAuthorityError(403, 'Missing local posting review')
      consumed = true
      await unchanged()
      const raw = await magiRead('/hive/tx-params')
      const header = exactHiveHeader({
        ref_block_num: raw.refBlockNum, ref_block_prefix: raw.refBlockPrefix,
        expiration: raw.expirationUnix, chain_id: raw.chainId,
      })
      if (!header || raw.chainId !== HIVE_MAINNET_CHAIN_ID) throw new PostingAuthorityError(502, 'Invalid Hive mainnet header')
      assertCurrent()
      const signed = await prompt(() => {
        assertCurrent()
        return wallet.hiveSignAccountUpdate({
          addressNList: hiveRolePath('owner', 0), chainId: header.chainId,
          refBlockNum: header.refBlockNum, refBlockPrefix: header.refBlockPrefix, expiration: header.expirationUnix,
          account, newOwnerKey: device.owner, newActiveKey: device.active, newPostingKey: device.posting, newMemoKey: device.memo,
        })
      })
      assertCurrent()
      if (!signed?.signature || !signed?.serializedTx) throw new PostingAuthorityError(502, 'Device returned no signed account update')
      const bytes = Uint8Array.from(signed.serializedTx)
      const tx = parseSignedAccountUpdate(bytes)
      assertSignedMatchesPlan(tx, plan, device)
      if (tx.refBlockNum !== header.refBlockNum || tx.refBlockPrefix !== header.refBlockPrefix ||
          tx.expirationUnix !== header.expirationUnix) throw new PostingAuthorityError(502, 'Device signed a different Hive header')
      await unchanged()
      if (header.expirationUnix <= Date.now() / 1000) throw new PostingAuthorityError(409, 'The Hive update expired. Review it again.')
      const signedTx = assembleSignedHiveTx({ header, operations: [signedAccountUpdateJson(tx)], signature: signed.signature })
      const { txid } = await broadcastSignedHiveTx(signedTx, hiveTxId(bytes))
      // A gateway acceptance is not evidence of a completed revocation.
      const current = await read().catch(() => null)
      const confirmed = !!current && JSON.stringify(current.before) === JSON.stringify(plan.after)
      return { txid, ...plan, confirmed }
    },
  }
}
