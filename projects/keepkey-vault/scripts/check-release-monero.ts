#!/usr/bin/env bun
/** Public packages must be XMR-free even when built in a developer checkout.
 * Pass the directory containing Resources (Contents on macOS) or a Windows signing stage. */
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

export function checkReleaseMonero(root: string) {
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name)
      // Check the name before descent so empty directories and broken links also fail.
      if (/^(?:monero(?:d)?(?:$|[-_.])|libmonero|libkkemu-monero)/i.test(entry.name)) {
        throw new Error(`Unexpected Monero release artifact: ${relative(root, file)}`)
      }
      if (entry.isDirectory()) visit(file)
    }
  }
  visit(root)

  // Check the actual compiler output. A Windows -SkipBuild or -FromStage
  // directory can contain a dev app even if the optional tools were never staged.
  const script = (name: string) => {
    const file = join(root, 'Resources', 'app', name)
    const info = lstatSync(file)
    if (!info.isFile() || !info.size) throw new Error(`Missing release script: ${file}`)
    return readFileSync(file, 'utf8')
  }
  if (!/\bMONERO_FEATURE\s*=\s*false\b/.test(script('bun/index.js'))) {
    throw new Error('Release backend must compile MONERO_FEATURE to false')
  }
  if (script('views/mainview/assets/index.js').includes('setMoneroEnabled')) {
    throw new Error('Release UI still contains the Monero opt-in')
  }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('Usage: bun scripts/check-release-monero.ts <directory containing Resources>')
  checkReleaseMonero(resolve(process.argv[2]))
  console.log('[release] Monero disabled in the backend and UI, no bundled Monero tools')
}
