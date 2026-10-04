import {test, before, after} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync, spawn} from 'node:child_process'
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {parse} from 'yaml'
import {snapshot, type Snapshot} from '../evals/snapshot.ts'
import {profileAssembly, nightlyConnections} from '../evals/profile.ts'
import {faultCases} from '../evals/nightly/catalog.ts'
import {remainingUSD, runNight, verifySource, type NightPlan} from '../evals/nightly/runner.ts'
import {identity, alive} from '../evals/nightly/process.ts'
import {digest, Evidence, EvidenceReader, writeJson} from '../evals/evidence.ts'
import {trajectoryGrader} from '../evals/graders/trajectory.ts'
import {limits, program, setup} from './helpers.ts'

const root = await mkdtemp(join(tmpdir(), 'berry-nightly-test-'))
let source: Snapshot
before(async () => {source = await snapshot(process.cwd(), join(root, 'source'))})
after(async () => {await rm(root, {recursive: true, force: true})})
const plan = (cases = faultCases): NightPlan => ({version: 1, source, resource: 'nightly-test', resourceDirectory: join(root, 'leases'),
  durationMs: 180000, budgetUSD: '300', minimumFreeBytes: 0, cases})

test('source capture excludes gitlinks and private cloud repositories while preserving ordinary dirty source', async () => {
  const directory = join(root, 'gitlink-fixture'); await mkdir(directory)
  const git = (...args: string[]) => execFileSync('git', args, {cwd: directory, encoding: 'utf8'})
  git('init', '-q'); await writeFile(join(directory, 'subject.ts'), 'first')
  git('add', 'subject.ts'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
  git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD').trim()},cloud`)
  await mkdir(join(directory, 'cloud')); await writeFile(join(directory, 'cloud/private.txt'), 'private research')
  await writeFile(join(directory, 'subject.ts'), 'dirty')
  const result = await snapshot(directory, join(root, 'captured-gitlink'))
  assert.deepEqual(Object.keys(result.files), ['subject.ts'])
  assert.equal(await readFile(join(result.directory, 'subject.ts'), 'utf8'), 'dirty')
})

test('evaluation selection pins generation and classification before compilation without changing shipped defaults', async () => {
  const directory = join(root, 'profile'); await mkdir(directory)
  const original = await readFile('assemblies/assistant.yaml', 'utf8')
  const output = await profileAssembly('assemblies/assistant.yaml', directory, {models: 'deepseek-flash', budgetUSD: '300'})
  const selected = parse(await readFile(output, 'utf8'))
  assert.deepEqual(selected.models.connections, [...nightlyConnections])
  assert.ok(!selected.permissions.some((name: string) => name.includes('gpt-') || name.includes('claude')))
  assert.deepEqual(selected.limits, parse(original).limits)
  assert.equal(await readFile('assemblies/assistant.yaml', 'utf8'), original)
})

test('profile grading rejects another connection or another reported model even when the task completed', async () => {
  for (const [index, connection, model, expected] of [
    [0, 'openrouter-deepseek-v4.1-flash', 'deepseek/deepseek-v4.1-flash', 'pass'],
    [1, 'another-connection', 'deepseek/deepseek-v4.1-flash', 'fail'],
    [2, 'openrouter-deepseek-v4.1-flash', 'another/model', 'fail'],
  ] as const) {
    const fixture = await setup([program(({state, results}) => state === null
      ? {state: true, consume: [], calls: [{target: connection}]}
      : {state: true, consume: results.map(item => item.id), calls: [], result: {status: 'completed', content: []}}),
    {id: connection, version: 'fixture', tool: {definition: {name: 'generate', description: 'Controlled model observation'},
      execute: async () => ({isError: false, content: {metadata: {model}, usage: {prompt_tokens: 1, completion_tokens: 1}}})}}])
    try {
      await fixture.control.run(await fixture.control.start('main', null, [connection], limits))
      const path = join(root, 'profile-grade-' + index), evidence = new Evidence(path, 1000000)
      await evidence.save('history.bundle', await fixture.control.export(), 'application/json'); await evidence.seal()
      const reader = await EvidenceReader.open(path)
      assert.equal((await trajectoryGrader().assess(reader, AbortSignal.timeout(1000))).status, 'pass')
      assert.equal((await trajectoryGrader('history.bundle', nightlyConnections).assess(reader, AbortSignal.timeout(1000))).status, expected)
    } finally {await fixture.control.close()}
  }
})

test('nightly queue retains failures, cleanup errors and child crashes and reaches the last independent case', async () => {
  const directory = join(root, 'fault-night')
  const result = await runNight(plan(), directory, {})
  assert.equal(result.status, 'completed', result.reason)
  assert.deepEqual(result.trials.map(item => item.status), ['pass', 'fail', 'error', 'error', 'error', 'inconclusive', 'error', 'pass'])
  assert.ok(result.finished)
  assert.equal((await EvidenceReader.open(join(result.trials[2]!.directory, 'evidence'))).index.sealed, true)
  assert.match(await readFile(join(directory, 'report.md'), 'utf8'), /witness-7-pass/)
})

test('the shared monetary threshold stops the next trial and dispatch refusal stays with Usage', async () => {
  const cases = [{id: 'charge', scenario: 'evals/fixtures/nightly-usage.ts'}, faultCases[0]!]
  const result = await runNight({...plan(cases), budgetUSD: '0.75'}, join(root, 'budget-night'), {}, undefined, '0.25')
  assert.equal(result.status, 'stopped')
  assert.equal(result.estimatedUSD, '1.25', 'Earlier smoke spending belongs to the same night budget')
  assert.deepEqual(result.trials.map(item => item.status), ['pass', 'not-run'])
  assert.match(result.reason!, /budget reached/)
})

test('an unknown provider charge stops the night with evidence and without retrying the subject', async () => {
  const cases = [{id: 'unknown', scenario: 'evals/fixtures/nightly-usage.ts', input: {unknown: true}}, faultCases[0]!]
  const result = await runNight(plan(cases), join(root, 'unknown-night'), {})
  assert.equal(result.status, 'stopped')
  assert.equal(result.trials[0]!.usage?.usage.unknown, 1)
  assert.deepEqual(result.trials.map(item => item.status), ['pass', 'not-run'])
  assert.match(result.reason!, /unknown model charges/)
})

test('a stop request and insufficient disk space prevent new admissions and leave explicit not-run rows', async () => {
  const directory = join(root, 'stopped-night'); await mkdir(directory)
  await writeFile(join(directory, 'stop'), 'requested')
  const stopped = await runNight(plan(), directory, {})
  assert.ok(stopped.trials.every(item => item.status === 'not-run'))
  assert.match(stopped.reason!, /Stop requested/)
  const disk = await runNight({...plan(), minimumFreeBytes: Number.MAX_SAFE_INTEGER}, join(root, 'disk-night'), {})
  assert.ok(disk.trials.every(item => item.status === 'not-run'))
  assert.match(disk.reason!, /disk space/)
})

test('prepared source mutation is refused and PID reuse cannot impersonate a supervisor', async () => {
  await verifySource(source)
  const owner = await identity()
  assert.equal(await alive(owner), true)
  assert.equal(await alive({...owner, start: '0'}), false)
  const changed = {...source, files: {...source.files, 'evals/fixtures/lifecycle.ts': '0'.repeat(64)}}
  await assert.rejects(verifySource(changed), /Prepared source changed/)
  assert.equal(remainingUSD('300', '299.99999999999999'), '0.00000000000001')
})

test('the detached CLI supervisor finishes after its launching process exits and refuses duplicate launch', async () => {
  const directory = join(root, 'detached-night'); await mkdir(directory)
  const configuration = plan()
  await writeJson(join(directory, 'plan.json'), configuration)
  await writeJson(join(directory, 'readiness.json'), {ready: true, source: source.hash, plan: digest(JSON.stringify(configuration))})
  const launch = () => new Promise<{code: number | null; output: string}>(resolve => {
    const child = spawn(process.execPath, ['scripts/eval-nightly.ts', 'start', directory], {stdio: ['ignore', 'pipe', 'pipe']})
    let output = ''
    child.stdout.on('data', chunk => {output += chunk.toString()}); child.stderr.on('data', chunk => {output += chunk.toString()})
    child.once('close', code => resolve({code, output}))
  })
  const first = await launch()
  assert.equal(first.code, 0, first.output)
  const duplicate = await launch()
  assert.notEqual(duplicate.code, 0)
  const deadline = Date.now() + 20000
  let report
  while (Date.now() < deadline) {
    report = await readFile(join(directory, 'night.json'), 'utf8').then(JSON.parse).catch(() => undefined)
    if (report?.finished) break
    await delay(100)
  }
  assert.equal(report?.status, 'completed', JSON.stringify(report))
  assert.equal(report.trials.at(-1).status, 'pass')
  const owner = JSON.parse(await readFile(join(directory, 'owner.json'), 'utf8'))
  assert.notEqual(owner.pid, process.pid)
})

test('cancellation during an uncooperative trial bounds termination and preserves an interrupted result', async () => {
  const directory = join(root, 'cancelled-night'), controller = new AbortController()
  const cases = [{id: 'hang', scenario: 'evals/fixtures/lifecycle.ts', input: {mode: 'hang'}}, faultCases[0]!]
  const pending = runNight(plan(cases), directory, {}, controller.signal)
  const limit = Date.now() + 10000
  while (!await readFile(join(directory, 'trials/hang/workspace/owned.txt'), 'utf8').catch(() => undefined)) {
    assert.ok(Date.now() < limit, 'The witness never started'); await delay(50)
  }
  controller.abort(new Error('Controlled cancellation'))
  const report = await pending
  assert.equal(report.status, 'stopped')
  assert.deepEqual(report.trials.map(item => item.status), ['interrupted', 'not-run'])
  assert.ok(report.finished)
})

test('abrupt supervisor loss kills its Linux trial namespace without adopting or replaying work', async () => {
  const directory = join(root, 'lost-supervisor'); await mkdir(directory)
  const configuration = plan([{id: 'hang', scenario: 'evals/fixtures/lifecycle.ts', input: {mode: 'hang'}}])
  await writeJson(join(directory, 'plan.json'), configuration)
  await writeJson(join(directory, 'started.json'), {plan: digest(JSON.stringify(configuration))})
  const child = spawn(process.execPath, [join(source.directory, 'evals/nightly/worker.ts'), directory], {cwd: source.directory, stdio: 'ignore'})
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  const trial = join(directory, 'trials/hang'), limit = Date.now() + 10000
  try {
    while (!await readFile(join(trial, 'workspace/owned.txt'), 'utf8').catch(() => undefined)) {
      assert.ok(Date.now() < limit, 'The witness never started'); await delay(50)
    }
  } finally {child.kill('SIGKILL'); await closed}
  const remaining = () => execFileSync('ps', ['-eo', 'args'], {encoding: 'utf8'}).split('\n').filter(line => line.includes(trial))
  for (let index = 0; index < 100 && remaining().length; index++) await delay(50)
  assert.deepEqual(remaining(), [], 'No worker in the lost supervisor namespace may continue')
  const report = JSON.parse(await readFile(join(directory, 'night.json'), 'utf8'))
  assert.equal(report.finished, undefined, 'A killed supervisor cannot invent finalization')
  assert.equal(report.status, 'running', 'Status inspection separately reports supervisor-lost')
})
