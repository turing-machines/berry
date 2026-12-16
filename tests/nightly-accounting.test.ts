import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {promisify} from 'node:util'

const execute = promisify(execFile)
const observed = {at: '2026-01-01T00:00:00Z', finalized: true, usage: {usd: '1', budget_estimate_usd: '1',
  pending: 0, completed: 1, unknown: 0, outstanding: 0, unpriced: 0, uncovered: 0, stopped: true}}

test('nightly status replaces a retained observation once and refuses a corrupt report', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-night-status-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const trial = join(directory, 'trials', 'subject')
  await mkdir(trial, {recursive: true})
  const report = join(directory, 'night.json')
  await writeFile(report, JSON.stringify({version: 1, status: 'running', active: ['subject'], estimatedUSD: '1.2',
    trials: [{id: 'subject', usage: observed}]}))
  const status = () => execute(process.execPath, ['scripts/eval-nightly.ts', 'status', directory], {timeout: 15000})
  await writeFile(join(trial, 'manifest.json'), '{')
  const missing = JSON.parse((await status()).stdout)
  assert.equal(missing.estimatedUSD, '1.2')
  assert.deepEqual(missing.active, [{id: 'subject'}])
  await writeFile(join(trial, 'usage.json'), JSON.stringify({...observed, usage: {...observed.usage, usd: '1.045', budget_estimate_usd: '1.045'}}))
  const result = JSON.parse((await status()).stdout)
  assert.equal(result.estimatedUSD, '1.245')
  assert.equal(result.active[0].estimatedUSD, '1.045')
  await writeFile(join(trial, 'usage.json'), 'null')
  await assert.rejects(status(), /Invalid retained Usage observation/)
  await writeFile(report, '{')
  await assert.rejects(status(), /SyntaxError/)
})

test('a later smoke attempt retains unresolved charges from the previous attempt', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-night-smoke-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const previous = join(directory, 'smoke-previous')
  await mkdir(previous)
  // Even the settled case consumes the whole budget, before any trial can launch.
  await writeFile(join(directory, 'plan.json'), JSON.stringify({budgetUSD: '1'}))
  const smoke = () => execute(process.execPath, ['scripts/eval-nightly.ts', 'smoke', directory], {timeout: 15000})
  const trial = {id: 'subject', modelMode: 'live', status: 'pass', usage: observed}
  for (const [entry, expected] of [
    [{...trial, accountingHold: 'Unreadable final model accounting'}, /unresolved model charges/],
    [{...trial, usage: {...observed, usage: {...observed.usage, pending: 1}}}, /unresolved model charges/],
    [trial, /already been spent/],
  ] as const) {
    await writeFile(join(previous, 'night.json'), JSON.stringify({version: 1, finished: observed.at,
      active: [], estimatedUSD: '1', trials: [entry]}))
    await assert.rejects(smoke(), expected)
  }
})
