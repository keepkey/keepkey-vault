import { describe, expect, test } from 'bun:test'
import { MONERO_FEATURE } from '../src/shared/flags'

// XMR ships hard off. The backend's moneroEnabled is the one switch every XMR
// surface reads (settings section, chain row, sidecar), so check it there.
describe('Monero hard off', () => {
  test('flag is off and every way to turn XMR on goes through it', async () => {
    expect(MONERO_FEATURE).toBe(false)
    const src = await Bun.file(new URL('../src/bun/index.ts', import.meta.url)).text()
    expect(src).toContain("moneroEnabled = MONERO_FEATURE && getSetting('monero_enabled') === '1'")
    expect(src).toContain("if (enabled && !MONERO_FEATURE) throw new Error('Monero is not available in this version')")
    expect(src.match(/\bmoneroEnabled = /g)?.length).toBe(3) // declaration (false), the load above, setMoneroEnabled after the check
    const drawer = await Bun.file(new URL('../src/mainview/components/DeviceSettingsDrawer.tsx', import.meta.url)).text()
    expect(drawer).toContain('{MONERO_FEATURE && <Box>')
  })
})
