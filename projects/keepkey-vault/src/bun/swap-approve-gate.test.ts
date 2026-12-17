import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

// ERC-20 approve signing must go through ctx.wrapSign, not the wallet directly.
// On the emulator wrapSign is what raises the Confirm/Reject buttons and writes
// the DebugLinkDecision; a bare wallet.ethSignTx() leaves the firmware blocked
// in confirm_helper with no clickable approve button.
describe('swap ERC-20 approve confirm gate', () => {
  const src = readFileSync(new URL('./swap.ts', import.meta.url), 'utf8')

  // Inspect both callback bodies, including the nested retry helper. A check
  // for a particular arrow-function spelling misses calls in conditional arms.
  test('both approval routes keep every wallet signing call inside their confirm callback', () => {
    const tree = ts.createSourceFile('swap.ts', src, ts.ScriptTarget.Latest, true)
    const wrappers = new Set<ts.CallExpression>()
    const callsOutside: number[] = []

    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'ethSignTx' && node.expression.expression.getText(tree) === 'wallet') {
        let owner: ts.CallExpression | undefined
        for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
          if (!ts.isArrowFunction(n) && !ts.isFunctionExpression(n)) continue
          const call: ts.Node = n.parent
          if (!ts.isCallExpression(call) || call.arguments[0] !== n || call.expression.getText(tree) !== 'wrapSign') continue
          const options = call.arguments[1]
          if (options && ts.isObjectLiteralExpression(options) && options.properties.some(prop =>
            ts.isPropertyAssignment(prop) && prop.name.getText(tree) === 'operation'
              && ts.isStringLiteral(prop.initializer) && prop.initializer.text === 'erc20Approve'
          )) owner = call
          break
        }
        if (owner) wrappers.add(owner)
        else callsOutside.push(tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1)
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
    expect(callsOutside).toEqual([])
    expect(wrappers.size).toBe(2)
  })

  test('both approve sites tag the op so the emulator labels the prompt', () => {
    expect(src.match(/operation: 'erc20Approve'/g)?.length).toBe(2)
  })
})
