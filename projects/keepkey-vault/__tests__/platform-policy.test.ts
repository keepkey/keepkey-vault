import { expect, test } from 'bun:test'
import { linuxUpdaterManagesInstall, openUrlCommand, pollsForDevice } from '../src/bun/platform-policy'

test('Linux re-probes only while a KeepKey is on the bus; Windows always; macOS never (KEEPKEY-209)', () => {
  expect(pollsForDevice('linux', true)).toBe(true)
  expect(pollsForDevice('linux', false)).toBe(false)
  expect(pollsForDevice('win32', false)).toBe(true)
  expect(pollsForDevice('darwin', true)).toBe(false)
})

test('only an updater-laid-out Linux install updates itself; AppImage and .deb get the download page', () => {
  const home = '/home/kk'
  const managed = '/home/kk/.local/share/com.keepkey.vault/stable/app/bin/launcher'
  expect(linuxUpdaterManagesInstall(managed, {}, home)).toBe(true)
  // An AppImage runs from its read-only mount; APPIMAGE names the file nothing replaces.
  expect(linuxUpdaterManagesInstall('/tmp/.mount_KeepKeAbc/usr/bin/bin/launcher', { APPIMAGE: '/home/kk/KeepKey-Vault-x86_64.AppImage' }, home)).toBe(false)
  expect(linuxUpdaterManagesInstall(managed, { APPIMAGE: '/home/kk/KeepKey-Vault-x86_64.AppImage' }, home)).toBe(false)
  expect(linuxUpdaterManagesInstall('/opt/keepkey-vault/bin/launcher', {}, home)).toBe(false)
  // A look-alike directory or a path that climbs out of the install root is not managed.
  expect(linuxUpdaterManagesInstall('/home/kk/.local/share/com.keepkey.vault-evil/app/bin/launcher', {}, home)).toBe(false)
  expect(linuxUpdaterManagesInstall('/home/kk/.local/share/com.keepkey.vault/../other/bin/launcher', {}, home)).toBe(false)
})

test('the update page opens with the platform browser opener', () => {
  const url = 'https://keepkey.com/update?os=linux&arch=x64'
  expect(openUrlCommand('linux', url)).toEqual(['xdg-open', url])
  expect(openUrlCommand('darwin', url)).toEqual(['open', url])
  expect(openUrlCommand('win32', url)).toEqual(['rundll32', 'url.dll,FileProtocolHandler', url])
})
