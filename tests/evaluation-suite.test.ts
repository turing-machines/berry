import assert from 'node:assert/strict'
import {test, before, after} from 'node:test'
import {mkdtemp, rm, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {suite, planSuite} from '../evals/suite.ts'
import {snapshot, type Snapshot} from '../evals/snapshot.ts'
import {runExperiment} from '../evals/runner.ts'
import {EvidenceReader} from '../evals/evidence.ts'

const root = await mkdtemp(join(tmpdir(), 'berry-suite-test-'))
const witness = 'evals/fixtures/lifecycle.ts'
let source: Snapshot
before(async () => {source = await snapshot(process.cwd(), join(root, 'source'))})
after(async () => {await rm(root, {recursive: true, force: true})})

test('suite planning validates the full selection without opening a subject', async () => {
  for (const value of [{}, {description: 'Empty', cases: []}, {description: 'Unknown', cases: [{scenario: witness}], retries: 4},
    {description: 'Escape', cases: [{scenario: '../private.ts'}]}, {description: 'Wrong input', cases: [{scenario: witness, input: []}]}])
    assert.throws(() => suite(value))
  const selected = suite({description: 'Positive and negative lifecycle cases', cases: [{scenario: witness}, {scenario: witness, input: {mode: 'fail'}}]})
  const plan = await planSuite(source.directory, selected)
  assert.equal(plan.cases.length, 2)
  assert.equal(plan.providerCredentials, false)
  assert.equal(plan.retries, 0)
  assert.equal(plan.desktop, false)
  const tests = ['tests/evaluation-suite.test.ts']
  assert.deepEqual((await planSuite(source.directory, suite({...selected, tests}))).tests, tests)
  for (const invalid of [[], [...tests, ...tests], ['../outside.test.ts'], ['--test'], [23]])
    assert.throws(() => suite({...selected, tests: invalid}), /Suite tests/)
  await assert.rejects(planSuite(source.directory, suite({...selected, tests: ['tests/absent.test.ts']})), {code: 'ENOENT'})
  await assert.rejects(planSuite(source.directory, suite({description: 'Paid task', cases: [{scenario: 'evals/scenarios/conversation.ts'}]})), /live models/)
})

test('one captured source serves isolated cases and stops at the original failure without a retry', async () => {
  const result = await runExperiment({root: process.cwd(), source, directory: join(root, 'batch'), scenario: witness,
    controlledOnly: true, stopOnFailure: true, environment: {OPENROUTER_API_KEY: 'must-not-reach-subject'},
    cases: [{scenario: witness}, {scenario: witness, input: {mode: 'fail'}}, {scenario: witness}]})
  assert.equal(result.requested, 3)
  assert.equal(result.status, 'fail')
  assert.deepEqual(result.trials.map(trial => trial.status), ['pass', 'fail'])
  const owners = []
  for (const trial of result.trials) {
    const manifest = JSON.parse(await readFile(join(trial.directory, 'manifest.json'), 'utf8'))
    assert.equal(manifest.source.hash, source.hash)
    assert.equal(manifest.source.directory, source.directory)
    assert.equal(await readFile(join(trial.directory, 'cleaned'), 'utf8'), 'yes')
    const evidence = await EvidenceReader.open(join(trial.directory, 'evidence'))
    assert.equal((await evidence.json<{providerCredentialPresent: boolean}>('result')).providerCredentialPresent, false)
    owners.push((await evidence.json<{owner: string}>('result')).owner)
    assert.ok(!(await readFile(join(trial.directory, 'worker.log'), 'utf8')).includes('must-not-reach-subject'))
  }
  assert.equal(new Set(owners).size, 2)
  const report = JSON.parse(await readFile(join(result.directory, 'experiment.json'), 'utf8'))
  assert.equal(report.status, 'fail')
  assert.ok(report.preparationMs >= 0 && report.elapsedMs >= report.preparationMs)
  assert.equal(report.active, undefined)
})

test('invalid later cases and edited prepared sources refuse before any earlier case executes', async () => {
  const directory = join(root, 'refused')
  await assert.rejects(runExperiment({root: process.cwd(), source, directory, scenario: witness, controlledOnly: true,
    cases: [{scenario: witness}, {scenario: 'evals/scenarios/conversation.ts'}]}), /Live evaluation/)
  await assert.rejects(readFile(join(directory, 'trials/001/manifest.json')), {code: 'ENOENT'})
  const path = join(source.directory, witness), original = await readFile(path)
  await writeFile(path, Buffer.concat([original, Buffer.from('\n// Changed after capture\n')]))
  try {
    await assert.rejects(runExperiment({root: process.cwd(), source, directory: join(root, 'changed'), scenario: witness}), /Prepared source changed/)
  } finally {await writeFile(path, original)}
})

test('a complete controlled selection has a terminal report with every requested case', async () => {
  const result = await runExperiment({root: process.cwd(), source, directory: join(root, 'pass'), scenario: witness,
    controlledOnly: true, cases: [{scenario: witness}, {scenario: witness, input: {note: 'independent input'}}]})
  assert.equal(result.status, 'pass')
  assert.equal(result.trials.length, result.requested)
  assert.equal(result.counts.pass, 2)
})

test('an evaluator error stops ordinary repetitions while a quality failure remains an observation', async () => {
  for (const [mode, attempted] of [['exercise-error', 1], ['fail', 2]] as const) {
    const result = await runExperiment({root: process.cwd(), source, directory: join(root, mode), scenario: witness,
      repetitions: 2, input: {mode}})
    assert.equal(result.status, 'fail')
    assert.equal(result.requested, 2)
    assert.equal(result.trials.length, attempted)
    assert.equal(await readFile(join(result.trials[0]!.directory, 'cleaned'), 'utf8'), 'yes')
    if (mode === 'exercise-error') assert.match(result.trials[0]!.errors[0]!.message, /Injected exercise failure/)
  }
})
