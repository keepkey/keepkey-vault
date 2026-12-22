// Offline review against an existing project checkout. The router, parser,
// risk card, signing helper and signer are real.
// No socket, device, persisted wallet, application session or chain call.
import { afterAll, mock, test, expect } from 'bun:test'
import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import bs58 from 'bs58'
import { fixtures } from './fixtures/solana/jupiterz.json'
import { parseSolanaMessage } from '../src/bun/solana-tx'
import { markUnverifiedTx } from '../src/shared/unverified-tx'
import { approvalSummary } from '../src/shared/approval-summary'

const originalFetch = globalThis.fetch
afterAll(() => {
  globalThis.fetch = originalFetch
})
const noNet = async () => {
  throw Error('Offline review')
}
globalThis.fetch = noNet as any
mock.module('electrobun/main/utils', () => ({ paths: {} }))
mock.module('electrobun/main', () => ({ Utils: { paths: {} } }))
mock.module('electrobun/bun', () => ({ Utils: { paths: {} } }))
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
mock.module('@keepkey/hdwallet-keepkey-nodewebusb', () => ({ NodeWebUSBKeepKeyAdapter: class {} }))
mock.module('usb', () => ({ usb: Object.assign(new EventEmitter(), { getDeviceList: () => [] }) }))
mock.module('node-hid', () => ({ devices: () => [], HID: class {} }))
const dlopen = process.dlopen
process.dlopen = (() => {
  throw Error('Native modules disabled in test')
}) as any
const { startRestApi } = await import('../src/bun/rest-api')
const { AuthStore } = await import('../src/bun/auth')
process.dlopen = dlopen
const now = Date.now

const request = async (f: any, mode = 'ok', kind = 'sign-transaction') => {
  const context: any = {
    mode,
    kind,
    approvals: 0,
    derives: 0,
    signs: 0,
    watched: [],
    tokenQueries: [],
    calls: [],
    rawLogged: false,
  }
  const original = Buffer.from(f.request.raw_tx, 'base64')
  const message = original.subarray(129)
  const p = parseSolanaMessage(message)
  const keys = p.staticAccounts.map((k: any) => bs58.encode(k))
  assert.equal(keys[0], f.maker)
  assert.equal(keys[1], f.taker)
  const sol = f.direction === 'SOL to USDC'
  const fill = Buffer.from(p.instructions.at(-1).data)
  const expiry = Number(fill.readBigInt64LE(24)) * 1000
  const time = mode === 'expired' ? expiry : expiry - 60_000
  Date.now = () => time
  const who = (pk: string) =>
    pk === f.taker
      ? 'wallet'
      : pk === f.maker
        ? 'maker'
        : pk === keys[sol ? 3 : 5]
          ? 'maker-token'
          : pk === keys[sol ? 2 : 3]
            ? 'wallet-token'
            : 'other'
  const accounts: any = {}
  accounts[keys[0]] = { lamports: 17_000_000_000 }
  accounts[keys[1]] = { lamports: 2_000_000_000 }
  const tokenPid = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
  for (const i of [0, 1]) {
    const data = Buffer.alloc(165)
    Buffer.from(p.staticAccounts[11]).copy(data)
    Buffer.from(p.staticAccounts[mode === 'changed-token-owner' ? 1 - i : i]).copy(data, 32)
    data.writeBigUInt64LE(i === 0 ? 987_000_000n : 123_000_000n, 64)
    data[108] = 1
    accounts[keys[i === 0 ? (sol ? 3 : 5) : sol ? 2 : 3]] = {
      lamports: 2039280,
      owner: tokenPid,
      data: [data.toString('base64'), 'base64'],
    }
  }
  globalThis.fetch = (async (url: any, init: any) => {
    const { method, params, id } = JSON.parse(init?.body || '{}')
    if (!method || !Array.isArray(params)) {
      context.calls.push('unexpected')
      return Response.json({ error: 'No service in test' }, { status: 404 })
    }
    context.calls.push(method)
    const rpc = (value: any) => Response.json({ jsonrpc: '2.0', id, result: { context: { slot: 50 }, value } })
    if (method === 'getTokenAccountsByOwner') {
      const owner = who(params[0])
      context.tokenQueries.push(owner)
      return rpc(
        params[1].programId === tokenPid ? [{ pubkey: keys[owner === 'wallet' ? (sol ? 2 : 3) : sol ? 3 : 5] }] : [],
      )
    }
    if (method === 'simulateTransaction') {
      context.preserved = params[0] === f.request.raw_tx && params[1]?.replaceRecentBlockhash === false
      if (mode === 'revert') return rpc({ err: 'BlockhashNotFound' })
      if (mode === 'rpc-down') throw new Error('offline')
      const addrs = params[1]?.accounts?.addresses
      const first = Array(12).fill(0)
      first[0] = 17_000_015_000
      first[1] = sol ? 2_500_000_000 : 1_500_000_000
      const end = [...first]
      end[0] = 17_000_000_000
      end[1] = 2_000_000_000
      const tokenBalance = (amount: string) => ({
        accountIndex: sol ? 2 : 3,
        owner: f.taker,
        mint: keys[11],
        uiTokenAmount: { amount, decimals: 6 },
      })
      if (addrs) context.watched = addrs.map(who)
      return rpc({
        err: null,
        preBalances: first,
        postBalances: end,
        preTokenBalances: [tokenBalance(sol ? '53000000' : '193000000')],
        postTokenBalances: [tokenBalance('123000000')],
        fee: 15000,
        innerInstructions: [],
        logs: [],
        accounts: addrs?.map((a: string) => accounts[a] ?? null),
      })
    }
    return Response.json({ error: 'No service in test' }, { status: 404 })
  }) as any
  const caps = [33, 36]
  const engine: any = Object.assign(new EventEmitter(), {
    isLocked: false,
    isPassphraseWallet: true,
    isEmulator: false,
    currentSeedEthAddress: 'fixture',
    getDeviceState: () => ({
      state: 'ready',
      activeTransport: 'hid',
      firmwareVersion: '7.17.0',
      deviceId: 'offline',
      capabilities: caps,
    }),
    getCachedFeaturesSnapshot: () => undefined,
    acquireDeviceOperation: async () => () => {},
    wallet: {
      transport: {},
      solanaGetAddress: async ({ addressNList }: any) => {
        context.derives++
        assert.deepEqual(addressNList, f.request.address_n)
        if (mode === 'unavailable') throw Error('mock unavailable')
        if (mode === 'wrong') return keys[4]
        return mode === 'switch' && context.derives > 1 ? f.maker : f.taker
      },
      solanaSignTx: async (req: any) => {
        context.signs++
        context.exactMessage = req.rawTx === f.deviceMessageBase64
        context.metadata = !!(req.schema || req.certificate || req.lutAccounts || req.lutProof)
        if (mode === 'during-device') Date.now = () => expiry + 10_000
        if (mode === 'missing') return {}
        if (mode === 'bad') return { signature: Buffer.alloc(64, 9) }
        if (mode === 'short') return { signature: Buffer.alloc(63) }
        if (mode === 'cancel') throw Error('Signing cancelled')
        return { signature: Buffer.from(f.expected.signature, 'base64') }
      },
    },
  })
  const auth = Object.assign(Object.create(AuthStore.prototype), {
    validate: (key: string) => (key === 'fixture' ? { info: { name: 'offline' } } : undefined),
    rejectionReason: () => 'Unknown client',
  })
  const callbacks: any = {
    getSessionEpoch: () => (mode === 'disconnect' && context.approvals ? 2 : 1),
    onApiLog: (row: any) => {
      context.auditRaw = row?.requestBody?.raw_tx === f.request.raw_tx
      context.auditSig = row?.responseBody?.signature === f.expected.signature
    },
    onSigningDismissed: () => {},
    onSigningRequest: async (info: any) => {
      context.approvals++
      markUnverifiedTx(info, caps)
      context.from = who(info.from)
      context.order = info.solanaDecoded?.jupiterZ?.messageSha256 === f.messageSha256
      context.feePayer = who(info.solanaDecoded?.feePayer)
      context.owner = who(info.simulatedOutflow?.owner)
      context.balance = info.simulatedOutflow?.solLamportsAfter
      context.tokens = info.simulatedOutflow?.tokensAfter?.map((x: any) => x.amountAfter)
      context.unavailable = !!info.simulatedOutflow?.unavailable
      context.level = info.clearSignReport?.protectionLevel
      context.headline = info.clearSignReport?.headline
      context.usdc = info.clearSignReport?.simulation?.assetChanges?.find((x: any) => x.asset.symbol === 'USDC')?.delta
      context.unverified = info.unverifiedOnDevice
      context.forbidden = !!info.firmwareCannotSign
      const card = approvalSummary(info)
      context.cardShowsMaker = card.atStake.lines.join(' ').includes('would hold 17 SOL')
      context.cardShowsWallet = card.atStake.lines.join(' ').includes('would hold 2 SOL')
      if (mode === 'during-approval') Date.now = () => expiry + 10_000
      if (process.env.JUPITERZ_FIXTURE_DIR && mode === 'ok')
        writeFileSync(
          resolve(process.env.JUPITERZ_FIXTURE_DIR, String(fixtures.indexOf(f)) + '-approval.json'),
          JSON.stringify(info),
        )
      return {
        timedOut: mode === 'timeout',
        approved: !['decline', 'timeout'].includes(mode) && !info.firmwareCannotSign,
        allowBlindSigning: !info.unverifiedOnDevice && info.requiresBlindSigningConsent,
      }
    },
  }
  const server = {
    port: 0,
    hostname: '127.0.0.1',
    timeout() {},
    stop() {},
    requestIP: () => ({ address: '127.0.0.1' }),
  }
  const serve = Bun.serve
  let route: any
  Bun.serve = ((config: any) => {
    route = config.fetch
    return server
  }) as any
  try {
    startRestApi(engine, auth, 0, callbacks, '127.0.0.1')
  } finally {
    Bun.serve = serve
  }
  const body =
    kind === 'sign-transaction'
      ? f.request
      : kind === 'report'
        ? { chain: 'solana', raw_tx: f.request.raw_tx, owner: f.taker }
        : { raw_tx: f.request.raw_tx }
  const input = new Request('http://127.0.0.1/' + (kind === 'report' ? 'clearsign/' : 'solana/') + kind, {
    method: 'POST',
    headers: { Host: '127.0.0.1', 'Content-Type': 'application/json', Authorization: 'Bearer fixture' },
    body: JSON.stringify(body),
  })
  const logs = [console.log, console.warn, console.error, console.debug, console.info]
  console.log =
    console.warn =
    console.error =
    console.debug =
    console.info =
      (...args: any[]) => {
        if (args.some((a) => typeof a === 'string' && a.includes(f.request.raw_tx))) context.rawLogged = true
      }
  try {
    const res = await route(input, server)
    context.status = res.status
    const data: any = await res.json()
    context.code = data.code
    if (process.env.JUPITERZ_FIXTURE_DIR && ['ok', 'decode', 'report'].includes(mode)) {
      writeFileSync(
        resolve(process.env.JUPITERZ_FIXTURE_DIR, String(fixtures.indexOf(f)) + '-' + kind + '.json'),
        JSON.stringify(data),
      )
    }
    if (kind === 'decode-transaction') {
      context.owner = who(data?.simulatedOutflow?.owner)
      context.unavailable = !!data?.simulatedOutflow?.unavailable
      context.balance = data?.simulatedOutflow?.solLamportsAfter
    } else {
      context.hasSig = !!data?.signature
      context.matches = data?.signature === f.expected.signature && data?.serializedTx === f.expected.serializedTx
      if (data?.error)
        context.outcome = String(data.error).includes('Signing rejected by user')
          ? 'declined'
          : String(data.error).slice(0, 60)
    }
    return context
  } finally {
    ;[console.log, console.warn, console.error, console.debug, console.info] = logs
    Date.now = now
    globalThis.fetch = noNet as any
  }
}

for (const f of fixtures) {
  test(
    f.direction +
      (f.makerSigned ? ' pre-signed' : ' blank maker') +
      ' uses original bytes and only the selected account balances',
    async () => {
      const decoded = await request(f, 'decode', 'decode-transaction')
      expect(decoded).toMatchObject({
        status: 200,
        approvals: 0,
        derives: 0,
        calls: [],
        unavailable: true,
        auditRaw: false,
      })
      expect(decoded.balance).toBeUndefined()
      const report = await request(f, 'report', 'report')
      expect(report).toMatchObject({
        status: 200,
        approvals: 0,
        derives: 0,
        watched: [],
        calls: ['simulateTransaction'],
        preserved: true,
        auditRaw: false,
      })
      const c = await request(f)
      expect(c).toMatchObject({
        status: 200,
        approvals: 1,
        derives: 2,
        signs: 1,
        rawLogged: false,
        auditRaw: false,
        auditSig: false,
        from: 'wallet',
        owner: 'wallet',
        feePayer: 'maker',
        balance: '2000000000',
        tokens: ['123000000'],
        unavailable: false,
        level: 'P1',
        headline: expect.stringContaining('Program code unverified'),
        usdc: f.direction === 'SOL to USDC' ? '70000000' : '-70000000',
        unverified: true,
        forbidden: false,
        order: true,
        watched: ['wallet', 'wallet-token'],
        tokenQueries: [],
        calls: ['simulateTransaction'],
        preserved: true,
        cardShowsMaker: false,
        cardShowsWallet: true,
        exactMessage: true,
        metadata: false,
        hasSig: true,
        matches: true,
      })
    },
  )
}
test.each([
  ['expired', 409, 0, 0, 'SOLANA_ORDER_EXPIRED'],
  ['during-approval', 409, 1, 0, 'SOLANA_ORDER_EXPIRED'],
  ['during-device', 409, 1, 1, 'SOLANA_ORDER_EXPIRED'],
  ['missing', 502, 1, 1, 'SOLANA_INVALID_SIGNATURE'],
  ['bad', 502, 1, 1, 'SOLANA_INVALID_SIGNATURE'],
  ['short', 502, 1, 1, 'SOLANA_INVALID_SIGNATURE'],
  ['cancel', 403, 1, 1, 'SOLANA_DEVICE_REJECTED'],
  ['decline', 403, 1, 0, 'SOLANA_USER_REJECTED'],
  ['timeout', 408, 1, 0, 'HOST_APPROVAL_TIMEOUT'],
  ['switch', 409, 1, 0, 'SOLANA_SIGNER_CHANGED'],
  ['wrong', 400, 0, 0, undefined],
  ['revert', 409, 0, 0, 'SOLANA_ORDER_REVERTED'],
  ['unavailable', 500, 0, 0, 'SOLANA_SIGNING_FAILED'],
] as const)('%s returns no wire or signature', async (mode, status, approvals, signs, code) => {
  const c = await request(fixtures[1], mode)
  expect(c).toMatchObject({
    status,
    approvals,
    signs,
    hasSig: false,
    matches: false,
    rawLogged: false,
    auditRaw: false,
    auditSig: false,
  })
  expect(c.code).toBe(code)
  expect(c.calls).not.toContain('sendTransaction')
})
test('session change invalidates approval', async () => {
  const c = await request(fixtures[0], 'disconnect')
  expect(c.status).toBeGreaterThanOrEqual(400)
  expect(c.signs).toBe(0)
})
test('token owner changed after execution', async () => {
  const c = await request(fixtures[1], 'changed-token-owner')
  expect(c.tokens).toEqual([])
  expect(c.cardShowsMaker).toBe(false)
})
test('unreachable provider keeps the original message fingerprint and warnings', async () => {
  const c = await request(fixtures[1], 'rpc-down')
  expect(c).toMatchObject({
    level: 'P1',
    unverified: true,
    unavailable: true,
    cardShowsMaker: false,
    cardShowsWallet: false,
    matches: true,
  })
})
