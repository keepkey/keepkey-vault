/**
 * `make preflight` pin and CI checks, run as written in the Makefile
 * against a stand-in `gh`: the hdwallet pin is a keepkey/hdwallet commit, and
 * a repo without the commit falls back to the fork. Missing or incomplete
 * evidence must never be reported as green.
 */
import { expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const ROOT = new URL('../../../', import.meta.url).pathname
const makefile = readFileSync(join(ROOT, 'Makefile'), 'utf8')
const section = makefile.slice(makefile.indexOf('\techo "4. CI STATUS'), makefile.indexOf('\techo "5. LOCAL BUILD ARTIFACTS"'))
  .split('\n').map((line) => line.replace(/\\$/, '')).join('\n').replaceAll('$$', '$')

test('protocol preflight requires the live upstream release head in Vault, HDWallet and Yarn', () => {
  const canonical = makefile.slice(makefile.indexOf('\techo "3. CANONICAL BRANCHES'), makefile.indexOf('\techo "4. CI STATUS'))
    .split('\n').map(line => line.replace(/\\$/, '')).join('\n').replaceAll('$$', '$')
  expect(canonical).toContain('node scripts/preflight-protocol.mjs || fail=1')
  expect(makefile).toContain('cd modules/hdwallet && yarn install --frozen-lockfile')
  expect(makefile).toContain('bun test __tests__/device-protocol-install.test.ts')
  const dir = mkdtempSync(join(tmpdir(), 'preflight-protocol-'))
  const sha = 'a'.repeat(40)
  const earlier = 'b'.repeat(40)
  const upstream = 'https://github.com/keepkey/device-protocol'
  const spec = `${upstream}.git#${sha}`
  const fork = spec.replace('/keepkey/', '/BitHighlander/')
  const lock = (selector = spec, source = spec) =>
    `"@keepkey/device-protocol@${selector}":\r\n  version "7.14.1"\r\n  resolved "${source}"\r\n`
  function write(name: string, data: string) {
    const path = join(dir, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
  }
  try {
    write('scripts/preflight-protocol.mjs', readFileSync(join(ROOT, 'scripts/preflight-protocol.mjs'), 'utf8'))
    write('.gitmodules', readFileSync(join(ROOT, '.gitmodules'), 'utf8'))
    write('modules/device-protocol/package.json', JSON.stringify({ version: '7.14.1' }))
    // Read the actual .gitmodules with Git, and stub every remote response.
    write('git', `#!/bin/sh
case "$*" in
  'config --file .gitmodules '*) exec "$REAL_GIT" "$@";;
  'ls-remote --exit-code --refs ${upstream} refs/heads/up/release-protocol')
    [ "$CASE" != offline ] || exit 1
    printf '%s\\trefs/heads/up/release-protocol\\n' "${sha}";;
  'ls-tree HEAD modules/device-protocol')
    printf '160000 commit %s\\tmodules/device-protocol\\n' "$PIN";;
  '-C modules/device-protocol rev-parse HEAD') echo "$CHECKOUT";;
  'diff --quiet '*) exit 0;;
  '-C modules/hdwallet diff --quiet '*) [ "$CASE" != dirty ];;
  '-C '*) echo 0;;
  *) exit 2;;
esac
`)
    chmodSync(join(dir, 'git'), 0o755)
    const run = (scenario: string, { pin = sha, checkout = pin, dependency = spec, yarn = lock() } = {}) => {
      write('modules/hdwallet/packages/hdwallet-keepkey/package.json',
        JSON.stringify({ dependencies: { '@keepkey/device-protocol': dependency } }))
      write('modules/hdwallet/yarn.lock', `# yarn lockfile v1\n\n${yarn}\nother@1:\n  resolved "${spec}"\n`)
      const result = Bun.spawnSync(['bash', '-c', `fail=0\n${canonical}\nexit "$fail"`], {
        cwd: dir, env: {
          ...process.env, PATH: `${dir}:${process.env.PATH}`, REAL_GIT: Bun.which('git')!,
          CASE: scenario, PIN: pin, CHECKOUT: checkout,
        },
      })
      const expected = scenario === 'current' ? 0 : 1
      expect(result.exitCode, `${scenario}: ${result.stderr.toString()}`).toBe(expected)
      if (expected === 0) expect(result.stdout.toString()).toContain(`up/release-protocol HEAD ${sha}`)
    }
    run('current')
    run('offline')
    run('dirty')
    run('older pin', { pin: earlier, dependency: spec.replace(sha, earlier), yarn: lock().replaceAll(sha, earlier) })
    run('gitlink drift', { pin: earlier, checkout: sha })
    run('checkout drift', { checkout: earlier })
    run('fork manifest', { dependency: fork })
    run('npm alias', { dependency: 'npm:@bithighlander/device-protocol@7.20.0' })
    run('wrong selector', { yarn: lock(fork) })
    run('wrong resolved source', { yarn: lock(spec, fork) })
    run('missing resolved source', { yarn: lock().split('  resolved')[0] })
    run('duplicate', { yarn: lock() + '\n' + lock(fork) })
    run('wrong version', { yarn: lock().replace('7.14.1', '7.20.0') })
    write('.gitmodules', readFileSync(join(ROOT, '.gitmodules'), 'utf8').replace('up/release-protocol', 'master'))
    run('wrong branch')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}, 20000)

const fixtureChecks = (count: number, failures = 0, total = count) => JSON.stringify({
  total_count: total,
  check_runs: Array.from({ length: count }, (_, i) => ({ status: 'completed', conclusion: i < failures ? 'failure' : 'success' })),
})

// The fork has no copy of the pinned commit: gh prints the 422 body and exits 1.
const FAKE_GH = `#!/bin/sh
case "$2" in
  repos/BitHighlander/hdwallet/*) echo '{"message":"No commit found for SHA","status":"422"}'; exit 1;;
  repos/keepkey/hdwallet/*) echo '${fixtureChecks(3)}';;
  *) echo '${fixtureChecks(1)}';;
esac
`

test('preflight CI status checks the hdwallet pin on keepkey/hdwallet', () => {
  expect(section).toContain('echo "4. CI STATUS')
  const bin = mkdtempSync(join(tmpdir(), 'preflight-gh-'))
  try {
    writeFileSync(join(bin, 'gh'), FAKE_GH)
    chmodSync(join(bin, 'gh'), 0o755)
    const run = Bun.spawnSync(['bash', '-c', `fail=0\n${section}\necho "FAIL=$fail"`], {
      cwd: ROOT, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    })
    const out = run.stdout.toString()
    expect(out).toContain('✅ modules/hdwallet: 3/3 green')
    expect(out).not.toContain('FAILED')
    expect(out).toContain('FAIL=0')
  } finally {
    rmSync(bin, { recursive: true, force: true })
  }
}, 20000)

function runCi(fakeGh: string, extraEnv: Record<string, string> = {}): string {
  const bin = mkdtempSync(join(tmpdir(), 'preflight-gh-'))
  try {
    writeFileSync(join(bin, 'gh'), fakeGh)
    chmodSync(join(bin, 'gh'), 0o755)
    const run = Bun.spawnSync(['bash', '-c', `fail=0\n${section}\necho "FAIL=$fail"`], {
      cwd: ROOT, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...extraEnv },
    })
    expect(run.exitCode).toBe(0)
    return run.stdout.toString()
  } finally { rmSync(bin, { recursive: true, force: true }) }
}

test.each([
  ['queued', null, 1], ['in_progress', null, 1],
  ['completed', 'failure', 1], ['completed', 'cancelled', 1],
  ['completed', 'timed_out', 1], ['completed', 'action_required', 1],
  ['completed', 'success', 0], ['completed', 'neutral', 0], ['completed', 'skipped', 0],
])('preflight evaluates the actual check JSON (%s / %s)', (status, conclusion, expectedFail) => {
  const dir = mkdtempSync(join(tmpdir(), 'preflight-checks-'))
  try {
    const fixture = join(dir, 'checks.json')
    writeFileSync(fixture, JSON.stringify({ total_count: 1, check_runs: [{ status, conclusion }] }))
    const out = runCi('#!/bin/sh\ncat "$TEST_CHECKS_FILE"\n', { TEST_CHECKS_FILE: fixture })
    expect(out).toContain(`FAIL=${expectedFail}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}, 20000)

test.each([
  ['pending, cancelled, timed out or failed', fixtureChecks(3, 1)],
  ['no checks', fixtureChecks(0)],
  ['truncated check list', fixtureChecks(100, 0, 101)],
])('preflight rejects %s CI evidence', (_, counts) => {
  const out = runCi(`#!/bin/sh\necho '${counts}'\n`)
  expect(out).toContain('FAIL=1')
  expect(out).not.toContain('green')
}, 20000)

test('GitHub API failures cannot become all green', () => {
  const out = runCi(`#!/bin/sh\necho '{"message":"rate limit exceeded"}'\nexit 1\n`)
  expect(out).toContain('CI unavailable')
  expect(out).toContain('FAIL=1')
  expect(out).not.toContain('green')
}, 20000)

test('a commit with no canonical checks can use its fork checks', () => {
  const out = runCi(`#!/bin/sh
case "$2" in
  repos/keepkey/hdwallet/*) echo '${fixtureChecks(0)}';;
  *) echo '${fixtureChecks(3)}';;
esac
`)
  expect(out).toContain('✅ modules/hdwallet: 3/3 green')
  expect(out).toContain('FAIL=0')
}, 20000)

test('only verified Dependabot updates warn and they cannot count as CI evidence', () => {
  const check = { name: 'Dependabot', id: 7, app: { slug: 'github-actions' }, check_suite: { id: 8 },
    head_sha: 'SHA', details_url: 'https://github.com/REPO/actions/runs/9/job/7', status: 'completed', conclusion: 'failure' }
  const run = { id: 9, check_suite_id: 8, head_sha: 'SHA', event: 'dynamic', actor: { login: 'dependabot[bot]' },
    path: 'dynamic/dependabot/dependabot-updates' }
  const evaluate = (patch = {}, ci = true) => {
    const checks = ci ? [check, { status: 'completed', conclusion: 'success' }] : [check]
    return runCi(`#!/bin/sh
repo=$(echo "$2" | cut -d/ -f2-3)
sha=$(echo "$2" | sed -E 's|.*commits/([^/]+)/.*|\\1|;s|.*head_sha=([^&]+).*|\\1|')
case "$2" in
  */actions/runs*) echo '${JSON.stringify({ workflow_runs: [{ ...run, ...patch }] })}';;
  *) echo '${JSON.stringify({ total_count: checks.length, check_runs: checks })}';;
esac | sed "s|SHA|$sha|g;s|REPO|$repo|g"
`)
  }
  const verified = evaluate()
  expect(verified).toContain('1/1 Dependabot update jobs failed or incomplete')
  expect(verified).toContain('FAIL=0')
  expect(evaluate({}, false)).toContain('FAIL=1')
  expect(evaluate({ path: '.github/workflows/ci.yml' })).toContain('FAIL=1')
  expect(evaluate({ check_suite_id: 10 })).toContain('FAIL=1')
  expect(evaluate({ head_sha: 'wrong' })).toContain('FAIL=1')
}, 45000)

const typecheckSection = makefile.slice(makefile.indexOf('\techo "7. VAULT TYPECHECK'), makefile.indexOf('\techo "════════', makefile.indexOf('\techo "7. VAULT TYPECHECK')))
  .split('\n').map(line => line.replace(/\\$/, '')).join('\n').replaceAll('$$', '$')

test.each([
  ['clean compiler run', '', 0, 0, null],
  ['existing file diagnostics', 'src/old.ts(1,1): error TS2322: Existing error', 2, 0, null],
  ['global missing minimatch types', "error TS2688: Cannot find type definition file for 'minimatch'.", 2, 1, null],
  ['missing compiler', 'tsc: command not found', 127, 1, null],
  ['compiler crash', 'internal compiler error', 1, 1, null],
  ['diagnostics above the recorded count', 'src/a.ts(1,1): error TS2322: One\nsrc/b.ts(1,1): error TS2322: Two', 2, 0, '⚠️  2 type errors; recorded baseline is 1.'],
])('preflight typecheck handles %s', (_, output, status, expectedFail, expectedWarning) => {
  const bin = mkdtempSync(join(tmpdir(), 'preflight-tsc-'))
  try {
    writeFileSync(join(bin, '.typecheck-baseline'), '1')
    // The gate runs the project's installed compiler, never one resolved by npx.
    const tsc = join(bin, 'node_modules', '.bin', 'tsc')
    mkdirSync(dirname(tsc), { recursive: true })
    writeFileSync(tsc, '#!/bin/sh\nprintf "%s\\n" "$TEST_TSC_OUTPUT"\nexit "$TEST_TSC_STATUS"\n')
    chmodSync(tsc, 0o755)
    const script = typecheckSection.replaceAll('$(PROJECT_DIR)', bin)
    const run = Bun.spawnSync(['bash', '-c', `fail=0\n${script}\necho "FAIL=$fail"`], {
      cwd: ROOT, env: { ...process.env, TEST_TSC_OUTPUT: output, TEST_TSC_STATUS: String(status) },
    })
    const out = run.stdout.toString()
    expect(run.exitCode).toBe(0)
    expect(out).toContain(`FAIL=${expectedFail}`)
    if (expectedWarning) expect(out).toContain(expectedWarning)
    if (status !== 0) expect(out).not.toContain('✅ clean')
  } finally { rmSync(bin, { recursive: true, force: true }) }
})
