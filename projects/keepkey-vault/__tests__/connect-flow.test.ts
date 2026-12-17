/**
 * The connect flow must tell the user exactly where they are: plugged in,
 * detected, locked or waiting for the PIN. Each device state maps to one
 * screen and one step; setup and the unlocked app never show the flow.
 *
 * Run: bun test __tests__/connect-flow.test.ts
 */
import { describe, expect, test } from 'bun:test'
import { connectStep, connectView, stepStates } from '../src/shared/connect-flow'

describe('connectView', () => {
	const splash = (state: string, extra: Record<string, unknown> = {}) => connectView({ phase: 'splash', state, ...extra })

	test('each splash state gets its own screen', () => {
		expect(splash('disconnected')).toBe('searching')
		expect(splash('connected_unpaired')).toBe('connecting')
		expect(splash('error')).toBe('error')
		expect(splash('needs_pin')).toBe('locked')
		expect(splash('needs_passphrase')).toBe('passphrase')
	})

	test('a pending wipe outranks the plain lock', () => {
		expect(splash('needs_pin', { wipePending: 'confirm' })).toBe('wipe-confirm')
		expect(splash('needs_pin', { wipePending: 'replug' })).toBe('wipe-replug')
	})

	test('Linux udev block wins over every device state', () => {
		expect(splash('disconnected', { linuxUdevBlocked: true })).toBe('udev')
		expect(splash('needs_pin', { linuxUdevBlocked: true })).toBe('udev')
	})

	test('claimed and leave-bootloader phases have their own screens', () => {
		expect(connectView({ phase: 'claimed', state: 'error' })).toBe('claimed')
		expect(connectView({ phase: 'leave-bootloader', state: 'bootloader' })).toBe('bootloader')
	})

	test('setup and the unlocked app never show the flow', () => {
		expect(connectView({ phase: 'setup', state: 'needs_init' })).toBeNull()
		for (const state of ['needs_init', 'needs_firmware', 'ready']) expect(splash(state)).toBeNull()
		expect(connectView({ phase: 'ready', state: 'ready' })).toBeNull()
		// A wallet the auto-lock locked keeps the app (and its own unlock), not the flow.
		expect(connectView({ phase: 'ready', state: 'needs_pin' })).toBeNull()
	})
})

describe('connectStep', () => {
	test('plugged in, detected and locked are three different steps', () => {
		expect(connectStep('searching')).toEqual({ step: 'plug', problem: false })
		expect(connectStep('connecting')).toEqual({ step: 'detected', problem: false })
		expect(connectStep('locked')).toEqual({ step: 'unlock', problem: false })
		expect(connectStep('passphrase').step).toBe('unlock')
	})

	test('a device that is seen but cannot be reached is a problem at Detected', () => {
		for (const v of ['error', 'claimed', 'udev'] as const) expect(connectStep(v)).toEqual({ step: 'detected', problem: true })
	})
})

describe('stepStates', () => {
	test('steps before the current one are done, after it to do', () => {
		expect(stepStates('unlock')).toEqual({ plug: 'done', detected: 'done', unlock: 'current', ready: 'todo' })
		expect(stepStates('plug')).toEqual({ plug: 'current', detected: 'todo', unlock: 'todo', ready: 'todo' })
	})

	test('a problem marks only the current step', () => {
		expect(stepStates('detected', true)).toEqual({ plug: 'done', detected: 'problem', unlock: 'todo', ready: 'todo' })
	})
})
