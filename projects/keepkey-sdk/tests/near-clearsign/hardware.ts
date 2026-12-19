/** Explicit, interactive USB review. Never run by the SDK device sweep. */
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { fromVault, historicalReview, preview } from './preview'
import { reviewWire } from './wire'
import { webUsbSession } from '../../../keepkey-vault/src/bun/webusb-recovery'

async function ask(prompt: string, timeoutMs: number): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout })
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  rl.on('SIGINT', () => abort.abort())
  rl.on('close', () => abort.abort())
  try {
    return (await rl.question(prompt, { signal: abort.signal })).trim()
  } catch (e) {
    if (abort.signal.aborted) return ''
    throw e
  } finally {
    clearTimeout(timer)
    rl.close()
  }
}

async function main() {
  if (process.argv[2] !== '--hardware' || !stdin.isTTY || !stdout.isTTY)
    throw new Error('Run npm run test:near-clearsign:hardware in an interactive terminal.')
  const sample = historicalReview()
  console.log(`
  NEAR 1Click   |   Verify the signed Zcash deposit   |   Screen test

  NEAR 1Click signed this ZEC deposit address in a public test order
  ${sample.deposit}
  Compare it with the KeepKey's NEAR 1CLICK screen after the summary.

  Unlock one test KeepKey in Desktop, then quit Desktop completely.
  This uses a public historical order. No quote, wallet addresses or
  transaction inputs are requested. Never send funds to the example.

  Advance only through these fixture screens on the KeepKey
  1. PAYOUT NOT THIS KEEPKEY    Minimum ${sample.minimum} ETH
     ${sample.recipient}
  2. REFUND NOT THIS KEEPKEY
     ${sample.refund}
  3. Zcash Transparent         Fee 0.00010000 ZEC, 1 input, 1 output

  Press on NEAR 1CLICK only if the deposit address and amount match.
  Ctrl+C in Terminal cancels the test.
  Both external address warnings are expected only for this fixture.
`)
  if (await ask('Type RUN to start, or press Return to exit > ', 180_000) !== 'RUN') {
    console.log('Stopped before USB access.')
    return
  }

  const { NodeWebUSBAdapterDelegate: adapter, VENDOR_ID, WEBUSB_PRODUCT_ID } =
    fromVault('@keepkey/hdwallet-keepkey-nodewebusb')
  // The default WebUSB instance only lists devices already paired in this process.
  const { WebUSB } = fromVault('usb')
  const devices = await new WebUSB({
    allowedDevices: [{ vendorId: VENDOR_ID, productId: WEBUSB_PRODUCT_ID }],
    deviceTimeout: 200_000,
  }).getDevices()
  if (devices.length !== 1) throw new Error('Connect exactly one KeepKey, then retry.')
  const usb = await adapter.getTransportDelegate(webUsbSession(devices[0]))
  const stop = new AbortController()
  const interrupt = () => stop.abort()
  process.on('SIGINT', interrupt)
  try {
    try { await usb.connect() } catch {
      throw new Error('Cannot open the KeepKey. Quit Vault and other USB wallet apps, then retry.')
    }
    const exchange = reviewWire(usb, stop.signal)
    let timedOut = false
    await preview(async (type, data) => {
      if (timedOut) throw new Error('USB session timed out. Check the KeepKey before retrying.')
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([exchange(type, data), new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true
            reject(new Error('USB session timed out. Check the KeepKey before retrying.'))
          }, type === 27 ? 190_000 : 12_000)
        })])
      } finally {
        clearTimeout(timer)
      }
    })
    console.log('PASS — Deposit review advanced to the regular Zcash output. No swap was sent.')
  } finally {
    process.off('SIGINT', interrupt)
    await usb.disconnect()
  }
}

main().catch(error => {
  console.error('STOPPED —', error.message)
  process.exitCode = 1
})
