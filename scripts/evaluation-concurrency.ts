import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {guardWorkload} from './workload.ts'
import {snapshot} from '../evals/snapshot.ts'
import {runExperiment} from '../evals/runner.ts'
import {EvidenceReader, writeJson} from '../evals/evidence.ts'
import {lease} from '../evals/lease.ts'
import {prepareDesktop, hostPath} from '../evals/windows/platform.ts'

await guardWorkload()
const [distribution, output, ...extra] = process.argv.slice(2)
if (!distribution || !output || extra.length) throw new Error('Usage: node scripts/evaluation-concurrency.ts <distribution> <new-output-directory>')
const root = process.cwd(), directory = resolve(output)
await mkdir(directory)
const source = await snapshot(root, join(directory, 'source'))
const desktop = {directory: resolve(distribution), node: process.env.BERRY_WINDOWS_NODE ?? 'C:\\Berry\\resources\\runtime\\node\\node.exe'}
const runtime = await prepareDesktop(source.directory, desktop.directory, desktop.node, join(root, 'clients/app/node_modules'))
let release: (() => Promise<void>) | undefined
try {release = await lease('windows-desktop', directory, hostPath(runtime.root))}
catch (error) {if (!(error instanceof Error) || !error.message.startsWith('Evaluation resource is reserved:')) throw error}
const cancellation = new AbortController()
const report: Record<string, unknown> = {source: source.hash, artifact: runtime.identity,
  legacyMutex: release ? 'held-by-witness' : 'held-by-existing-owner', status: 'running'}
await writeJson(join(directory, 'concurrency.json'), report)
try {
  // Each call traverses ordinary artifact preparation and experiment admission.
  // A reintroduced implicit desktop mutex fails immediately, without a long queue.
  const runs = [0, 1].map(index => runExperiment({root, source, desktop, directory: join(directory, 'experiment-' + index),
    scenario: 'evals/scenarios/desktop-smoke.ts', input: {holdMs: 10000}, controlledOnly: true,
    waitResourceMs: 0, signal: cancellation.signal}).then(result => {
      if (result.status !== 'pass') cancellation.abort(new Error('A concurrent desktop experiment failed; retain its original evidence'))
      return result
    }, error => {cancellation.abort(error); throw error}))
  const settled = await Promise.allSettled(runs)
  const results = settled.map(item => {if (item.status === 'rejected') throw item.reason; return item.value})
  report.experiments = results.map(result => ({directory: result.directory, status: result.status}))
  assert.ok(results.every(result => result.status === 'pass'), 'Both actual packaged desktop journeys must pass')
  const intervals = await Promise.all(results.map(async result => {
    const evidence = await EvidenceReader.open(join(result.trials[0]!.directory, 'evidence'))
    const opened = await evidence.json<{at: number; profile: string; url: string; pid: number}>('desktop/launch/1')
    const closed = await evidence.json<{at: number}>('desktop/close/1')
    return {...opened, end: closed.at}
  }))
  report.intervals = intervals
  for (const key of ['profile', 'url', 'pid'] as const) assert.equal(new Set(intervals.map(item => item[key])).size, 2, key)
  const overlapMs = Math.min(...intervals.map(item => item.end)) - Math.max(...intervals.map(item => item.at))
  assert.ok(overlapMs > 0, 'Independent native applications must have overlapping lifetimes')
  Object.assign(report, {status: 'pass', overlapMs})
} catch (error) {
  Object.assign(report, {status: 'error', error: String(error)}); throw error
} finally {
  await writeJson(join(directory, 'concurrency.json'), report)
  await release?.()
}
console.log(JSON.stringify(report))
