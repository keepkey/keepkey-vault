/**
 * A KeepKey that stops answering, and the connection it leaves behind.
 *
 * hdwallet quarantines a transport whose read or write outlives its deadline
 * (5 s for a plain request): every later call on it throws the same
 * TransportTimeoutError at once, and the USB handle is closed. Nothing reopened
 * it, so the device stayed "ready" with a dead transport. Wallet watch and the
 * seed fingerprint kept asking it, failing instantly (156 times in 15 minutes,
 * vault-backend.log 2026-11-18 18:06 and 18:32), and only a replug helped.
 *
 * Reopening is not enough by itself. The device may still answer the request
 * that timed out, and that late reply waits in the USB IN pipe. The next
 * connection's Initialize would read it as its Features, and every reply after
 * it would answer the request before: an address request would get the answer
 * to an earlier one. So before pairing again, a Ping carrying a random nonce
 * is sent and everything is read and discarded up to its echo.
 */
import * as Messages from '@keepkey/device-protocol/lib/messages_pb'
import { isTransportTimeout } from './pin-unlock'

const T = Messages.MessageType
const MESSAGE_NAMES = new Map<number, string>(
  Object.entries(T).map(([name, value]) => [value as number, name.replace(/^MESSAGETYPE_/, '')]),
)
export const messageName = (type: number) => MESSAGE_NAMES.get(type) ?? String(type)

/** The longest a timer takes, about 24 days. */
export const NO_DEADLINE_MS = 2_147_483_647

export interface TransportTimeoutInfo {
  /** hdwallet's own words: which phase timed out, after how long. */
  message: string
  /** The last message written to the device before it went quiet. */
  request: string | null
}

/**
 * Report the first timeout on this transport, once. The calls queued behind it fail
 * with the same quarantine error, so later ones carry no news. Install it before the
 * other write wrappers (device-gate.ts), so a write they refuse is never recorded as sent.
 */
export function watchTransportTimeouts(transport: any, onTimeout: (info: TransportTimeoutInfo) => void, waitsForPerson: () => boolean = () => false): void {
  if (!transport || transport.timeoutWatched) return
  transport.timeoutWatched = true
  let request: string | null = null
  let reported = false
  const report = (error: unknown) => {
    if (reported || !isTransportTimeout(error)) return
    reported = true
    try { onTimeout({ message: (error as Error).message, request }) } catch (e) {
      console.warn('[device-timeout] Timeout handler failed:', e instanceof Error ? e.message : e)
    }
  }
  const write = transport.write.bind(transport)
  transport.write = (buf: Uint8Array, debugLink: boolean) => {
    // hdwallet's message buffer: '##', then the big-endian message type.
    if (!debugLink) request = messageName((buf[2] << 8) | buf[3])
    return write(buf, debugLink)
  }
  // hdwallet gives a person 5 minutes per button press or letter, then drops the
  // connection while the KeepKey still waits. Unplugging or Cancel ends these waits.
  // No timeout argument = waiting for a letter, word or passphrase (hdwallet's default).
  const readResponse = transport.readResponse?.bind(transport)
  if (readResponse) transport.readResponse = (debugLink: boolean, timeoutMs?: number, startDeadline?: Promise<void>) =>
    readResponse(debugLink, !debugLink && waitsForPerson() && (timeoutMs === undefined || request === 'BUTTONACK') ? NO_DEADLINE_MS : timeoutMs, startDeadline)
  for (const method of ['call', 'lockDuring'] as const) {
    const original = transport[method].bind(transport)
    transport[method] = (...args: unknown[]) => {
      let result: unknown
      try { result = original(...args) } catch (error) { report(error); throw error }
      return Promise.resolve(result).catch((error: unknown) => { report(error); throw error })
    }
  }
}

/** How many times the Vault reopens a timed-out KeepKey on its own before it asks for a replug. */
export function createReconnectBudget({ max = 3, windowMs = 10 * 60_000, now = Date.now }: {
  max?: number; windowMs?: number; now?: () => number
} = {}) {
  let attempts: number[] = []
  return {
    /** Spend one automatic reconnect. False: the device keeps timing out; stop retrying. */
    take(): boolean {
      const at = now()
      attempts = attempts.filter(t => at - t < windowMs)
      if (attempts.length >= max) return false
      attempts.push(at)
      return true
    },
    remaining() { return max - attempts.filter(t => now() - t < windowMs).length },
    reset() { attempts = [] },
  }
}

export interface RawDelegate {
  writeChunk(buf: Uint8Array, debugLink?: boolean): Promise<void>
  readChunk(debugLink?: boolean): Promise<Uint8Array>
  disconnect(): Promise<void>
}

const PROMPTS = new Set<number>([
  T.MESSAGETYPE_BUTTONREQUEST, T.MESSAGETYPE_PINMATRIXREQUEST, T.MESSAGETYPE_PASSPHRASEREQUEST,
  T.MESSAGETYPE_CHARACTERREQUEST, T.MESSAGETYPE_WORDREQUEST,
])

function frames(type: number, body: Uint8Array<ArrayBufferLike>): Uint8Array[] {
  const message = new Uint8Array(8 + body.length)
  const view = new DataView(message.buffer)
  view.setUint8(0, 0x23); view.setUint8(1, 0x23)
  view.setUint16(2, type); view.setUint32(4, body.length)
  message.set(body, 8)
  const out: Uint8Array[] = []
  for (let i = 0; i < message.length; i += 63) {
    const report = new Uint8Array(64)
    report[0] = 0x3f
    report.set(message.slice(i, i + 63), 1)
    out.push(report)
  }
  return out
}

export type ResyncStage = 'connect' | 'disconnect' | 'drain-in' | 'ping-out' | 'cancel-out' | 'first-in' | 'continuation-in'

interface ResyncDetails {
  stage: ResyncStage
  elapsedMs: number
  reportsIn?: number
  reportsOut?: number
  timedOut?: boolean
  prompt?: boolean
  code?: string
}

/** Safe to report. Never attach a raw exception, reply payload or nonce. */
export class ResyncError extends Error {
  readonly stage: ResyncStage
  readonly reportsIn: number
  readonly reportsOut: number
  readonly elapsedMs: number
  readonly timedOut: boolean
  readonly prompt: boolean
  readonly code?: string

  constructor(message: string, details: ResyncDetails) {
    super(message)
    this.name = 'ResyncError'
    this.stage = details.stage
    this.reportsIn = details.reportsIn ?? 0
    this.reportsOut = details.reportsOut ?? 0
    this.elapsedMs = details.elapsedMs
    this.timedOut = details.timedOut ?? false
    this.prompt = details.prompt ?? false
    this.code = details.code
  }
}

// The native binding may put its status in the message instead of .code.
// Only retain recognized status tokens, never arbitrary exception text.
function usbCode(error: unknown): string | undefined {
  const e = error as { code?: unknown; errno?: unknown; message?: unknown } | null
  for (const value of [e?.code, e?.message, error]) {
    if (typeof value !== 'string') continue
    const code = value.match(/\b(?:LIBUSB_ERROR_(?:IO|INVALID_PARAM|ACCESS|NO_DEVICE|NOT_FOUND|BUSY|TIMEOUT|OVERFLOW|PIPE|INTERRUPTED|NO_MEM|NOT_SUPPORTED|OTHER)|LIBUSB_TRANSFER_(?:ERROR|TIMED_OUT|CANCELLED|STALL|NO_DEVICE|OVERFLOW)|EACCES|EBUSY|ENODEV|ENXIO|ETIMEDOUT|EPIPE|EIO)\b/)
    if (code) return code[0]
    if (/permission denied/i.test(value)) return 'EACCES'
  }
  if (typeof e?.errno === 'number' && Number.isInteger(e.errno) && e.errno >= -99 && e.errno <= 6) return String(e.errno)
}

/** Count completed reports and use one deadline across a recovery exchange. */
class ResyncIO {
  private readonly started = performance.now()
  reportsIn = 0
  reportsOut = 0

  details(stage: ResyncStage): ResyncDetails {
    return { stage, reportsIn: this.reportsIn, reportsOut: this.reportsOut, elapsedMs: Math.round(performance.now() - this.started) }
  }

  async run<V>(stage: ResyncStage, action: () => Promise<V>, timeoutMs: number, deadline = performance.now() + timeoutMs): Promise<V> {
    const remaining = Math.ceil(deadline - performance.now())
    const timeout = () => new ResyncError(`KeepKey did not answer within ${timeoutMs}ms while reconnecting`, {
      ...this.details(stage), timedOut: true,
    })
    if (remaining <= 0) throw timeout()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        action(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timeout()), remaining) }),
      ])
    } catch (error) {
      if (error instanceof ResyncError) throw error
      const code = usbCode(error)
      throw new ResyncError(`KeepKey USB ${stage} failed while reconnecting${code ? ' (' + code + ')' : ''}`, {
        ...this.details(stage), code,
      })
    } finally { clearTimeout(timer) }
  }
}

export function connectForResync(delegate: { connect(): Promise<void> }, timeoutMs = 5_000) {
  return new ResyncIO().run('connect', () => delegate.connect(), timeoutMs)
}

// Leave time for tracked WebUSB cancellation and close (3s). The engine
// still owns the raw handle and checks whether it was released safely.
export function disconnectAfterResync(delegate: Pick<RawDelegate, 'disconnect'>, timeoutMs = 3_500) {
  return new ResyncIO().run('disconnect', () => delegate.disconnect(), timeoutMs)
}

function header(report: Uint8Array) {
  if (report.length < 9 || report[0] !== 0x3f || report[1] !== 0x23 || report[2] !== 0x23) return
  const view = new DataView(report.buffer, report.byteOffset, report.byteLength)
  return { type: view.getUint16(3), length: view.getUint32(5) }
}

// An idle status check can leave Features or Failure behind, and an earlier
// ping can add Success. Treat anything else as a possible live workflow.
function isStatusReply(type: number): boolean {
  return type === T.MESSAGETYPE_FEATURES || type === T.MESSAGETYPE_SUCCESS || type === T.MESSAGETYPE_FAILURE
}

/**
 * Only for a known idle GetFeatures timeout, on a separate, connected,
 * cancellable WebUSB session. A pending IN report can prevent a new OUT
 * transfer. Read individual reports (the first may be a continuation) up
 * to one short deadline. Never write or cancel a prompt. Always retire the
 * read owner before returning, even when the pipe was empty.
 */
export async function drainKeepKeyReplies(
  delegate: Pick<RawDelegate, 'readChunk' | 'disconnect'>,
  { timeoutMs = 200, maxReports = 32 } = {},
): Promise<{ reportsIn: number; prompt: boolean; limitReached: boolean }> {
  const io = new ResyncIO()
  const deadline = performance.now() + timeoutMs
  let prompt = false
  try {
    while (io.reportsIn < maxReports) {
      const report = await io.run('drain-in', () => delegate.readChunk(false), timeoutMs, deadline)
      io.reportsIn++
      const first = header(report)
      if (first && !isStatusReply(first.type)) {
        prompt = true
        break
      }
    }
  } catch (error) {
    if (!(error instanceof ResyncError && error.timedOut)) throw error
  } finally {
    await disconnectAfterResync(delegate)
  }
  return { reportsIn: io.reportsIn, prompt, limitReached: io.reportsIn >= maxReports }
}

function nonce(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Require a fresh nonce echo before pairing. For an abandoned workflow the
 * caller can allow cancelling a late prompt and issuing a new challenge.
 * Idle recovery must stop at a prompt. A failed handshake retires the handle.
 */
export async function resyncKeepKey(
  delegate: RawDelegate,
  { timeoutMs = 5_000, maxReplies = 8, cancelPrompts = true, cancelExpiredButton = false } = {},
): Promise<number> {
  const io = new ResyncIO()
  // A slow stream of stale replies must never extend this handshake.
  const deadline = performance.now() + timeoutMs
  let expected = nonce()
  const send = async (stage: 'ping-out' | 'cancel-out', reports: Uint8Array[]) => {
    for (const report of reports) {
      await io.run(stage, () => delegate.writeChunk(report, false), timeoutMs, deadline)
      io.reportsOut++
    }
  }
  const ping = () => {
    const challenge = new Messages.Ping()
    challenge.setMessage(expected)
    return send('ping-out', frames(T.MESSAGETYPE_PING, challenge.serializeBinary()))
  }

  const receive = async () => {
    const read = async (stage: 'first-in' | 'continuation-in') => {
      const report = await io.run(stage, () => delegate.readChunk(false), timeoutMs, deadline)
      io.reportsIn++
      const meta = header(report)
      if (!cancelPrompts && meta && !isStatusReply(meta.type)) {
        throw new ResyncError('KeepKey may be waiting for input', { ...io.details(stage), prompt: true })
      }
      return report
    }
    const first = await read('first-in')
    const meta = header(first)
    if (!meta) throw new ResyncError('KeepKey sent an invalid report', io.details('first-in'))
    const { type, length } = meta
    if (length > 64 * 1024) throw new ResyncError('KeepKey sent an oversized reply', io.details('first-in'))
    const body = new Uint8Array(length)
    body.set(first.subarray(9, 9 + length))
    for (let offset = first.length - 9; offset < length;) {
      const next = await read('continuation-in')
      if (next.length < 2 || next[0] !== 0x3f) {
        throw new ResyncError('KeepKey sent an invalid continuation', io.details('continuation-in'))
      }
      body.set(next.subarray(1, 1 + length - offset), offset)
      offset += next.length - 1
    }
    return { type, body }
  }

  try {
    // During a held confirmation the firmware accepts Cancel but cannot
    // echo a Ping. Never repeat the expired command or accept Cancel's
    // response as proof that the connection is in sync.
    let cancelled = cancelPrompts && cancelExpiredButton
    if (cancelled) await send('cancel-out', frames(T.MESSAGETYPE_CANCEL, new Uint8Array()))
    await ping()
    for (let discarded = 0; discarded < maxReplies; discarded++) {
      const reply = await receive()
      if (reply.type === T.MESSAGETYPE_SUCCESS) {
        try {
          if (Messages.Success.deserializeBinary(reply.body).getMessage() === expected) return discarded
        } catch {
          throw new ResyncError('KeepKey sent an invalid ping reply', io.details('first-in'))
        }
      }
      if (PROMPTS.has(reply.type) && !cancelled) {
        cancelled = true
        expected = nonce()
        await send('cancel-out', frames(T.MESSAGETYPE_CANCEL, new Uint8Array()))
        await ping()
      }
    }
    throw new ResyncError(`KeepKey sent more than ${maxReplies} unexpected replies while reconnecting`, io.details('first-in'))
  } catch (error) {
    try { await disconnectAfterResync(delegate) } catch { /* preserve the original failed exchange */ }
    throw error
  }
}
