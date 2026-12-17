import {expect,test} from 'bun:test'
import {readEvmConfirmationRows} from '../src/bun/evm-confirmation-watch'
const txid='0x'+'1'.repeat(64)
test('pending confirmation tracking uses only receipt/head RPC and preserves confirmation targets',async()=>{
 const calls:string[]=[]
 const rows=await readEvmConfirmationRows({id:'ethereum',symbol:'ETH'},[txid,txid],async(method)=>{
  calls.push(method)
  return method==='eth_blockNumber'?'0x70':{transactionHash:txid,status:'0x1',blockNumber:'0x65'}
 })
 expect(calls).toEqual(['eth_blockNumber','eth_getTransactionReceipt'])
 expect(rows[0]).toMatchObject({txid,confirmations:12,blockHeight:101})
})
test('unmined and malformed receipts cannot be reported as confirmed',async()=>{
 expect(await readEvmConfirmationRows({id:'ethereum',symbol:'ETH'},[txid],async(method)=>method==='eth_blockNumber'?'0x70':null)).toEqual([])
 await expect(readEvmConfirmationRows({id:'ethereum',symbol:'ETH'},[txid],async(method)=>method==='eth_blockNumber'?'0x70':{})).rejects.toThrow('Invalid')
})

for (const chain of [{ id: 'base', symbol: 'ETH' }, { id: 'bsc', symbol: 'BNB' }]) {
  test(chain.id + ' binds the receipt to the signed account even if another owner is now selected', async () => {
    const original = '0x' + 'ca'.repeat(20)
    const other = '0x' + 'ab'.repeat(20)
    const receipt = { transactionHash: txid, from: original, blockNumber: '0x40', status: '0x1' }
    const scan = (override: Record<string, unknown>) => readEvmConfirmationRows(chain, [txid],
      async method => method === 'eth_blockNumber' ? '0x43' : { ...receipt, ...override }, new Map([[txid, original]]))
    expect(await scan({ from: other })).toEqual([])
    expect(await scan({ from: undefined })).toEqual([])
    expect(await scan({ transactionHash: undefined })).toEqual([])
    expect(await scan({ transactionHash: '0x' + 'ef'.repeat(32) })).toEqual([])
    expect(await scan({ blockNumber: '0x44' })).toEqual([])
    expect(await scan({ status: 'pending' })).toEqual([])
    expect((await scan({ from: original.toUpperCase() }))[0]).toMatchObject({ from: original, txid, confirmations: 4, status: 'broadcast' })
    expect((await scan({ status: '0x0' }))[0]).toMatchObject({ from: original, txid, status: 'failed' })
  })
}
