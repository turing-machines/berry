import {test, before, after} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync, spawn} from 'node:child_process'
import {mkdtemp, mkdir, readFile, writeFile, rm, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {parse} from 'yaml'
import {snapshot, type Snapshot} from '../evals/snapshot.ts'
import {profileAssembly, nightlyConnections} from '../evals/profile.ts'
import {faultCases} from '../evals/nightly/catalog.ts'
import {remainingUSD, shareUSD, runNight, verifySource, validatePlan, type NightPlan} from '../evals/nightly/runner.ts'
import {identity, alive} from '../evals/nightly/process.ts'
import {digest, Evidence, EvidenceReader, writeJson} from '../evals/evidence.ts'
import {trajectoryGrader} from '../evals/graders/trajectory.ts'
import {runTrial} from '../evals/runner.ts'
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

test('capturing a prepared source excludes its predecessor receipt and verifies the resulting bytes', async () => {
  const directory = join(root, 'nested-fixture'); await mkdir(directory)
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {cwd, encoding: 'utf8'})
  git(directory, 'init', '-q')
  await writeFile(join(directory, 'subject.ts'), 'captured subject')
  git(directory, 'add', 'subject.ts')
  git(directory, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
  const first = await snapshot(directory, join(root, 'first-capture'))
  git(first.directory, 'init', '-q')
  git(first.directory, 'add', 'subject.ts')
  git(first.directory, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'prepared subject')
  const second = await snapshot(first.directory, join(root, 'nested-capture'))
  assert.deepEqual(second.files, first.files)
  assert.equal(second.hash, first.hash)
  await verifySource(second)
  assert.equal(JSON.parse(await readFile(join(second.directory, 'snapshot.json'), 'utf8')).directory, second.directory)
  await writeFile(join(second.directory, 'subject.ts'), 'changed')
  await assert.rejects(verifySource(second), /Prepared source changed: subject.ts/)
})

test('evaluation selection pins generation and classification before compilation without changing shipped defaults', async () => {
  const directory = join(root, 'profile'); await mkdir(directory)
  const original = await readFile('assemblies/assistant/machine.yaml', 'utf8')
  const output = await profileAssembly('assemblies/assistant/machine.yaml', directory, {models: 'configured', budgetUSD: '300'})
  const selected = parse(await readFile(output, 'utf8'))
  assert.deepEqual(selected.models.preference, [...nightlyConnections])
  assert.ok(selected.permissions.filter((name: string) => name.startsWith('openrouter-') || name.startsWith('anthropic-')).every((name: string) => nightlyConnections.includes(name)))
  assert.deepEqual(selected.limits, parse(original).limits)
  assert.equal(await readFile('assemblies/assistant/machine.yaml', 'utf8'), original)
  assert.equal(await profileAssembly('assemblies/assistant/machine.yaml', directory, {budgetUSD: '5'}), 'assemblies/assistant/machine.yaml',
    'A spending limit alone must preserve the shipped models and assembly')
  const builder = await profileAssembly('examples/machines/agent-builder/machine.yaml', directory, {models: 'configured', budgetUSD: '5'})
  assert.equal(parse(await readFile(builder, 'utf8')).packages['berry/agent-builder'].source,
    resolve('bundles/agent-builder/package.yaml'), 'Moving the evaluation configuration preserves the original explicit source')
})

test('a captured Cloud client resolves its own immutable bytes instead of the live workspace package link', async () => {
  const directory = join(root, 'client-fixture'); await mkdir(join(directory, 'cloud/client'), {recursive: true})
  const git = (...args: string[]) => execFileSync('git', args, {cwd: directory, encoding: 'utf8'})
  git('init', '-q')
  await writeFile(join(directory, 'package.json'), JSON.stringify({type: 'module', dependencies: {'@berry/cloud-client': 'file:cloud/client'}}))
  await writeFile(join(directory, 'probe.mjs'), "import {value} from '@berry/cloud-client'; import {gateway} from '@berry/cloud-client/gateway'; import {mail} from '@berry/cloud-client/mailboxes'; import {responses} from '@berry/cloud-client/responses'; import {classification} from '@berry/cloud-client/classification'; import {chat} from '@berry/cloud-client/chat'; import {machines} from '@berry/cloud-client/machines'; process.stdout.write(value + ':' + gateway + ':' + mail + ':' + responses + ':' + classification + ':' + chat + ':' + machines)")
  await writeFile(join(directory, 'cloud/client/package.json'), JSON.stringify({name: '@berry/cloud-client', type: 'module', exports: {'.': './native-login.js', './gateway': './gateway.js', './responses': './responses.js', './mailboxes': './mailboxes.js', './classification': './classification.js', './chat': './chat.js', './machines': './machines.js'}}))
  for (const name of ['native-login.d.ts', 'gateway.d.ts', 'operation.d.ts', 'responses.d.ts', 'mailboxes.d.ts', 'classification.d.ts', 'chat.d.ts', 'machines.d.ts', 'README.md']) await writeFile(join(directory, 'cloud/client', name), 'fixture')
  await writeFile(join(directory, 'cloud/client/native-login.js'), "export const value = 'captured'")
  await writeFile(join(directory, 'cloud/client/operation.js'), "export const stamp = 'captured-operation'")
  await writeFile(join(directory, 'cloud/client/gateway.js'), "import {stamp} from './operation.js'; export const gateway = stamp")
  await writeFile(join(directory, 'cloud/client/responses.js'), "export const responses = 'captured-responses'")
  await writeFile(join(directory, 'cloud/client/mailboxes.js'), "export const mail = 'captured-mail'")
  await writeFile(join(directory, 'cloud/client/classification.js'), "export const classification = 'captured-classification'")
  await writeFile(join(directory, 'cloud/client/chat.js'), "export const chat = 'captured-chat'")
  await writeFile(join(directory, 'cloud/client/machines.js'), "export const machines = 'captured-machines'")
  await writeFile(join(directory, 'cloud/private.txt'), 'excluded')
  git('add', 'package.json', 'probe.mjs'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
  git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD').trim()},cloud`)
  await mkdir(join(directory, 'node_modules/@berry'), {recursive: true})
  await symlink(join(directory, 'cloud/client'), join(directory, 'node_modules/@berry/cloud-client'))
  const captured = await snapshot(directory, join(root, 'captured-client'))
  await writeFile(join(directory, 'cloud/client/native-login.js'), "export const value = 'changed'")
  await writeFile(join(directory, 'cloud/client/operation.js'), "export const stamp = 'changed-operation'")
  await writeFile(join(directory, 'cloud/client/responses.js'), "export const responses = 'changed-responses'")
  await writeFile(join(directory, 'cloud/client/mailboxes.js'), "export const mail = 'changed-mail'")
  await writeFile(join(directory, 'cloud/client/classification.js'), "export const classification = 'changed-classification'")
  await writeFile(join(directory, 'cloud/client/chat.js'), "export const chat = 'changed-chat'")
  await writeFile(join(directory, 'cloud/client/machines.js'), "export const machines = 'changed-machines'")
  assert.equal(execFileSync(process.execPath, ['probe.mjs'], {cwd: captured.directory, encoding: 'utf8'}), 'captured:captured-operation:captured-mail:captured-responses:captured-classification:captured-chat:captured-machines')
  assert.equal(execFileSync(process.execPath, ['probe.mjs'], {cwd: directory, encoding: 'utf8'}), 'changed:changed-operation:changed-mail:changed-responses:changed-classification:changed-chat:changed-machines')
  assert.ok(captured.files['cloud/client/native-login.js'])
  assert.ok(captured.files['cloud/client/gateway.js'])
  assert.ok(captured.files['cloud/client/operation.js'])
  assert.ok(captured.files['cloud/client/responses.js'])
  assert.ok(captured.files['cloud/client/mailboxes.js'])
  assert.ok(captured.files['cloud/client/classification.js'])
  assert.ok(captured.files['cloud/client/chat.js'])
  assert.ok(captured.files['cloud/client/machines.js'])
  assert.equal(captured.files['cloud/private.txt'], undefined)
})

test('profile grading rejects another connection or another reported model even when the task completed', async () => {
  for (const [index, connection, model, expected] of [
    [0, 'openrouter-grok-4.7', 'x-ai/grok-4.7', 'pass'],
    [1, 'another-connection', 'x-ai/grok-4.7', 'fail'],
    [2, 'openrouter-grok-4.7', 'another/model', 'fail'],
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

test('trajectory grading retains failed resource attempts even when their logical call completes', async () => {
  let attempts = 0
  const f = await setup([program(({state, results}) => state === null
    ? {state: true, consume: [], calls: [{target: 'local'}]}
    : {state: true, consume: results.map(item => item.id), calls: [], result: {status: 'completed', content: []}}),
  {id: 'local', version: 'fixture', tool: {definition: {name: 'local', description: 'Busy local resource'},
    execute: async () => ++attempts === 1 ? {isError: true, content: 'Busy', retry: {kind: 'transient', after_ms: 0}}
      : {isError: false, content: 'Ready'}}}])
  try {
    await f.control.run(await f.control.start('main', null, ['local'], limits))
    const path = join(root, 'resource-attempt-grade'), evidence = new Evidence(path, 1000000)
    await evidence.save('history.bundle', await f.control.export(), 'application/json'); await evidence.seal()
    const grade = await trajectoryGrader().assess(await EvidenceReader.open(path), AbortSignal.timeout(1000))
    assert.equal(grade.status, 'pass'); assert.equal(grade.metrics!.calls, 1)
    assert.equal(grade.metrics!.resourceRetries, 1)
    assert.ok(grade.findings!.some(item => item.summary.includes('original failed resource attempt')))
  } finally {await f.control.close()}
})

test('the actual worker keeps budget-only grading independent of an explicitly selected model profile', async () => {
  const fixture = await setup([program(({state, results}) => state === null
    ? {state: true, consume: [], calls: [{target: 'supplied-model'}]}
    : {state: true, consume: results.map(item => item.id), calls: [], result: {status: 'completed', content: []}}),
  {id: 'supplied-model', version: 'fixture', tool: {definition: {name: 'generate', description: 'Controlled provider observation'},
    execute: async () => ({isError: false, content: {metadata: {model: 'supplied/model'}, usage: {prompt_tokens: 1, completion_tokens: 1}}})}}])
  const original = join(root, 'worker-profile-evidence')
  try {
    await fixture.control.run(await fixture.control.start('main', null, ['supplied-model'], limits))
    const evidence = new Evidence(join(original, 'evidence'), 1000000)
    await evidence.save('history.bundle', await fixture.control.export(), 'application/json')
    await evidence.json('acceptance', {passed: true, delegatedCalls: ['controlled']})
    for (const name of ['requests/audit', 'responses/audit', 'requests/correction', 'responses/correction']) await evidence.json(name, [])
    await evidence.seal()
  } finally {await fixture.control.close()}
  for (const models of [undefined, 'configured'] as const) {
    const report = await runTrial(source, join(root, 'worker-profile-' + (models ?? 'budget-only')),
      {scenario: 'evals/scenarios/assistant-work.ts', executionProfile: {budgetUSD: '1', ...(models ? {models} : {})}}, original)
    assert.deepEqual(report.errors, [])
    assert.equal(report.status, models ? 'fail' : 'pass')
    assert.equal(report.assessment!.grades.find(grade => grade.id === 'trajectory')!.status, models ? 'fail' : 'pass')
  }
})

test('nightly queue retains failures, cleanup errors and child crashes and reaches the last independent case', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  const directory = join(root, 'fault-night')
  const result = await runNight(plan(), directory, {})
  assert.equal(result.status, 'completed', result.reason)
  assert.deepEqual(result.trials.map(item => item.status), ['pass', 'fail', 'error', 'error', 'error', 'inconclusive', 'error', 'pass'])
  assert.ok(result.finished)
  assert.equal((await EvidenceReader.open(join(result.trials[2]!.directory, 'evidence'))).index.sealed, true)
  assert.match(await readFile(join(directory, 'report.md'), 'utf8'), /witness-7-pass/)
})

test('the shared monetary threshold stops the next trial and dispatch refusal stays with Usage', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  const cases = [{id: 'charge', scenario: 'evals/fixtures/nightly-usage.ts'}, faultCases[0]!]
  const result = await runNight({...plan(cases), budgetUSD: '0.75'}, join(root, 'budget-night'), {}, undefined, '0.25')
  assert.equal(result.status, 'stopped')
  assert.equal(result.estimatedUSD, '1.25', 'Earlier smoke spending belongs to the same night budget')
  // Budget observation can win after the worker publishes its passing result
  // but before the supervisor joins it. Both interleavings must preserve the
  // same completed charge, refused second dispatch and unopened next trial.
  assert.ok(['pass', 'interrupted'].includes(result.trials[0]!.status), JSON.stringify(result.trials[0]!.report))
  assert.equal(result.trials[0]!.report?.assessment?.status, 'pass')
  assert.equal(result.trials[0]!.usage?.finalized, true)
  assert.equal(result.trials[0]!.usage?.usage.completed, 1)
  assert.equal(result.trials[0]!.usage?.usage.pending, 0)
  assert.equal(result.trials[0]!.usage?.usage.unknown, 0)
  assert.equal(result.trials[1]!.status, 'not-run')
  assert.match(result.reason!, /budget reached/)
})

test('a serial unknown charge retains the entire allocation and prevents unfunded admission', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  const cases = [{id: 'unknown', scenario: 'evals/fixtures/nightly-usage.ts', input: {unknown: true}}, faultCases[0]!]
  const result = await runNight(plan(cases), join(root, 'unknown-night'), {})
  assert.equal(result.status, 'stopped')
  assert.equal(result.trials[0]!.usage?.usage.unknown, 1)
  assert.deepEqual(result.trials.map(item => item.status), ['pass', 'not-run'])
  assert.match(result.reason!, /reserved for unresolved/); assert.equal(result.heldUSD, '300')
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

test('prepared source mutation is refused and PID reuse cannot impersonate a supervisor', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  await verifySource(source)
  const owner = await identity()
  assert.equal(await alive(owner), true)
  assert.equal(await alive({...owner, start: '0'}), false)
  const changed = {...source, files: {...source.files, 'evals/fixtures/lifecycle.ts': '0'.repeat(64)}}
  await assert.rejects(verifySource(changed), /Prepared source changed/)
  assert.equal(remainingUSD('300', '299.99999999999999'), '0.00000000000001')
})

test('the detached CLI supervisor finishes after its launching process exits and refuses duplicate launch', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  const directory = join(root, 'detached-night'); await mkdir(directory)
  const configuration = {...plan(), parallelism: 4, desktopParallelism: 2}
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
  assert.equal(report.peakActive, 4)
  const owner = JSON.parse(await readFile(join(directory, 'owner.json'), 'utf8'))
  assert.notEqual(owner.pid, process.pid)
})

test('four concurrent trials retain independent evidence and failures while reaching the end of the queue', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  const cases = faultCases.map(item => ({...item, input: {...item.input, delayMs: 500}}))
  const report = await runNight({...plan(cases), parallelism: 4, desktopParallelism: 2}, join(root, 'parallel-faults'), {})
  assert.equal(report.status, 'completed', report.reason)
  assert.equal(report.peakActive, 4)
  assert.deepEqual(report.active, [])
  assert.deepEqual(report.trials.map(item => item.status), ['pass', 'fail', 'error', 'error', 'error', 'inconclusive', 'error', 'pass'],
    JSON.stringify(report.trials.map(item => ({id: item.id, status: item.status, reason: item.reason}))))
  const first = report.trials.slice(0, 4)
  assert.ok(Math.max(...first.map(item => Date.parse(item.started!))) < Math.min(...first.map(item => Date.parse(item.finished!))))
  for (const trial of report.trials) assert.equal(await readFile(join(trial.directory, 'workspace/owned.txt'), 'utf8'), trial.directory)
})

test('concurrent machines receive disjoint thresholds and completed spending is never counted twice', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  // Keep both charged workers live across the supervisor's accounting pulse.
  // A 500 ms hold raced collection against that pulse: either completion or
  // budget cancellation was valid, independently of threshold allocation.
  const cases = ['charge-a', 'charge-b', 'unstarted'].map(id => ({id, scenario: 'evals/fixtures/nightly-usage.ts', input: {holdMs: 9000}}))
  const report = await runNight({...plan(cases), parallelism: 2, budgetUSD: '1.5'}, join(root, 'parallel-budget'), {}, undefined, '0.25')
  assert.equal(report.status, 'stopped', report.reason)
  assert.equal(report.peakActive, 2)
  assert.deepEqual(report.trials.map(item => item.budgetUSD), ['0.625', '0.625', undefined])
  assert.deepEqual(report.trials.map(item => item.status), ['interrupted', 'interrupted', 'not-run'])
  assert.equal(report.estimatedUSD, '2.25', 'Each controlled request costs one dollar and can cross its allocated dispatch threshold')
  assert.match(report.reason!, /budget reached/)
  for (const item of report.trials.slice(0, 2)) {
    const manifest = JSON.parse(await readFile(join(item.directory, 'manifest.json'), 'utf8'))
    assert.equal(manifest.executionProfile.budgetUSD, '0.625')
    assert.equal(item.usage?.usage.completed, 1)
  }
})

test('unknown live accounting quarantines its trial, holds its allocation and lets independent cases finish', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  const cases = [{id: 'unknown', scenario: 'evals/fixtures/nightly-usage.ts', input: {unknown: true, holdMs: 9000}},
    // The peer must outlive the accounting observation, but its own ten-second
    // scenario allowance also includes isolated worker startup and collection.
    {id: 'peer', scenario: 'evals/fixtures/lifecycle.ts', input: {delayMs: 3000}}, faultCases[0]!]
  const report = await runNight({...plan(cases), parallelism: 2}, join(root, 'parallel-unknown'), {})
  assert.equal(report.status, 'completed', report.reason)
  assert.equal(report.heldUSD, '150')
  assert.match(report.trials[0]!.accountingHold!, /Unknown/)
  assert.deepEqual(report.trials.map(item => item.status), ['interrupted', 'pass', 'pass'],
    JSON.stringify(report.trials.map(item => ({id: item.id, status: item.status, reason: item.reason, report: item.report}))))
  assert.equal(report.trials[0]!.usage?.usage.unknown, 1)
  assert.equal(report.trials[0]!.usage?.usage.outstanding, 1, 'Cancellation must preserve the uncertain dispatch receipt, whether or not cleanup finished')
  assert.equal(report.trials[0]!.usage?.finalized, true)
  assert.equal(report.trials[0]!.usage?.usage.completed, 0, 'The uncertain dispatch is never replayed')
})

test('cancelling a concurrent night terminates every admitted trial and leaves later cases unstarted', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  const cases = Array.from({length: 6}, (_, index) => ({id: 'waiting-' + index, scenario: 'evals/fixtures/lifecycle.ts', input: {delayMs: 9000}}))
  const directory = join(root, 'parallel-cancel'), controller = new AbortController()
  const pending = runNight({...plan(cases), parallelism: 4}, directory, {}, controller.signal)
  const deadline = Date.now() + 10000
  try {
    for (;;) {
      const started = await Promise.all(cases.slice(0, 4).map(item => readFile(join(directory, 'trials', item.id, 'workspace/owned.txt'), 'utf8').catch(() => undefined)))
      if (started.every(Boolean)) break
      assert.ok(Date.now() < deadline, 'Four independent workers must become ready')
      await delay(50)
    }
  } finally {controller.abort(new Error('Cancel all four workers'))}
  const report = await pending
  assert.deepEqual(report.trials.map(item => item.status), ['interrupted', 'interrupted', 'interrupted', 'interrupted', 'not-run', 'not-run'])
  assert.deepEqual(report.active, [])
  assert.equal(report.status, 'stopped')
  for (const trial of report.trials.slice(0, 4)) {
    const retained = await EvidenceReader.open(join(trial.directory, 'evidence'))
    assert.equal(retained.index.sealed, true)
    assert.deepEqual(retained.index.gaps, [])
    assert.ok(await retained.json('collected'))
    assert.equal(await readFile(join(trial.directory, 'cleaned'), 'utf8'), 'yes')
    assert.ok(!trial.report!.errors.some(item => item.phase === 'supervisor'))
  }
})

test('an exclusive timing witness overlaps no other trial while ordinary cases remain concurrent', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  const base = {scenario: 'evals/fixtures/lifecycle.ts', input: {delayMs: 500}}
  const cases = [{...base, id: 'ordinary-a'}, {...base, id: 'benchmark', exclusive: true}, {...base, id: 'ordinary-b'}]
  const report = await runNight({...plan(cases), parallelism: 2}, join(root, 'exclusive'), {})
  assert.equal(report.status, 'completed', report.reason)
  assert.ok(report.trials.every(item => item.status === 'pass'))
  assert.equal(report.peakActive, 2)
  const exclusive = report.trials[1]!
  for (const item of [report.trials[0]!, report.trials[2]!]) assert.ok(Date.parse(item.finished!) <= Date.parse(exclusive.started!)
    || Date.parse(exclusive.finished!) <= Date.parse(item.started!))
})

test('concurrency admission validates worker counts and splits sub-cent thresholds without rounding upward', () => {
  assert.throws(() => validatePlan({...plan(), parallelism: 0}), /concurrency/)
  assert.throws(() => validatePlan({...plan(), parallelism: 5}), /concurrency/)
  assert.throws(() => validatePlan({...plan(), parallelism: 2, desktopParallelism: 3}), /concurrency/)
  assert.equal(shareUSD('300', 4), '75')
  assert.equal(shareUSD('1', 3), '0.333333333333')
  assert.equal(shareUSD('0.00000000000003', 2), '0.00000000000001')
})

test('a worker without a PID namespace exits when its exact fork supervisor disappears', async () => {
  const directory = join(root, 'disconnected-worker'); await mkdir(directory)
  await writeJson(join(directory, 'manifest.json'), {id: 'disconnect-witness', variant: 'fixture',
    started: new Date().toISOString(), source, scenario: 'evals/fixtures/lifecycle.ts', timeoutMs: 30000, input: {mode: 'hang'}})
  const code = `import {fork} from 'node:child_process'; fork(${JSON.stringify(join(source.directory, 'evals/worker.ts'))}, [${JSON.stringify(directory)}], {cwd:${JSON.stringify(source.directory)},execArgv:[],stdio:['ignore','ignore','ignore','ipc']}); setInterval(()=>{},1000)`
  const parent = spawn(process.execPath, ['--input-type=module', '-e', code], {stdio: 'ignore'})
  const closed = new Promise<void>(resolve => parent.once('close', () => resolve()))
  const deadline = Date.now() + 10000
  try {
    while (!await readFile(join(directory, 'workspace/owned.txt'), 'utf8').catch(() => undefined)) {
      assert.ok(Date.now() < deadline, 'Unconfined worker did not become ready'); await delay(50)
    }
  } finally {parent.kill('SIGKILL'); await closed}
  const remaining = () => execFileSync('ps', ['-eo', 'args'], {encoding: 'utf8'}).split('\n').filter(line => line.includes(directory))
  for (let index = 0; index < 100 && remaining().length; index++) await delay(50)
  assert.deepEqual(remaining(), [])
  await assert.rejects(readFile(join(directory, 'report.json')), /ENOENT/, 'Lost supervision cannot become successful finalization')
})

test('cancellation during an uncooperative trial bounds termination and preserves an interrupted result', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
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

test('abrupt supervisor loss kills its Linux trial namespace without adopting or replaying work', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  const directory = join(root, 'lost-supervisor'); await mkdir(directory)
  const cases = Array.from({length: 4}, (_, index) => ({id: 'hang-' + index, scenario: 'evals/fixtures/lifecycle.ts', input: {mode: 'hang'}}))
  const configuration = {...plan(cases), parallelism: 4}
  await writeJson(join(directory, 'plan.json'), configuration)
  await writeJson(join(directory, 'started.json'), {plan: digest(JSON.stringify(configuration))})
  const child = spawn(process.execPath, [join(source.directory, 'evals/nightly/worker.ts'), directory], {cwd: source.directory, stdio: 'ignore'})
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
  const trial = join(directory, 'trials'), limit = Date.now() + 10000
  try {
    for (;;) {
      const started = await Promise.all(cases.map(item => readFile(join(trial, item.id, 'workspace/owned.txt'), 'utf8').catch(() => undefined)))
      if (started.every(Boolean)) break
      assert.ok(Date.now() < limit, 'Four witnesses must start before losing their supervisor'); await delay(50)
    }
  } finally {child.kill('SIGKILL'); await closed}
  const remaining = () => execFileSync('ps', ['-eo', 'args'], {encoding: 'utf8'}).split('\n').filter(line => line.includes(trial))
  for (let index = 0; index < 100 && remaining().length; index++) await delay(50)
  assert.deepEqual(remaining(), [], 'No worker in the lost supervisor namespace may continue')
  const report = JSON.parse(await readFile(join(directory, 'night.json'), 'utf8'))
  assert.equal(report.finished, undefined, 'A killed supervisor cannot invent finalization')
  assert.equal(report.status, 'running', 'Status inspection separately reports supervisor-lost')
  assert.equal(report.active.length, 4)
})

test('a campaign assigns new datasets in fresh trials while retaining failed attempts', {skip: process.platform !== 'linux' ? 'Requires Linux evaluation isolation' : false}, async () => {
  const directory = join(root, 'campaign'), controller = new AbortController()
  const cases = [{id: 'varied', scenario: 'evals/fixtures/lifecycle.ts', input: {mode: 'fail', delayMs: 100}, repeat: true},
    {id: 'ordinary', scenario: 'evals/fixtures/lifecycle.ts'}]
  const running = runNight({...plan(cases), resource: 'campaign-test', campaign: true, parallelism: 2}, directory, {}, controller.signal)
  const deadline = Date.now() + 10000
  try {for (;;) {
    const report = await readFile(join(directory, 'night.json'), 'utf8').then(JSON.parse).catch(() => undefined)
    if (report?.trials.some((item: {round?: number; status: string}) => item.round === 2 && item.status === 'fail')
      && report.trials.some((item: {round?: number}) => item.round === 3)) break
    assert.ok(Date.now() < deadline, 'The campaign did not admit independent datasets: ' + JSON.stringify(report)); await delay(20)
  }} finally {controller.abort(); await running}
  const report = await running
  const attempts = report.trials.filter(item => (item.family ?? item.id) === 'varied')
  assert.equal(attempts[0]!.status, 'fail')
  assert.equal(attempts[1]!.status, 'fail')
  assert.equal(attempts[1]!.input!.seed, 2)
  assert.equal(attempts[2]!.input!.seed, 3)
  assert.equal(new Set(attempts.map(item => item.directory)).size, attempts.length)
  assert.equal(report.trials.filter(item => item.id === 'ordinary').length, 1)
})
