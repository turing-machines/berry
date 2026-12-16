import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Writable} from 'node:stream'
import {runTests} from '../scripts/test-run.ts'
import {parseLog, type LogRecord} from '../utils/log.ts'
import {Diagnostics, collectLogs} from '../evals/diagnostics.ts'
import {Evidence, EvidenceReader} from '../evals/evidence.ts'
import report from '../scripts/test-reporter.ts'
import type {TestEvent} from 'node:test/reporters'

const muted = () => new Writable({write(_chunk, _encoding, done) {done()}})

const captured = () => {
  let text = ''
  return {stream: new Writable({write(chunk, _encoding, done) {text += chunk.toString(); done()}}), text: () => text}
}

test('ordinary test invocations retain debug Control/History logs, TAP, failures and distinct worker ownership', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-test-diagnostics-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const directories: string[] = []
  for (const mode of ['pass', 'fail']) {
    const environment: NodeJS.ProcessEnv = {...process.env, BERRY_TEST_LOG_ROOT: root, BERRY_DIAGNOSTIC_WITNESS: mode,
      BERRY_DIAGNOSTIC_SECRET: 'private-nested-diagnostic-credential'}
    delete environment.BERRY_LOG
    delete environment.BERRY_TEST_OUTPUT
    const console = captured()
    const result = await runTests(['--test', 'tests/fixtures/test-diagnostics.ts'], environment, {stdout: muted(), stderr: console.stream})
    directories.push(result.directory)
    assert.equal(result.code, mode === 'fail' ? 1 : 0)
    const report = JSON.parse(await readFile(join(result.directory, 'run.json'), 'utf8'))
    assert.equal(report.status, mode); assert.equal(report.level, 'debug')
    assert.equal(report.stdout.complete, true); assert.equal(report.stderr.complete, true)
    assert.equal(report.console.mode, 'compact')
    assert.equal(report.console.stdoutBytes, 0)
    assert.match(console.text(), /Test result: (PASS|FAIL)/)
    assert.match(console.text(), /tests.tap/)
    assert.match(console.text(), /Slowest tests \(native durations may overlap\)/)
    assert.match(console.text(), /tests\/fixtures\/test-diagnostics.ts:\d+ [\d.]+ ms/)
    const tap = await readFile(join(result.directory, 'tests.tap'), 'utf8')
    assert.match(tap, /retained diagnostic witness/)
    if (mode === 'fail') {
      for (const text of [tap, console.text(), await readFile(join(result.directory, 'stderr.log'), 'utf8')]) {
        assert.match(text, /Deliberate assertion failure/)
        assert.match(text, /Original disk failure: \[REDACTED\]/)
        assert.match(text, /"code":"EIO"/)
        assert.ok(!text.includes(environment.BERRY_DIAGNOSTIC_SECRET!))
      }
    }
    else assert.ok(!console.text().includes('retained diagnostic witness'), 'Successful test bodies remain in TAP without repeating in the preview')
    const files = (await readdir(result.directory)).filter(name => name.endsWith('.jsonl'))
    assert.equal(files.length, 1)
    const text = await readFile(join(result.directory, files[0]!), 'utf8')
    assert.ok(!text.includes('private-test-payload'))
    const rows = text.trimEnd().split('\n').map(line => {const record = parseLog(line); assert.ok(record); return record})
    assert.ok(rows.some(record => record.severityText === 'debug' && record.scope === 'history'))
    assert.ok(rows.some(record => record.scope === 'control' && record.name === 'session.opened' && record.attributes.rootId))
    assert.equal(rows.at(-1)!.name, 'process.stopped')
    assert.equal(new Set(rows.map(record => record.attributes.runId)).size, 1)
  }
  assert.notEqual(...directories as [string, string])
})

test('full TAP console output remains explicit and compact output retains native worker failure fields', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-test-output-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const stdout = captured()
  const result = await runTests(['--test', 'tests/fixtures/test-diagnostics.ts'],
    {...process.env, BERRY_TEST_OUTPUT: 'tap', BERRY_TEST_LOG_ROOT: root, BERRY_DIAGNOSTIC_WITNESS: 'fail'},
    {stdout: stdout.stream, stderr: muted()})
  assert.equal(result.code, 1)
  assert.equal(stdout.text(), await readFile(join(result.directory, 'tests.tap'), 'utf8'))
  assert.match(stdout.text(), /retained diagnostic witness/)
  assert.match(stdout.text(), /"code":"EIO"/)
  const error = Object.assign(new Error('test failed'), {cause: new Error('worker exited'), failureType: 'testCodeFailure', code: 'ERR_TEST_FAILURE', exitCode: null, signal: 'SIGSEGV'})
  const failure: Extract<TestEvent, {type: 'test:fail'}> = {type: 'test:fail', data: {name: 'worker failure', nesting: 0, testNumber: 1, testId: 1, parentId: undefined, tags: [],
    details: {duration_ms: 1, error}, file: 'fixture.test.ts', line: 1, column: 1}}
  async function* events(): AsyncGenerator<TestEvent> {
    yield failure
  }
  let text = ''
  for await (const chunk of report(events())) text += chunk
  assert.match(text, /signal: 'SIGSEGV'/)
  assert.match(text, /exitCode: ~|exitCode: null/)

  // A worker can fail during module loading, before any Berry logger exists.
  // Its launch configuration must already own the native report destination.
  const early = join(root, 'early-crash.test.mjs')
  await writeFile(early, "process.report.writeReport(); process.exit(3)\n")
  const crash = await runTests(['--test', early], {...process.env, BERRY_TEST_LOG_ROOT: root, BERRY_REPORT_SECRET: 'controlled-report-secret'},
    {stdout: muted(), stderr: muted()})
  assert.equal(crash.code, 1)
  const reports = await readdir(join(crash.directory, 'reports'))
  assert.equal(reports.length, 1)
  const bytes = await readFile(join(crash.directory, 'reports', reports[0]!), 'utf8')
  assert.equal(JSON.parse(bytes).environmentVariables, undefined)
  assert.ok(!bytes.includes('controlled-report-secret'))
})

test('a bounded console preview still drains and retains late failures and reports the actual failed exit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-test-preview-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const fixture = join(root, 'noisy.test.mjs')
  await writeFile(fixture, "import {test} from 'node:test'; test('late failure', () => {process.stderr.write('diagnostic '.repeat(5000)); throw new Error('Original late failure')})")
  const console = captured()
  const result = await runTests(['--test', fixture], {...process.env, BERRY_TEST_LOG_ROOT: root, BERRY_TEST_OUTPUT: 'compact'},
    {stdout: muted(), stderr: console.stream})
  assert.equal(result.code, 1)
  const receipt = JSON.parse(await readFile(join(result.directory, 'run.json'), 'utf8'))
  assert.equal(receipt.console.truncated, true)
  assert.equal(receipt.console.stderrBytes, 32 * 1024)
  assert.equal(receipt.stdout.complete, true); assert.equal(receipt.stderr.complete, true)
  assert.match(console.text(), /Test preview truncated/)
  assert.match(console.text(), /Test result: FAIL; exit=1/)
  assert.match(await readFile(join(result.directory, 'tests.tap'), 'utf8'), /Original late failure/)
  assert.ok(console.text().length < 34000)
})

test('explicit thresholds filter records and closed diagnostics retain original rotation/crash evidence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-eval-diagnostics-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'runtime.jsonl'), log = new Diagnostics(path, 'info')
  log.log.scope('control').emit('debug', 'private.detail')
  log.log.scope('control').emit('error', 'execution.failed', {executionId: 'runtime/execution/42', durationMs: 17})
  assert.equal(await log.close(), true)
  await writeFile(path + '.1', 'unfinished-original-crash-tail')
  const evidence = new Evidence(join(directory, 'evidence'), 100000)
  await collectLogs(evidence, path, 'logs/runtime.jsonl')
  await evidence.seal()
  const reader = await EvidenceReader.open(evidence.directory)
  await reader.verify()
  assert.equal(await reader.text('logs/runtime.jsonl.1'), 'unfinished-original-crash-tail')
  const rows = (await reader.text('logs/runtime.jsonl')).trimEnd().split('\n').map(line => parseLog(line)!)
  assert.ok(rows.every((record: LogRecord) => record.severityText !== 'debug'))
  assert.ok(rows.some(record => record.name === 'execution.failed'))
})
