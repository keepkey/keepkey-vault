#!/usr/bin/env node
import { execFileSync } from 'node:child_process'

// GitHub attaches dependency updates to an unchanged default branch tip.
// A check name alone cannot establish that a job belongs to this workflow.
const [repo, sha] = process.argv.slice(2)
const api = path => JSON.parse(execFileSync('gh', ['api', `repos/${repo}/${path}`],
  { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }))
const { total_count: total, check_runs: checks } = api(`commits/${sha}/check-runs?per_page=100`)
if (!Array.isArray(checks) || !Number.isSafeInteger(total) || total < checks.length) throw new Error('Invalid CI response')
const suites = new Map()
if (checks.some(check => check.name === 'Dependabot' && check.app?.slug === 'github-actions')) {
  const { workflow_runs: runs } = api(`actions/runs?head_sha=${sha}&per_page=100`)
  for (const run of runs) {
    if (run.head_sha === sha && run.event === 'dynamic' && run.path === 'dynamic/dependabot/dependabot-updates'
        && run.actor?.login === 'dependabot[bot]' && Number.isSafeInteger(run.check_suite_id) && Number.isSafeInteger(run.id)) {
      suites.set(run.check_suite_id, run.id)
    }
  }
}
const updates = [], ci = []
for (const check of checks) {
  const run = suites.get(check.check_suite?.id)
  const update = run && check.head_sha === sha && check.name === 'Dependabot' && check.app?.slug === 'github-actions'
    && check.details_url === `https://github.com/${repo}/actions/runs/${run}/job/${check.id}`
  if (update) updates.push(check)
  else ci.push(check)
}
const unready = check => check.status !== 'completed' || !['success', 'neutral', 'skipped'].includes(check.conclusion)
// A truncated page stays truncated after filtering.
console.log([total - updates.length, ci.filter(unready).length, ci.length, updates.length, updates.filter(unready).length].join('\t'))
