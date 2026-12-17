import { decimalToBaseUnitsStrict } from '../../src/shared/max-send'

/** A local Cosmos builder response with the message fields used by the review. */
export function stakingBuild({ method, params }: { method: string; params: any }, delegator = 'cosmos1test') {
  const amount = decimalToBaseUnitsStrict(params.amount, 6).toString()
  return {
    fee: '0.005',
    unsignedTx: {
      chain_id: 'cosmoshub-4',
      tx: {
        memo: params.memo ?? '',
        fee: { amount: [{ denom: 'uatom', amount: '5000' }] },
        msg: [{
          type: method === 'buildDelegateTx' ? 'cosmos-sdk/MsgDelegate' : 'cosmos-sdk/MsgUndelegate',
          value: { delegator_address: delegator, validator_address: params.validatorAddress, amount: { denom: 'uatom', amount } },
        }],
      },
    },
  }
}
