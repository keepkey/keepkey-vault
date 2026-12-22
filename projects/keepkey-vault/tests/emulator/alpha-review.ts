import { createHash } from 'node:crypto'
import { DebugLinkState } from '@keepkey/device-protocol/lib/messages_pb'
import { assertAlphaEmulator } from '../../src/bun/alpha-emulator'
import { DYLIB_PATH, EmuHarness } from './harness'

function debugPacket(type: number, payload: number[] = []) {
  const frame = new Uint8Array(64)
  frame.set([63, 35, 35, 0, type, 0, 0, 0, payload.length, ...payload])
  return frame
}

export type ReviewScreen = { title: string; body: string; sha256: string; pixels: Uint8Array }
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** Only callable on this process's fresh FFI harness with a public test
 * mnemonic. Never route DebugLink or test decisions through the Vault engine. */
export class AlphaReview {
  private readonly emu = new EmuHarness(true)
  private running = false
  get wallet() { return this.emu.wallet! }
  async start(expectedTestRoot?: string) {
    // The isolated catalog unit test opts into its known public root. Every
    // history run and the packaged worker require the compiled production root.
    if ((process.env.KK_CLEARSIGN_TEST_ROOT || undefined) !== expectedTestRoot) throw new Error('Unexpected test root for alpha review')
    if (!process.env.KK_EMU_DYLIB) throw new Error('Specify the pinned alpha emulator with KK_EMU_DYLIB')
    assertAlphaEmulator(DYLIB_PATH)
    await this.emu.boot()
    await this.emu.connect()
    await this.emu.getFeatures()
    await this.emu.loadSeed('all '.repeat(11) + 'all')
    const features = await this.emu.getFeatures()
    if (!features?.capabilitiesList?.includes(37)) throw new Error('Missing capability 37')
    return features
  }
  shutdown() { this.emu.shutdown() }
  private async screen(): Promise<ReviewScreen> {
    // Wait for the animation to settle, then request the 256 x 64 OLED.
    await wait(250)
    if (!this.emu.rawWrite(debugPacket(101), 1)) throw new Error('Could not read review screen')
    let length = -1
    const bytes: number[] = []
    const deadline = performance.now() + 2000
    while (performance.now() < deadline) {
      const chunk = this.emu.rawRead(1)
      if (!chunk) { await wait(2); continue }
      if (chunk[0] !== 63) throw new Error('Malformed DebugLink frame')
      if (length < 0) {
        if (chunk[1] !== 35 || chunk[2] !== 35 || chunk[3] !== 0 || chunk[4] !== 102) throw new Error('Unexpected DebugLink state')
        length = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength).getUint32(5)
        if (!length || length > 16384) throw new Error('Invalid DebugLink length')
        bytes.push(...chunk.subarray(9))
      } else bytes.push(...chunk.subarray(1))
      if (bytes.length >= length) {
        const state = DebugLinkState.deserializeBinary(Uint8Array.from(bytes.slice(0, length)))
        const pixels = new Uint8Array(state.getLayout_asU8())
        if (pixels.length !== 2048) throw new Error('Invalid OLED size')
        return { title: state.getConfirmTitle() ?? '', body: state.getConfirmBody() ?? '', pixels,
          sha256: createHash('sha256').update(pixels).digest('hex') }
      }
    }
    throw new Error('Review screen timed out')
  }

  /** Default is deny. Only approved public fixtures may advance past a prompt. */
  async run<T>(work: () => Promise<T>, screens: ReviewScreen[], approve?: (frame: ReviewScreen, index: number) => boolean) {
    if (this.running) throw new Error('Review already in progress')
    this.running = true
    const delegate = (this.wallet.transport as any).delegate
    let failure: unknown
    let decision: Promise<void> | undefined
    delegate.onButtonRequest = () => {
      decision = (async () => {
        let yes = false
        try {
          const frame = await this.screen()
          screens.push(frame)
          yes = approve?.(frame, screens.length - 1) === true
        } catch (e) { failure = e }
        if (!this.emu.rawWrite(debugPacket(100, [8, yes ? 1 : 0]), 1)) failure = new Error('Decision failed')
      })()
    }
    try { return await work() }
    finally {
      delegate.onButtonRequest = null
      await decision
      this.running = false
      if (failure) throw failure
    }
  }
}
