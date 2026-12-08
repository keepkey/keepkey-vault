import { describe, expect, test } from 'bun:test'
import { toTxBuildResponse, txBuildParams, validateTxBuildRequest } from '../src/bun/rest-tx-build'
import { CHAINS } from '../src/shared/chains'

const solana = CHAINS.find(c => c.id === 'solana')!
const caip = `${solana.networkId}/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`
const to = 'BbMwMQ7S3kg84x9RoitF1yHkEYu6wMgZRJiRwHqzirAS'

describe('tx/build Solana token', () => {
  test('keeps the mint all the way into the builder params', () => {
    const { chain, request } = validateTxBuildRequest({ caip, to, amount: '99' }, CHAINS)
    expect(txBuildParams(request, chain, { accounts: [] } as any)).toMatchObject({ chainId: 'solana', caip, amount: '99', isMax: false })
  })

  test('refuses max and native SOL (the extension builds that itself)', () => {
    expect(() => validateTxBuildRequest({ caip, to, isMax: true }, CHAINS)).toThrow(/token amount/)
    expect(() => validateTxBuildRequest({ caip: solana.caip, to, amount: '1' }, CHAINS)).toThrow(/cannot be sent/)
  })

  test('answers with the Solana sign body and the token, not SOL', () => {
    const built = { unsignedTx: { addressNList: solana.defaultPath, rawTx: 'AQ==' }, fee: '0.000005', token: { to, amount: '99', symbol: 'USDC' } }
    expect(toTxBuildResponse(solana, built as any)).toEqual({
      signRoute: '/solana/sign-transaction',
      signBody: { addressNList: solana.defaultPath, raw_tx: 'AQ==' },
      summary: { to, amount: '99', symbol: 'USDC', fee: '0.000005 SOL' },
    })
  })
})

describe('tx/build THORChain bank token', () => {
  const thor = CHAINS.find(c => c.id === 'thorchain')!
  const tcy = `${thor.networkId}/denom:tcy`
  const dest = 'thor1wy58774wagy4hkljz9mchhqtgk949zdwwe80d5'

  test('keeps the denom, and Maya tokens stay refused', () => {
    expect(validateTxBuildRequest({ caip: tcy, to: dest, amount: '1' }, CHAINS).request.tokenCaip).toBe(tcy)
    expect(() => validateTxBuildRequest({ caip: 'cosmos:mayachain-mainnet-v1/denom:maya', to: dest, amount: '1' }, CHAINS)).toThrow(/cannot be sent/)
  })

  test('summary names the token, not RUNE', () => {
    const unsignedTx = { signerAddress: dest, tx: { msg: [{ value: { to_address: dest, amount: [{ denom: 'tcy', amount: '100000000' }] } }], fee: {}, memo: '' } }
    expect(toTxBuildResponse(thor, { unsignedTx, fee: '0.02' } as any).summary).toMatchObject({ symbol: 'TCY', amount: '1' })
  })
})
