import { basename } from 'node:path'

// Local file dependencies are copied directly from a checkout. Keep repository
// internals, local credentials and developer logs out of both dependency passes.
const developmentOnly = new Set([
  '.git', '.gitmodules', '.gitattributes', '.gitignore', '.hg', '.svn',
  '.turbo', '.history', '.husky', '.claude', '.eslintcache', '.npmrc', '.yarnrc', '.yarnrc.yml',
])

export function packageExternal(source: string): boolean {
  const name = basename(source).toLowerCase()
  return !developmentOnly.has(name) && name !== '.env' && !name.startsWith('.env.')
}
