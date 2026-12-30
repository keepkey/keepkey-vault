import { statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

// Local file dependencies are copied directly from a checkout. Keep repository
// internals, local credentials and developer logs out of both dependency passes.
const developmentOnly = new Set([
  '.git', '.gitmodules', '.gitattributes', '.gitignore', '.hg', '.svn',
  '.turbo', '.history', '.husky', '.claude', '.eslintcache', '.npmrc', '.yarnrc', '.yarnrc.yml',
])

export function packageExternal(source: string): boolean {
  const name = basename(source).toLowerCase()
  // proto-tx-builder loads the nested checkout's JS codec, never the website artwork.
  if (name === 'public' && basename(dirname(source)) === 'osmosis-frontend') return false
  return !developmentOnly.has(name) && name !== '.env' && !name.startsWith('.env.')
}

export function assertOsmosisCodec(modules: string) {
  const path = join(modules, '@keepkey/proto-tx-builder/osmosis-frontend/src/proto/generated/codecimpl.js')
  const codec = statSync(path, { throwIfNoEntry: false })
  if (!codec?.isFile() || !codec.size) {
    throw new Error('Missing Osmosis transaction codec. Run git -C modules/proto-tx-builder submodule update --init osmosis-frontend and rebuild.')
  }
}
