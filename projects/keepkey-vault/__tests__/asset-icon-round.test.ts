import { expect, test } from 'bun:test'

test('AssetIcon: every token logo is clipped to a circle (bare too, no disc/ring), badge outside the clip, no remount on same props', () => {
  const run = Bun.spawnSync([process.execPath, new URL('./support/asset-icon-round.tsx', import.meta.url).pathname], {
    cwd: new URL('../', import.meta.url).pathname, stdout: 'pipe', stderr: 'pipe', timeout: 30000,
  })
  const line = run.stdout.toString().split('\n').find(l => l.startsWith('ASSET_ICON_RESULT '))
  if (!line) throw new Error(run.stderr.toString() || run.stdout.toString())
  expect(JSON.parse(line.slice('ASSET_ICON_RESULT '.length))).toEqual({
    bare: { clipRound: true, clipHidden: true, logoCover: true, logoRound: true, noDisc: true, noRing: true, badgeOutsideClip: true },
    default: { clipRound: true, clipHidden: true, logoCover: true, badgeOutsideClip: true },
    sameImgNode: true,
  })
}, 35000)
