import { describe, expect, test } from 'bun:test'
import { parseDashboardTile, safeUrl, MAX_LINKS } from '../src/shared/dashboard-tiles'

const base = { id: 't1', position: 0, w: 2, h: 1, config: { kind: 'token', caip: 'eip155:1/erc20:0xabc' } }

describe('dashboard tiles', () => {
  test('accepts each kind and fills defaults', () => {
    for (const config of [base.config, { kind: 'address', networkId: 'eip155:1', address: '0xabc' }, { kind: 'keepkey', deviceId: 'd1' }, { kind: 'vault', vaultId: 'v1' }]) {
      const r = parseDashboardTile({ ...base, config })
      expect(r.ok).toBe(true)
      if (r.ok) expect(r.tile).toMatchObject({ label: '', notes: '', links: [], config })
    }
  })
  test('links are http(s) only, so a saved link is never a script or file', () => {
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'ftp://x.y', 'not a url', '']) {
      expect(safeUrl(url)).toBeNull()
      expect(parseDashboardTile({ ...base, links: [{ title: 'x', url, kind: 'link' }] }).ok).toBe(false)
    }
    expect(safeUrl('https://dexscreener.com/solana/abc')).toBe('https://dexscreener.com/solana/abc')
    expect(parseDashboardTile({ ...base, links: [{ title: 'Trade', url: 'https://jup.ag', kind: 'trade' }] }).ok).toBe(true)
  })
  test('rejects bad sizes, ids, kinds, limits and unknown config', () => {
    const bad = (patch: any) => expect(parseDashboardTile({ ...base, ...patch }).ok).toBe(false)
    bad({ w: 0 }); bad({ h: 5 }); bad({ w: 1.5 }); bad({ id: 'a b' }); bad({ id: '' }); bad({ position: -1 })
    bad({ label: 'x'.repeat(61) }); bad({ notes: 'x'.repeat(2001) })
    bad({ links: Array.from({ length: MAX_LINKS + 1 }, () => ({ title: 'a', url: 'https://a.b', kind: 'link' })) })
    bad({ links: [{ title: 'a', url: 'https://a.b', kind: 'other' }] })
    bad({ config: { kind: 'wallet', id: 'x' } }); bad({ config: { kind: 'token' } }); bad({ config: undefined })
    expect(parseDashboardTile(null).ok).toBe(false)
  })
})
