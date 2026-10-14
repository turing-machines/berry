import {test} from 'node:test'
import assert from 'node:assert/strict'
import {qualificationReporter} from '../scripts/eval-reporter.ts'
import type {Qualification} from '../evals/qualification.ts'

test('qualification feedback coalesces unchanged saves while preserving phases, child PIDs and terminal identity', () => {
  const rows: object[] = [], reporter = qualificationReporter(value => rows.push(value))
  const report: Qualification = {status: 'running', started: '2026-10-14T00:00:00Z', suite: 'scope.json', steps: []}
  const original = JSON.stringify(report)
  reporter.progress('/trial', report); reporter.progress('/trial', report)
  assert.equal(rows.length, 1)
  assert.equal(JSON.stringify(report), original)
  report.steps.push({name: 'check', status: 'running', started: report.started})
  reporter.progress('/trial', report)
  const step = report.steps[0]!
  step.tests = Array.from({length: 31}, (_, index) => 'tests/selection-' + index + '.test.ts')
  step.pid = 42; step.log = '/trial/check.log'
  reporter.progress('/trial', report); reporter.progress('/trial', report)
  step.status = 'pass'; step.elapsedMs = 600; step.reusedFrom = '/original'
  reporter.progress('/trial', report)
  report.status = 'pass'; report.source = {directory: '/source', hash: 'source-hash', commit: 'source-commit'}
  report.artifact = {directory: '/desktop', identity: 'artifact-hash', packagedFiles: 500}
  reporter.progress('/trial', report); reporter.complete('/trial', report)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows[2], {directory: '/trial', status: 'running', step: {name: 'check', status: 'running', pid: 42, testFiles: 31}})
  assert.deepEqual(rows[3], {directory: '/trial', status: 'running', step: {name: 'check', status: 'pass', pid: 42, elapsedMs: 600, testFiles: 31, reused: true}})
  assert.ok(!JSON.stringify(rows).includes('selection-'))
  assert.deepEqual(rows.at(-1), {directory: '/trial', status: 'pass', reportPath: '/trial/qualification.json',
    source: report.source, artifact: report.artifact, testFiles: undefined, completedCases: undefined})
  assert.equal(step.tests.length, 31, 'The complete original selection stays in the retained report')
})

test('failed and interrupted qualification remain explicit with bounded previews and original complete errors', () => {
  for (const status of ['error', 'interrupted'] as const) {
    const rows: object[] = [], reporter = qualificationReporter(value => rows.push(value)), error = 'original failure '.repeat(1000)
    const report: Qualification = {status: 'running', started: '2026-10-14T00:00:00Z', suite: 'scope.json', steps: [
      {name: 'check', status: 'error', started: '2026-10-14T00:00:00Z', elapsedMs: 500, error, log: '/trial/check.log'},
    ]}
    reporter.progress('/trial', report)
    report.status = status; report.error = error
    reporter.progress('/trial', report); reporter.complete('/trial', report)
    assert.equal(rows.length, 2)
    const latest = rows.at(-1) as {status: string; error: string; reportPath: string}
    assert.equal(latest.status, status)
    assert.equal(latest.error, error.slice(0, 4096))
    assert.equal(latest.reportPath, '/trial/qualification.json')
    assert.equal(report.error, error)
    assert.equal(report.steps[0]!.error, error)
  }
})
