import { describe, test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { FIRMWARE_PROGRESS_KEYS } from '../src/shared/firmware-progress'

const wizard = readFileSync(new URL('../src/mainview/components/OobSetupWizard.tsx', import.meta.url), 'utf8')

test('both post-upload wizard paths show the on-device replug instruction immediately', () => {
  for (const phase of ['bootloader-rebooting', 'firmware-rebooting']) {
    expect(wizard).toContain("rebootPhase === '" + phase + "' && postFlashInstructions")
  }
  expect(wizard).not.toContain('firmware.autoRebooting')
  expect(wizard).toContain('status.waitToReplug')
})

test('upload progress directs the user to wait for the device screen', () => {
  expect(FIRMWARE_PROGRESS_KEYS.rebooting).toBe('nav:status.waitToReplug')
})

type WizardStep = 'intro' | 'welcome' | 'bootloader' | 'firmware' | 'init-choose' | 'init-progress' | 'init-label' | 'verify-seed' | 'security-tips' | 'complete'
type SetupType = 'create' | 'recover' | null

function shouldShowSeedWarning(step: WizardStep, setupType: SetupType): boolean {
  return step === 'init-progress' && setupType === 'create'
}

describe('Seed phrase warning', () => {
  test('shows warning during init-progress + create', () => {
    expect(shouldShowSeedWarning('init-progress', 'create')).toBe(true)
  })

  test('does NOT show warning during init-progress + recover', () => {
    expect(shouldShowSeedWarning('init-progress', 'recover')).toBe(false)
  })

  test('does NOT show warning during init-progress + null', () => {
    expect(shouldShowSeedWarning('init-progress', null)).toBe(false)
  })

  test('does NOT show warning on other steps even with create', () => {
    for (const step of ['welcome', 'bootloader', 'firmware', 'init-choose', 'init-label', 'verify-seed', 'complete'] as WizardStep[]) {
      expect(shouldShowSeedWarning(step, 'create')).toBe(false)
    }
  })
})
