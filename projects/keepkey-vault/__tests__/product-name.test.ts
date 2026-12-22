// The product is "KeepKey Desktop", never "Vault" or "KeepKey Vault"
// (PRODUCT_TRUTH.md §2, renamed 2026-09-24). This fails on any English UI
// string or customer-facing source string that says "Vault", unless the
// allowlist below explains why that "Vault" is not the product name.
// Console logs are skipped; so are code identifiers (com.keepkey.vault,
// keepkey-vault, vaultView), which never match the capitalised word.
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const app = path.join(import.meta.dir, '..')
const VAULT = /\bVault\b/

/** Where "Vault" is allowed. `file` limits an entry to one source file. */
const ALLOWED: { why: string; text: RegExp; file?: string }[] = [
  // Features named "vault", not the app.
  { why: 'BIP-85 Seed Vault feature', text: /\bSeed Vault\b/ },
  { why: 'the passwords and seed vault menu', text: /\bVault (?:tools|menu)\b/ },
  { why: 'plural: shared multisig vault accounts', text: /\bVaults\b/ },
  { why: 'label of a multisig vault, THORChain/Maya inbound vault or Solana program account', text: /^Vault(?: ·)?$/ },
  { why: 'a shared multisig (Safe) vault account and its parts',
    text: /^(?:Bitcoin )?Vault (?:owners?|owner configuration|configuration|identit(?:y|ies)|portfolio|valuation|balances?|token|response|review|accounts?|address|Address|name|type|asset|is no longer registered|approval|verification|certificates|network)\b/ },
  { why: 'default label of a Bitcoin multisig vault', text: /^Bitcoin Vault $/, file: 'src/bun/vault-addressbook.ts' },
  { why: 'the assets a multisig vault manages', text: /^Assets managed by Vault \(CAIP-19\)$/ },
  { why: 'a THORChain vault address checked by ClearSign', text: /^Vault \$\{\} was not checked against/ },
  { why: 'third-party contract name', text: /^CoW Protocol Vault Relayer$/ },
  // The macOS bundle is still "KeepKey Vault.app" (renaming it is an owner decision);
  // these strings name that installed app or are identifiers other services see.
  { why: 'macOS bundle name', text: /KeepKey Vault\.app/ },
  { why: 'two installed copies, named by the bundle', text: /KeepKey Vault/, file: 'src/bun/legacy-app-cleanup.ts' },
  // macOS titles the app menu with the bundle name whatever label it is given.
  { why: 'legacy-copy dialog title and the app menu, named by the bundle', text: /^KeepKey Vault$/, file: 'src/bun/index.ts' },
  { why: 'System Settings lists the app by its bundle name', text: /\(listed as KeepKey Vault\)/, file: 'src/bun/volume-images.ts' },
  { why: 'the agent prompt names what the app may still show', text: /may still show 'KeepKey Vault'/, file: 'src/shared/browser-agent-prompt.ts' },
  { why: 'WalletConnect dapp metadata name (identifier)', text: /^KeepKey Vault$/, file: 'src/bun/walletconnect.ts' },
  { why: 'Safe transaction service origin (identifier)', text: /^KeepKey Vault$/, file: 'src/bun/safe-transaction-service.ts' },
]
const allowed = (text: string, file?: string) => ALLOWED.some(a => a.text.test(text) && (!a.file || a.file === file))

const flat = (obj: any, prefix = ''): [string, string][] => Object.entries(obj).flatMap(([k, v]) =>
  typeof v === 'string' ? [[prefix + k, v] as [string, string]] : flat(v, `${prefix}${k}.`))
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])

function sourceStrings(file: string): string[] {
  const source = fs.readFileSync(file, 'utf8')
  if (!VAULT.test(source)) return []
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const found: string[] = []
  const isLog = (node: ts.Node) => {
    for (let p = node.parent; p; p = p.parent) if (ts.isCallExpression(p) && /^console\./.test(p.expression.getText(ast))) return true
    return false
  }
  const visit = (node: ts.Node) => {
    let text: string | undefined
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) text = node.text
    else if (ts.isTemplateExpression(node)) text = node.head.text + node.templateSpans.map(s => '${}' + s.literal.text).join('')
    if (text && VAULT.test(text) && !isLog(node)) found.push(text)
    if (!ts.isTemplateExpression(node)) ts.forEachChild(node, visit)
  }
  visit(ast)
  return found
}

describe('product name: KeepKey Desktop, never Vault', () => {
  test('English UI strings', () => {
    const dir = path.join(app, 'src/mainview/i18n/locales/en')
    const offenders = fs.readdirSync(dir).filter(f => f.endsWith('.json')).flatMap(f =>
      flat(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
        .filter(([, v]) => VAULT.test(v) && !allowed(v))
        .map(([k, v]) => `${f}:${k}: ${v}`))
    expect(offenders).toEqual([])
  })

  test('customer-facing source strings', () => {
    const offenders = walk(path.join(app, 'src'))
      .filter(f => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.includes('/locales/'))
      .flatMap(f => {
        const rel = path.relative(app, f)
        return sourceStrings(f).filter(s => !allowed(s, rel)).map(s => `${rel}: ${s}`)
      })
    expect(offenders).toEqual([])
  }, 60_000) // parses every source file that says "Vault"; slow on a loaded machine

  test('the window title and the Developer Center API docs', () => {
    const html = fs.readFileSync(path.join(app, 'src/mainview/index.html'), 'utf8').replace(/<[^>]+>/g, '\n')
    const swagger = flat(JSON.parse(fs.readFileSync(path.join(app, 'src/bun/swagger.json'), 'utf8')))
    const offenders = [
      ...html.split('\n').filter(line => VAULT.test(line) && !allowed(line.trim())).map(line => `index.html: ${line.trim()}`),
      ...swagger.filter(([, v]) => VAULT.test(v) && !allowed(v)).map(([k, v]) => `swagger.json:${k}: ${v}`),
    ]
    expect(offenders).toEqual([])
  })

  test('control: the product-name uses are caught', () => {
    for (const text of ['Welcome to KeepKey Vault', 'No network — Vault is offline.', 'Update Vault before sending ZEC.', 'The Vault could not decode'])
      expect(allowed(text, 'src/mainview/App.tsx')).toBe(false)
    expect(allowed('KeepKey Vault', 'src/mainview/components/TopNav.tsx')).toBe(false)
  })
})
