import { expect, test } from 'bun:test'
import { deviceAddress, publicKeyScriptType } from '../src/bun/wallet-result'
import { LoadDeviceRequest } from '../src/bun/schemas'

test('only nonempty device address results may reach account storage', () => {
  expect(deviceAddress('fixture')).toBe('fixture')
  expect(deviceAddress({ address: 'fixture' })).toBe('fixture')
  for (const value of [null, undefined, true, 1, {}, '', '   ', { address: [] }, { address: { address: 'nested' } }]) {
    expect(() => deviceAddress(value)).toThrow('no address')
  }
})

test('account keys retain their script family, including standard xpub for multisig', () => {
  expect(publicKeyScriptType()).toBeUndefined()
  for (const type of ['p2pkh', 'p2wpkh', 'p2sh-p2wpkh', 'p2tr', 'cashaddr']) {
    expect(publicKeyScriptType(type)).toBe(type)
  }
  for (const type of ['p2wsh', 'p2sh-p2wsh']) expect(publicKeyScriptType(type)).toBe('p2pkh')
  expect(() => publicKeyScriptType('unsupported')).toThrow('Unsupported')
})

test('reject malformed load parameters before calling the device', () => {
  for (const request of [{}, { mnemonic: '' }, { mnemonic: [] }, { mnemonic: 'fixture', skipChecksum: 'false' }]) {
    expect(LoadDeviceRequest.safeParse(request).success).toBe(false)
  }
  const valid = { mnemonic: 'fixture', passphrase: false, skipChecksum: false }
  expect(LoadDeviceRequest.parse(valid)).toEqual(valid)
})
