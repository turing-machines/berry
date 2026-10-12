import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readdir, readFile, rm, mkdir, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Writable} from 'node:stream'
import {runTests} from '../scripts/test-run.ts'
import {parseLog, type LogRecord} from '../utils/log.ts'
import {Diagnostics, collectLogs} from '../evals/diagnostics.ts'
import {Evidence, EvidenceReader} from '../evals/evidence.ts'
import {collectDesktopEvidence} from '../evals/drivers/desktop.ts'

const muted = () => new Writable({write(_chunk, _encoding, done) {done()}})

test('ordinary test invocations retain debug Control/History logs, TAP, failures and distinct worker ownership', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-test-diagnostics-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const directories: string[] = []
  for (const mode of ['pass', 'fail']) {
    const environment: NodeJS.ProcessEnv = {...process.env, BERRY_TEST_LOG_ROOT: root, BERRY_DIAGNOSTIC_WITNESS: mode}
    delete environment.BERRY_LOG
    const result = await runTests(['--test', '--test-reporter=tap', 'tests/fixtures/test-diagnostics.ts'], environment, {stdout: muted(), stderr: muted()})
    directories.push(result.directory)
    assert.equal(result.code, mode === 'fail' ? 1 : 0)
    const report = JSON.parse(await readFile(join(result.directory, 'run.json'), 'utf8'))
    assert.equal(report.status, mode); assert.equal(report.level, 'debug')
    assert.equal(report.stdout.complete, true); assert.equal(report.stderr.complete, true)
    const tap = await readFile(join(result.directory, 'tests.tap'), 'utf8')
    assert.match(tap, /retained diagnostic witness/)
    if (mode === 'fail') assert.match(tap, /Deliberate assertion failure/)
    const files = (await readdir(result.directory)).filter(name => name.endsWith('.jsonl'))
    assert.equal(files.length, 1)
    const text = await readFile(join(result.directory, files[0]!), 'utf8')
    assert.ok(!text.includes('private-test-payload'))
    const rows = text.trimEnd().split('\n').map(line => {const record = parseLog(line); assert.ok(record); return record})
    assert.ok(rows.some(record => record.severityText === 'debug' && record.scope === 'history'))
    assert.ok(rows.some(record => record.scope === 'control' && record.attributes.executionId))
    assert.equal(rows.at(-1)!.name, 'process.stopped')
    assert.equal(new Set(rows.map(record => record.attributes.runId)).size, 1)
  }
  assert.notEqual(...directories as [string, string])
})

test('explicit thresholds filter records and closed diagnostics retain original rotation/crash evidence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-eval-diagnostics-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'runtime.jsonl'), log = new Diagnostics(path, 'info')
  log.log.scope('control').emit('debug', 'private.detail')
  log.log.scope('control').emit('error', 'execution.failed', {executionId: 'machine/execution/42', durationMs: 17})
  assert.equal(await log.close(), true)
  await writeFile(path + '.1', 'unfinished-original-crash-tail')
  const evidence = new Evidence(join(directory, 'evidence'), 100000)
  await collectLogs(evidence, path, 'logs/runtime.jsonl')
  await evidence.seal()
  const reader = await EvidenceReader.open(evidence.directory)
  await reader.verify()
  assert.equal(Buffer.from(await reader.bytes('logs/runtime.jsonl.1')).toString(), 'unfinished-original-crash-tail')
  const rows = Buffer.from(await reader.bytes('logs/runtime.jsonl')).toString().trimEnd().split('\n').map(line => parseLog(line)!)
  assert.ok(rows.every((record: LogRecord) => record.severityText !== 'debug'))
  assert.ok(rows.some(record => record.name === 'execution.failed'))
})

test('a desktop failure before its evidence index exists still retains shell and runtime diagnostic bytes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-desktop-diagnostics-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  await mkdir(join(directory, 'profile/logs'), {recursive: true})
  await writeFile(join(directory, 'profile/logs/desktop.jsonl'), 'original-shell-crash-tail')
  const evidence = new Evidence(join(directory, 'collected'), 10000)
  await assert.rejects(collectDesktopEvidence(directory, evidence), {code: 'ENOENT'})
  await evidence.seal()
  const reader = await EvidenceReader.open(evidence.directory)
  assert.equal(Buffer.from(await reader.bytes('desktop/logs/desktop.jsonl')).toString(), 'original-shell-crash-tail')
})
