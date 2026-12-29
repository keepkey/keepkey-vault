import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { MONERO_FEATURE } from '../src/shared/flags'
import { MONERO_ERRORS } from '../src/shared/monero-errors'
import { supportsMoneroSigning } from '../src/shared/monero-capability'
import { assertMoneroStandardWallet, moneroHiddenWallet } from '../src/shared/monero-wallet-policy'
import { moneroDisabledStatus } from '../src/bun/monero-vault'

// Run the real preference load, node resume and RPCs with no profile, device or network.
const source = readFileSync(new URL('../src/bun/index.ts', import.meta.url), 'utf8')
const file = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
const parts: string[] = []
const handlers: string[] = []
function collect(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'MONERO_OPT_IN_SETTING')
    parts.push('const ' + node.getText(file))
  if (ts.isFunctionDeclaration(node)) {
    const name = node.name?.text ?? ''
    if (['loadMoneroSettings', 'getMoneroWallet', 'requireMoneroEnabled', 'resumeLocalMoneroNode'].includes(name)) parts.push(node.getText(file))
  }
  if (ts.isPropertyAssignment(node) && /^(monero[A-Z]|setMonero)/.test(node.name.getText(file)) && ts.isArrowFunction(node.initializer))
    handlers.push(node.getText(file))
  ts.forEachChild(node, collect)
}
collect(file)
const js = ts.transpileModule([...parts, `({ loadMoneroSettings, resumeLocalMoneroNode, ${handlers.join(',')} })`].join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

function fixture(settings: Record<string, string> = {}, feature = MONERO_FEATURE) {
  const effects: string[] = []
  const state = { capabilities: [31] }
  const context = {
    MONERO_FEATURE: feature, MONERO_ERRORS, supportsMoneroSigning, assertMoneroStandardWallet, moneroHiddenWallet, moneroDisabledStatus,
    engine: { isEmulator: false, getDeviceState: () => state },
    moneroEnabled: false, offlineMode: false, emulatorEnabled: false,
    getSetting: (key: string) => settings[key] ?? null,
    setSetting: (key: string, value: string) => { settings[key] = value },
    getAppSettings: () => ({ moneroEnabled: context.moneroEnabled }),
    setMoneroEmulatorEnabled: (enabled: boolean) => { context.emulatorEnabled = enabled },
    startMoneroSidecar: async () => { effects.push('start') },
    stopMoneroSidecar: () => effects.push('stop'),
    invalidateMoneroWallet: () => effects.push('invalidate'),
    localMoneroNode: !feature ? null : {
      status: () => effects.push('node status'), start: () => effects.push('node start'),
      stop: () => effects.push('node stop'), configure: () => effects.push('node configure'),
    },
  }
  const rpc = runInNewContext(js, context)
  rpc.loadMoneroSettings()
  return { rpc, state, context, effects, settings }
}

describe('Monero opt-in', () => {
  test('a release blocks even a previously opted-in wallet with a signing device and leaves its data alone', async () => {
    for (const original of [{}, { monero_opt_in: '1', monero_node_autostart: '1', monero_node_mode: 'local', monero_restore_height: '42' }]) {
      const { rpc, context, settings, effects } = fixture({ ...original } as Record<string, string>, false)
      await rpc.resumeLocalMoneroNode()
      expect(context.moneroEnabled).toBe(false)
      expect(context.emulatorEnabled).toBe(false)
      expect(await rpc.moneroGetStatus()).toMatchObject({ enabled: false, connected: false, address: '', canSend: false })
      for (const enabled of [true, false]) {
        await expect(rpc.setMoneroEnabled({ enabled })).rejects.toThrow('not available in this version')
      }
      for (const name of Object.keys(rpc).filter(name => /^(monero[A-Z]|setMonero)/.test(name) && !['moneroGetStatus', 'setMoneroEnabled'].includes(name))) {
        await expect(rpc[name]({ restoreHeight: 1 })).rejects.toThrow('Monero is turned off')
      }
      expect(settings).toEqual(original)
      expect(effects).toEqual([])
      expect(fixture(settings, true).context.moneroEnabled).toBe(!!original.monero_opt_in)
    }
  })

  test('the development build exposes the switch and requires an explicit opt-in even on upgrade', async () => {
    expect(MONERO_FEATURE).toBe(true)
    expect(source).toMatch(/function loadSettings\(\) \{\s*loadMoneroSettings\(\)/)
    const drawer = readFileSync(new URL('../src/mainview/components/DeviceSettingsDrawer.tsx', import.meta.url), 'utf8')
    expect(drawer).toContain('{MONERO_FEATURE && <Box>')
    expect(drawer).toContain('checked={appSettings.moneroEnabled}')
    for (const { rpc, context, effects } of [fixture(), fixture({ monero_enabled: '1', monero_node_autostart: '1' })]) {
      await rpc.resumeLocalMoneroNode()
      expect(context.moneroEnabled).toBe(false)
      expect(context.emulatorEnabled).toBe(false)
      expect(await rpc.moneroGetStatus()).toMatchObject({ enabled: false, connected: false, address: '', canSend: false })
      expect(effects).toEqual([])
    }
  })

  test('disabled requests cannot start the node, change settings or reach a wallet', async () => {
    const { rpc, settings, effects } = fixture()
    for (const name of ['moneroConnect', 'moneroNodeStatus', 'moneroNodeConfigure', 'moneroNodeStart', 'moneroNodeStop',
      'moneroSuggestRestoreHeight', 'setMoneroNode', 'moneroPrepareSend', 'moneroGetAddress', 'moneroSyncKeyImages', 'moneroSend']) {
      await expect(rpc[name]({ restoreHeight: 1 })).rejects.toThrow('Monero is turned off')
    }
    expect(settings).toEqual({})
    expect(effects).toEqual([])
  })

  test('opt-in survives restart, and disabling works after a firmware change', async () => {
    const { rpc, settings, effects } = fixture({ monero_enabled: '1' })
    expect(await rpc.setMoneroEnabled({ enabled: true })).toEqual({ moneroEnabled: true })
    expect(effects).toEqual(['start'])
    const restart = fixture(settings)
    expect(restart.context.moneroEnabled).toBe(true)
    expect(restart.context.emulatorEnabled).toBe(true)
    restart.state.capabilities = []
    await restart.rpc.setMoneroEnabled({ enabled: false })
    expect(restart.effects).toEqual(['invalidate', 'stop', 'node stop'])
    expect(fixture(settings).context.moneroEnabled).toBe(false)
  })

  test('unsupported, offline and failed starts never persist an opt-in', async () => {
    const { rpc, context, state, settings, effects } = fixture()
    state.capabilities = [38, 39]
    await expect(rpc.setMoneroEnabled({ enabled: true })).rejects.toThrow(MONERO_ERRORS.signing)
    state.capabilities = [31]
    context.offlineMode = true
    await expect(rpc.setMoneroEnabled({ enabled: true })).rejects.toThrow(MONERO_ERRORS.offlineEnable)
    context.offlineMode = false
    context.startMoneroSidecar = async () => { throw new Error('missing helper') }
    await expect(rpc.setMoneroEnabled({ enabled: true })).rejects.toThrow('missing helper')
    expect(settings).toEqual({})
    expect(context.moneroEnabled).toBe(false)
    expect(effects).toEqual([])
  })
})
