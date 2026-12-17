import { existsSync, lstatSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { AlphaReviewCommand, AlphaReviewStatus } from '../shared/alpha-review'
import { ALPHA_REVISION, ALPHA_SHA256, alphaEmulatorBuild } from './alpha-emulator'

type Context = { profile: string; epoch: number; hidden: boolean; historyAllowed: boolean }
function resources(importDir: string) {
  const build = alphaEmulatorBuild(importDir, process.platform, process.arch, null)
  if (!build) return
  const worker = [
    resolve(importDir, '..', 'emulator', 'alpha', 'runner.js'),
    resolve(importDir, '..', '..', '_build', '_alpha-review', 'runner.js'),
  ].find(file => existsSync(file) && lstatSync(file).isFile())
  if (worker) return { worker, dylib: build.path }
}

/** One foreground QA run. Arguments never contain a path from a WebView.
 * Isolate emulator globals, the public test seed and the process environment
 * from the running wallet. Destroy results on wallet/session changes. */
export function createAlphaReviewController(importDir: string) {
  let status: AlphaReviewStatus = { state: 'idle' }
  let owner: { epoch: number; history: boolean } | undefined
  let stop: (() => void) | undefined
  let serial = 0
  const clear = () => {
    ++serial
    stop?.()
    stop = undefined
    status = { state: 'idle' }
    owner = undefined
  }
  async function execute(run: number, files: { worker: string; dylib: string }, profile: string, scope: string) {
    const home = mkdtempSync(join(tmpdir(), 'kk-alpha-review-'))
    try {
      const child = Bun.spawn([process.execPath, files.worker, '--vault', '--profile=' + scope], {
        cwd: home, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore',
        env: { HOME: home, TMPDIR: home, CFFIXED_USER_HOME: home, PATH: '/usr/bin:/bin',
          KK_REVIEW_DATA_ROOT: dirname(profile), KK_EMU_DYLIB: files.dylib },
      })
      stop = () => { if (child.exitCode == null) child.kill() }
      let final: AlphaReviewStatus | undefined
      let partial = ''
      const decoder = new TextDecoder()
      let timer = setTimeout(stop, 60_000)
      try {
        const reader = child.stdout.getReader()
        for (;;) {
          const { value: bytes, done } = await reader.read()
          if (done) break
          if (serial !== run) return
          clearTimeout(timer)
          timer = setTimeout(stop!, 60_000)
          partial += decoder.decode(bytes, { stream: true })
          if (partial.length > 4_194_304) throw new Error('Review report too large')
          let end: number
          while ((end = partial.indexOf('\n')) !== -1) {
            const line = partial.slice(0, end)
            partial = partial.slice(end + 1)
            if (!line.startsWith('{')) continue
            const event = JSON.parse(line) as AlphaReviewStatus
            if (event.state === 'running') status = event
            if (event.state === 'complete' && event.report?.version === 1 && event.report.revision === ALPHA_REVISION &&
                event.report.digest === ALPHA_SHA256) final = event
          }
        }
        const ok = await child.exited === 0
        if (serial === run) status = ok && final ? final : { state: 'failed' }
      } finally {
        clearTimeout(timer)
        if (child.exitCode == null) child.kill()
        await child.exited
      }
    } finally {
      if (serial === run) stop = undefined
      rmSync(home, { recursive: true, force: true })
    }
  }

  const control = (command: AlphaReviewCommand, context: Context): AlphaReviewStatus => {
    if (owner && (owner.epoch !== context.epoch || context.hidden || (owner.history && !context.historyAllowed))) clear()
    if (context.hidden) return { state: 'unavailable' }
    if (command?.action === 'cancel') { clear(); return { state: 'cancelled' } }
    if (command?.action === 'status' && status.state !== 'idle') return status
    const files = resources(importDir)
    if (!files) return { state: 'unavailable' }
    if (command?.action === 'start') {
      if (!['fixtures', 'current', 'all'].includes(command.scope)) throw new Error('Invalid review scope')
      const history = command.scope !== 'fixtures'
      if (history && !context.historyAllowed) throw new Error('Use ClearSign Studio to review history.')
      const profile = basename(context.profile)
      if (history && !['dev', 'canary', 'stable'].includes(profile)) throw new Error('Unsupported KeepKey Desktop profile')
      if (status.state === 'running') return status
      const run = ++serial
      owner = { epoch: context.epoch, history }
      status = { state: 'running', phase: 'Preparing isolated emulator', done: 0, total: 1 }
      void execute(run, files, context.profile, command.scope === 'current' ? profile : command.scope)
        .catch(() => { if (serial === run) status = { state: 'failed' } })
    }
    return status
  }
  return Object.assign(control, { clear })
}
