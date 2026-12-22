import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'

import { CAPABILITY_UNVERIFIED_TX_CONFIRM } from '../src/shared/unverified-tx'
import { NEAR_SWAP_ORDER_CAPABILITY, NEAR_SWAP_MATCHED_CAPABILITY } from '../src/shared/near-swap-order'
import { certifiedSolanaLutMax, supportsGuardedSolanaSchema } from '../src/bun/solana-certified-policy'

// Load from the standalone workspace too. Vault's file override can mask
// stale generated bindings in HDWallet's own node_modules.
const require = createRequire(import.meta.url)
const project = resolve(import.meta.dir, '..')
const hdwalletManifest = resolve(project, '../../modules/hdwallet/packages/hdwallet-keepkey/package.json')

const consumers = {
  vault: require,
  'hdwallet-keepkey': createRequire(hdwalletManifest),
}

// Features with capabilities = [1, 26, 27]: field 30, packed, as firmware sends it.
const FEATURES_WITH_CAPABILITIES = new Uint8Array([0xf2, 0x01, 0x03, 1, 26, 27])

test('fresh installs lock every SDK protocol dependency to the reviewed local file override', () => {
  const manifest = JSON.parse(readFileSync(resolve(project, 'package.json'), 'utf8'))
  const protocol = '@keepkey/device-protocol'
  const fileSpec = manifest.overrides[protocol] as string
  expect(fileSpec.startsWith('file:')).toBe(true)
  expect(manifest.dependencies[protocol]).toBe(fileSpec)
  const moduleManifest = JSON.parse(readFileSync(resolve(project, fileSpec.slice(5), 'package.json'), 'utf8'))
  const expected = `${moduleManifest.name}@${fileSpec}`
  const parsed = ts.parseConfigFileTextToJson('bun.lock', readFileSync(resolve(project, 'bun.lock'), 'utf8'))
  expect(parsed.error).toBeUndefined()
  type Entry = [string, { dependencies?: Record<string, string> }?, ...unknown[]]
  const lock = parsed.config as { overrides: Record<string, string>; packages: Record<string, Entry> }
  expect(lock.overrides[protocol]).toBe(fileSpec)
  expect(lock.packages[protocol]?.[0]).toBe(expected)
  const sdk = '@keepkey/hdwallet-keepkey'
  const source = JSON.parse(readFileSync(hdwalletManifest, 'utf8')).dependencies[protocol]
  const sdkEntries = Object.entries(lock.packages).filter(([name]) => name === sdk || name.endsWith(`/${sdk}`))
  expect(sdkEntries.length).toBeGreaterThan(0)
  // Each adapter records the Git pin in its metadata, but Bun must resolve
  // its actual runtime package through the reviewed local override.
  for (const [name, entry] of sdkEntries) {
    expect(entry[1]?.dependencies?.[protocol]).toBe(source)
    expect(lock.packages[`${name}/${protocol}`]?.[0]).toBe(expected)
  }
})

test('standalone and Desktop installs use the same generated protocol files', () => {
  const reference = resolve(project, '../../modules/device-protocol/lib')
  const files = (dir: string) => readdirSync(dir).filter(f => /(?:_pb\.(?:js|d\.ts)|^proto\.json)$/.test(f)).sort()
  const names = files(reference)
  expect(names).toContain('proto.json')
  for (const req of Object.values(consumers)) {
    const dir = dirname(req.resolve('@keepkey/device-protocol/lib/messages_pb'))
    expect(files(dir)).toEqual(names)
    const changed = names.filter(f => !readFileSync(resolve(reference, f)).equals(readFileSync(resolve(dir, f))))
    expect(changed).toEqual([])
  }
})

describe.each(Object.entries(consumers))('device-protocol seen by %s', (_name, req) => {
  test('the pinned 7.17 bindings match Desktop review capabilities and message IDs', () => {
    const { Features, MessageType } = req('@keepkey/device-protocol/lib/messages_pb')
    expect(Features.Capability).toMatchObject({
      CAPABILITY_UNVERIFIED_TX_CONFIRM,
      CAPABILITY_SOLANA_TWO_STEP_SIGNING: 36,
      CAPABILITY_NEAR_SWAP_ORDER: NEAR_SWAP_ORDER_CAPABILITY,
      CAPABILITY_NEAR_SWAP_MATCHED: NEAR_SWAP_MATCHED_CAPABILITY,
      CAPABILITY_DIGIDOLLAR_ADDRESS: 40,
      CAPABILITY_DIGIDOLLAR_TRANSFER: 41,
    })
    expect(MessageType).toMatchObject({
      MESSAGETYPE_SOLANAREVIEWSTART: 758,
      MESSAGETYPE_SOLANAREFRESHREQUEST: 759,
      MESSAGETYPE_SOLANAREVIEWFINISH: 760,
      MESSAGETYPE_NEARSWAPORDER: 1714,
    })
    // A staging branch once assigned the RC22 warning bit to larger lookup proofs.
    const capabilities = [Features.Capability.CAPABILITY_UNVERIFIED_TX_CONFIRM]
    expect(certifiedSolanaLutMax(capabilities)).toBe(8)
    expect(supportsGuardedSolanaSchema(capabilities)).toBe(false)
  })

  test('GetAddress keeps the new optional field off the wire unless explicitly requested', () => {
    const { GetAddress } = req('@keepkey/device-protocol/lib/messages_pb')
    const request = new GetAddress()
    expect(request.hasDigidollar()).toBe(false)
    expect(Array.from(request.serializeBinary())).toEqual([])
    request.setDigidollar(true)
    expect(Array.from(request.serializeBinary())).toEqual([0x30, 0x01]) // bool, field 6
  })

  test('decodes Features.capabilities', () => {
    const { Features } = req('@keepkey/device-protocol/lib/messages_pb')
    const features = Features.deserializeBinary(FEATURES_WITH_CAPABILITIES)
    expect(typeof features.getCapabilitiesList).toBe('function')
    expect(features.getCapabilitiesList()).toEqual([1, 26, 27])
  })

  test('has ZcashTransparentOutput.is_tex', () => {
    const { ZcashTransparentOutput } = req('@keepkey/device-protocol/lib/messages-zcash_pb')
    expect(typeof ZcashTransparentOutput.prototype.setIsTex).toBe('function')
  })
})
