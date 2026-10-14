import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm, stat} from 'node:fs/promises'
import {createServer} from 'node:net'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {apiCases, desktopCases} from '../evals/nightly/catalog.ts'
import {coverage, coverageSummary} from '../evals/nightly/coverage.ts'
import type {NightResult} from '../evals/nightly/runner.ts'
import {scenario} from '../evals/scenario.ts'
import infrastructure from '../evals/fixtures/infrastructure.ts'
import {runTrial} from '../evals/runner.ts'
import {snapshot} from '../evals/snapshot.ts'

test('the entire executable catalog maps to reviewed obligations without turning association into acceptance', () => {
  const trials: NightResult[] = [...apiCases, ...desktopCases].map(item => ({...item, directory: '', boundary: 'unobserved', modelMode: 'unobserved', status: 'not-run'}))
  const summary = coverageSummary(trials)
  assert.equal(summary.machineObligations, 35)
  assert.equal(summary.mappedMachineObligations, summary.machineObligations)
  assert.equal(summary.selectedMachineObligations, summary.machineObligations)
  assert.equal(summary.passedMachineObligations, 0)
  assert.deepEqual(summary.unmappedCases, [])
  assert.deepEqual(summary.externalGaps, ['external Terminal-Bench operation'])
  const complete = trials.map(item => ({...item, status: 'pass' as const}))
  assert.equal(coverageSummary(complete).passedMachineObligations, 0, 'Status alone cannot replace required assessments')
  const graded: NightResult[] = complete.map(item => ({...item, report: {id: item.id, variant: 'fixture', status: 'pass', errors: [], elapsedMs: 1,
    assessment: {id: 'assessment', evidence: 'retained', revision: 'fixture', at: 'fixture', status: 'pass',
      grades: [{id: 'required', version: '1', required: true, status: 'pass', explanation: 'fixture', evidence: ['fixture']}]}}}))
  assert.equal(coverageSummary(graded).passedMachineObligations, 35)
  const retained = graded.map(item => item.id === 'model-configuration' ? {...item, accountingHold: 'Unknown charge'} : item)
  assert.equal(coverageSummary(retained).passedMachineObligations, 34)
  assert.equal(coverage(graded.filter(item => item.id !== 'context-retention')).find(row => row.capability.startsWith('context selection'))!.status, 'partial-selection')
  const failedRound: NightResult = {...graded.find(item => item.id === 'workflows-operations')!, id: 'workflows-operations.round-2', family: 'workflows-operations', round: 2, status: 'fail'}
  assert.ok(coverageSummary([...graded, failedRound]).passedMachineObligations < 35, 'A later failed variant stays in the family result')
})

test('host Docker resources are refused for live subjects and changed or absent socket identities', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async t => {
  assert.throws(() => scenario({...infrastructure, modelMode: 'live'}), /Invalid evaluation scenario/)
  assert.throws(() => scenario({...infrastructure, boundary: 'api'}), /Invalid evaluation scenario/)
  const root = await mkdtemp(join(tmpdir(), 'berry-resource-admission-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const socket = join(root, 'controlled.sock'), server = createServer()
  await new Promise<void>(resolve => server.listen(socket, resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const info = await stat(socket), docker = {socket, device: info.dev, inode: info.ino}
  const source = await snapshot(process.cwd(), join(root, 'source'))
  const options = {scenario: 'evals/fixtures/infrastructure.ts', environment: {OPENROUTER_API_KEY: 'controlled-provider-key', SERPER_API_KEY: 'controlled-search-key'}, requireIsolation: true}
  await assert.rejects(runTrial(source, join(root, 'absent'), options), /requires a prepared Docker resource/)
  await assert.rejects(runTrial(source, join(root, 'changed'), {...options, docker: {...docker, inode: docker.inode + 1}}), /socket changed/)
  const result = await runTrial(source, join(root, 'admitted'), {...options, docker})
  assert.equal(result.status, 'pass', JSON.stringify(result))
})
