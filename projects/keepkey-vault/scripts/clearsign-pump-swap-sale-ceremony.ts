import { GUARDED_SOLANA_ISSUER } from '../src/shared/flags'
import { writeFile } from 'node:fs/promises'
import { utils } from 'ethers'
import {
  PRODUCTION_SOLANA_DELEGATE_PUBLIC_KEY, pumpSwapSellApprovalRequest, reviewedPumpSwapSellSchema, verifyPumpSwapSellApproval,
} from '../src/bun/solana-pump-swap-approval'
import { PRODUCTION_ROOT_PUBLIC_KEY } from '../src/bun/clearsign-alpha-ceremony'

const [command = 'review', outputPath] = process.argv.slice(2)
if (!['review', 'identify', 'sign'].includes(command) ||
  (command === 'sign' && !outputPath)) {
  throw new Error('Usage: review | identify | sign OUTPUT.json')
}

const request = pumpSwapSellApprovalRequest(PRODUCTION_SOLANA_DELEGATE_PUBLIC_KEY)
const review = {
  format: 'keepkey-guarded-solana-review-v1',
  payload: reviewedPumpSwapSellSchema().toString('hex'),
  rootPublicKey: PRODUCTION_ROOT_PUBLIC_KEY,
  ...request,
}
if (command === 'review') {
  console.log(JSON.stringify(review, null, 2))
  process.exit(0)
}

if (!GUARDED_SOLANA_ISSUER) throw new Error('Guarded Solana issuance is disabled in this build')
const { Keyring } = await import('@keepkey/hdwallet-core')
const { getDeviceList } = await import('usb')
const devices = getDeviceList().filter(device => device.deviceDescriptor.idVendor === 0x2b24)
if (devices.length !== 1) throw new Error(`Connect exactly one physical ClearSign signer (found ${devices.length})`)
const productId = devices[0].deviceDescriptor.idProduct
if (productId !== 1 && productId !== 2) throw new Error('ClearSign signer must be running normal firmware')
const keyring = new Keyring()
const adapter = productId === 2
  ? (await import('@keepkey/hdwallet-keepkey-nodewebusb')).NodeWebUSBKeepKeyAdapter.useKeyring(keyring)
  : (await import('@keepkey/hdwallet-keepkey-nodehid')).HIDKeepKeyAdapter.useKeyring(keyring)
const device = await adapter.getDevice()
const wallet = await adapter.pairRawDevice(device as never)
const path = [0x8000002c, 0x8000003c, 0x80000000, 0, 0]
let signingStarted = false
let restoreAdvancedMode = false
try {
  const features = await wallet.getFeatures()
  if (!features.initialized) throw new Error('ClearSign signer must already be initialized')
  if (features.passphraseProtection) throw new Error('Use the dedicated ClearSign signer without a passphrase')
  if (features.pinProtection && !features.pinCached) throw new Error('Unlock the ClearSign root in Vault before continuing')
  const signer = await wallet.ethGetAddress({ addressNList: path, showDisplay: false })
  const expected = utils.computeAddress(`0x${PRODUCTION_ROOT_PUBLIC_KEY}`)
  if (signer?.toLowerCase() !== expected.toLowerCase()) throw new Error('Connected device does not match the production ClearSign root')
  console.log(JSON.stringify({ ...review, rootAddress: expected }, null, 2))
  if (command === 'sign') {
    console.log('Compare the domain and message hashes with the reviewed request before approving on the device.')
    const { EthereumSignTypedHash, EthereumTypedDataSignature } = await import('@keepkey/device-protocol/lib/messages-ethereum_pb')
    const { MessageType } = await import('@keepkey/device-protocol/lib/messages_pb')
    const message = new EthereumSignTypedHash()
    message.setAddressNList(path)
    message.setDomainSeparatorHash(utils.arrayify(request.domainHash))
    message.setMessageHash(utils.arrayify(request.messageHash))
    signingStarted = true
    if (!features.policiesList?.some(policy => policy.policyName === 'AdvancedMode' && policy.enabled)) {
      await wallet.applyPolicy({ policyName: 'AdvancedMode', enabled: true })
      restoreAdvancedMode = true
    }
    // The Vault and adapter resolve separate protobuf packages with the same wire types.
    const wireMessage = message as unknown as Parameters<typeof wallet.transport.call>[1]
    const reply = await wallet.transport.call(MessageType.MESSAGETYPE_ETHEREUMSIGNTYPEDHASH, wireMessage, { msgTimeout: 120_000 })
    if (reply.message_enum !== MessageType.MESSAGETYPE_ETHEREUMTYPEDDATASIGNATURE) throw new Error('Unexpected device reply to route approval')
    const proto = reply.proto as unknown as InstanceType<typeof EthereumTypedDataSignature>
    const signature = Buffer.from(proto.getSignature_asU8()).toString('hex')
    if (!verifyPumpSwapSellApproval(PRODUCTION_ROOT_PUBLIC_KEY, PRODUCTION_SOLANA_DELEGATE_PUBLIC_KEY, signature)) {
      throw new Error('Device approval did not verify against the reviewed schema and expected signer')
    }
    await writeFile(outputPath, JSON.stringify({ ...review, rootAddress: expected, signature }, null, 2) + '\n', { flag: 'wx' })
    console.log(`Verified public approval written to ${outputPath}`)
  }
} finally {
  try {
    if (restoreAdvancedMode) await wallet.applyPolicy({ policyName: 'AdvancedMode', enabled: false })
  } finally {
    if (signingStarted) await wallet.clearSession().catch(() => {})
    await wallet.disconnect()
  }
}
