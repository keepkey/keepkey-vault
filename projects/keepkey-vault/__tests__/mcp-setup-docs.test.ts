/** Agents add KeepKey Desktop's MCP server once, at user scope and without a
 *  header, then sign in with /mcp; the header path stays as a fallback. */
import { afterAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
mock.module('@keepkey/hdwallet-keepkey-nodehid', () => ({ HIDKeepKeyAdapter: class {} }))
const dir = mkdtempSync(join(tmpdir(), 'vault-mcp-setup-docs-'))
mock.module('electrobun/main', () => ({ Utils: { paths: { userData: dir } } }))
mock.module('electrobun/main/utils', () => ({ paths: { userData: dir } }))
mock.module('electrobun/bun', () => ({ Utils: { paths: { userData: dir } } }))
const { getSwaggerUiHtml } = await import('../src/bun/rest-api')
const { BROWSER_AGENT_PROMPT } = await import('../src/shared/browser-agent-prompt')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('docs and the agent prompt add the server without a header, at user scope', () => {
  const cmd = 'claude mcp add --transport http --scope user keepkey http://localhost:1646/mcp'
  for (const text of [BROWSER_AGENT_PROMPT, getSwaggerUiHtml().replace(/<[^>]+>/g, '').replace(/&mdash;/g, '—').replace(/\s+/g, ' ')]) {
    expect(text).toContain(cmd)
    expect(text).toContain('/mcp')
    expect(text).toMatch(/approve the request in KeepKey Desktop/i)
    // The header path stays, as a fallback with a stable name and clientId.
    expect(text).toMatch(/fallback/i)
    expect(text).toContain('clientId')
  }
  expect(BROWSER_AGENT_PROMPT).not.toMatch(/Authentication is Authorization: Bearer/)
})
