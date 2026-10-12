import {test, before, after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, writeFile, rm, readdir} from 'node:fs/promises'
import {tmpdir, userInfo} from 'node:os'
import {join, dirname, relative, sep} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {Evidence, EvidenceReader, Redactor} from '../evals/evidence.ts'
import {snapshot, sourcePath, type Snapshot} from '../evals/snapshot.ts'
import {runTrial} from '../evals/runner.ts'
import {assess, summary} from '../evals/report.ts'
import {buildComposition} from '../native/build.ts'
import {lease} from '../evals/lease.ts'
import {isolation} from '../evals/isolation.ts'
import {collectDesktopEvidence, retainUnsealedState} from '../evals/drivers/desktop.ts'
import {desktopScreenshot} from '../evals/windows/session.ts'
import {authorSource} from '../scripts/fixtures/web-authoring.ts'
import {parseSource} from '../native/parse.ts'
import {parseTemplate} from '../utils/template.ts'
import {scenario} from '../evals/scenario.ts'
import {buildAssembly} from '../composition/assembly.ts'
import {parseLog} from '../utils/log.ts'

const root = await mkdtemp(join(tmpdir(), 'berry-evaluation-test-'))
let source: Snapshot
before(async () => { source = await snapshot(process.cwd(), join(root, 'source')) })
after(async () => { await rm(root, {recursive: true, force: true}) })
const witness = 'evals/fixtures/lifecycle.ts'

test('ordinary evaluation drivers retain debug machine, HTTP, restart and cleanup diagnostics', async () => {
  const directory = join(root, 'machine-diagnostics')
  const result = await runTrial(source, directory, {scenario: 'evals/scenarios/finite.ts', logLevel: 'debug'})
  assert.equal(result.status, 'pass', JSON.stringify(result.errors))
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
  assert.equal(manifest.logLevel, 'debug')
  const evidence = await EvidenceReader.open(join(directory, 'evidence'))
  const text = Buffer.from(await evidence.bytes('logs/worker.jsonl')).toString()
  const rows = text.trimEnd().split('\n').map(line => {const record = parseLog(line); assert.ok(record); return record})
  assert.ok(rows.some(record => record.name === 'history.append' && record.severityText === 'debug'))
  assert.ok(rows.some(record => record.scope === 'control' && record.attributes.executionId))
  assert.ok(rows.some(record => record.name === 'http.request' && record.attributes.requestId))
  assert.equal(rows.filter(record => record.name === 'host.closed').length, 2)
  assert.equal(rows.at(-1)!.name, 'process.stopped')
  assert.equal(await readFile(join(directory, 'logs/worker.jsonl'), 'utf8'), text)
})

test('a failing evaluation keeps its diagnostic error and explicit thresholds in the original receipt', async () => {
  const directory = join(root, 'failed-diagnostics')
  const result = await runTrial(source, directory, {scenario: witness, input: {mode: 'exercise-error'}, logLevel: 'warn'})
  assert.equal(result.status, 'error')
  const evidence = await EvidenceReader.open(join(directory, 'evidence'))
  const rows = Buffer.from(await evidence.bytes('logs/worker.jsonl')).toString().trimEnd().split('\n').map(line => parseLog(line)!)
  assert.ok(rows.every(record => record.severityNumber >= 13))
  assert.ok(rows.some(record => record.name === 'evaluation.phase' && record.attributes.phase === 'exercise' && record.attributes.errorType === 'Error'))
  assert.equal(JSON.parse(await readFile(join(directory, 'worker-log.json'), 'utf8')).complete, true)
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
  assert.equal(manifest.logLevel, 'warn')
})

test('evaluation assembly fixtures compile through the current package contract without credentials', async () => {
  const directory = join(source.directory, 'evals/fixtures')
  for (const name of (await readdir(directory)).filter(name => name.endsWith('.yaml'))) {
    await assert.doesNotReject(() => buildAssembly(join(directory, name)), name)
  }
})

test('grading has a declared bounded allowance independent of subject execution', () => {
  const definition = {id: 'assessment-budget', version: '1', description: 'Budget witness', boundary: 'contract', modelMode: 'none',
    timeoutMs: 1000, evidenceBytes: 1000, async run() {},
    graders: [{id: 'check', version: '1', required: true, assess: () => ({status: 'pass' as const, explanation: 'Done', evidence: ['result']})}]} as const
  assert.equal(scenario({...definition, assessmentTimeoutMs: 300000}).timeoutMs, 1000)
  for (const assessmentTimeoutMs of [0, -1, 600001, Infinity, 1.5]) assert.throws(() => scenario({...definition, assessmentTimeoutMs}), /Invalid evaluation scenario/)
})

test('queued evidence owns the original bytes before the producer reuses its buffer', async () => {
  const directory = join(root, 'evidence-byte-ownership'), evidence = new Evidence(directory, 1000)
  const original = Buffer.from('original evidence'), supplied = Buffer.from(original)
  const pending = evidence.save('original.bin', supplied, 'application/octet-stream')
  supplied.fill(0)
  await pending
  await evidence.seal()
  const reader = await EvidenceReader.open(directory)
  assert.deepEqual(Buffer.from(await reader.bytes('original.bin')), original)
  await reader.verify()
})

test('evaluation evidence is immutable, bounded, verified and redacted', async () => {
  const directory = join(root, 'evidence-test'), evidence = new Evidence(directory, 1000, new Redactor(['private-value']))
  assert.equal(evidence.remainingBytes, 1000)
  await evidence.json('result', {api_key: 'hidden', detail: 'private-value', okay: 1})
  await assert.rejects(evidence.json('result', {}), /duplicate/)
  await assert.rejects(evidence.json('../escape', {}), /Invalid/)
  await assert.rejects(evidence.text('oversized', 'x'.repeat(1001)), /allowance/)
  await evidence.seal()
  await assert.rejects(evidence.json('late', {}), /sealed/)
  const reader = await EvidenceReader.open(directory)
  assert.equal(evidence.remainingBytes, 1000 - reader.index.entries.reduce((total, entry) => total + entry.bytes, 0))
  assert.deepEqual(await reader.json('result'), {api_key: '[REDACTED]', detail: '[REDACTED]', okay: 1})
  assert.equal(reader.index.gaps.length, 2)
  await reader.verify()
  await writeFile(join(directory, 'objects', reader.index.entries[0]!.hash), 'corruption')
  await assert.rejects(reader.verify(), /integrity/)
})

test('binary evidence that contains a host secret is retained unchanged and prevents a complete pass', async () => {
  const directory = join(root, 'evidence-binary'), secret = 'host-secret-"quoted"-value'
  const evidence = new Evidence(directory, 100000, new Redactor([secret, 'abc']))
  // The value is split across stream chunks and, in the second item, JSON-escaped inside a recorded Tool result.
  await evidence.save('split.bundle', (async function* () { yield Buffer.from('prefix host-secret-"quo'); yield Buffer.from('ted"-value suffix') })(), 'application/octet-stream')
  await evidence.save('escaped.bundle', Buffer.from(JSON.stringify({stdout: `SECRET=${secret}`})), 'application/octet-stream')
  await evidence.save('clean.bundle', Buffer.from('abc is too short to identify a credential'), 'application/octet-stream')
  await evidence.seal()
  const reader = await EvidenceReader.open(directory)
  assert.deepEqual(reader.index.gaps, ['split.bundle', 'escaped.bundle'].map(name => name + ': secret material of the evaluating host is present in this evidence; it is retained unchanged'))
  assert.equal((await reader.bytes('split.bundle')).toString(), 'prefix host-secret-"quoted"-value suffix')
  await reader.verify()
})

test('published Tool schemas retain credential parameter names while input values and known secrets stay redacted', async () => {
  const directory = join(root, 'evidence-public-schema'), evidence = new Evidence(directory, 10000, new Redactor(['known-private-value']))
  const schema = {type: 'object', properties: {secret: {type: 'string', description: 'Bearer token reference'}, password: {type: 'string'}}}
  await evidence.json('contract', {input: schema}, {publicSchemas: [schema]})
  // An identical-looking business object is not a schema merely because of its keys.
  await evidence.json('business', {input: schema, args: {secret: 'hidden', properties: {password: 'hidden-too'}, looksLikeSchema: structuredClone(schema)}}, {publicSchemas: [schema]})
  const exposed = {...schema, description: 'known-private-value'}
  await evidence.json('exposed-contract', exposed, {publicSchemas: [exposed]})
  await evidence.seal()
  const reader = await EvidenceReader.open(directory)
  assert.deepEqual(await reader.json('contract'), {input: schema})
  assert.deepEqual(await reader.json('business'), {input: schema, args: {secret: '[REDACTED]', properties: {password: '[REDACTED]'},
    looksLikeSchema: {type: 'object', properties: {secret: '[REDACTED]', password: '[REDACTED]'}}}})
  assert.equal((await reader.json<{description: string}>('exposed-contract')).description, '[REDACTED]')
  assert.deepEqual(reader.index.gaps, ['business: evidence was redacted', 'exposed-contract: evidence was redacted'])
})

test('an unsealed desktop session retains the isolated machine state without presenting it as History evidence', async () => {
  const session = join(root, 'unsealed-session'), collected = join(root, 'unsealed-collected')
  await mkdir(join(session, 'profile', 'machine'), {recursive: true})
  await writeFile(join(session, 'profile', 'machine', 'machine.sqlite'), 'durable-state')
  const evidence = new Evidence(collected, 10000)
  assert.deepEqual(await retainUnsealedState(session, evidence), ['machine.sqlite'], 'An absent journal is not invented')
  await evidence.seal()
  const reader = await EvidenceReader.open(collected)
  assert.deepEqual(reader.index.entries.map(entry => entry.name), ['desktop/unsealed/machine.sqlite'])
  assert.equal(new TextDecoder().decode(await reader.bytes('desktop/unsealed/machine.sqlite')), 'durable-state')
  assert.ok(!reader.index.entries.some(entry => entry.name === 'desktop/history.bundle'), 'Raw state never satisfies a History grader')
  // A session without a local machine, such as one attached to a remote owner, has nothing to retain.
  assert.deepEqual(await retainUnsealedState(join(root, 'no-such-session'), new Evidence(join(root, 'unsealed-empty'), 1000)), [])
})

test('sealed desktop diagnostics preserve durable state when the original History export failed', async () => {
  const session = join(root, 'sealed-without-history'), collected = join(root, 'sealed-without-history-collected')
  await mkdir(join(session, 'profile', 'machine'), {recursive: true})
  const original = Buffer.from('original closed durable state')
  await writeFile(join(session, 'profile', 'machine', 'machine.sqlite'), original)
  const source = new Evidence(join(session, 'evidence'), 10000)
  await source.json('failure', {message: 'Original journey failed'})
  await source.gap('history.bundle: original export timed out')
  await source.seal()
  const destination = new Evidence(collected, 10000)
  await collectDesktopEvidence(session, destination)
  await destination.seal()
  const reader = await EvidenceReader.open(collected)
  assert.deepEqual(Buffer.from(await reader.bytes('desktop/unsealed/machine.sqlite')), original)
  assert.deepEqual(await reader.json('desktop/failure'), {message: 'Original journey failed'})
  assert.ok(reader.index.gaps.includes('Desktop: history.bundle: original export timed out'))
  assert.ok(!reader.index.entries.some(entry => entry.name === 'desktop/history.bundle'))
  assert.deepEqual(await readFile(join(session, 'profile', 'machine', 'machine.sqlite')), original)
})

test('desktop screenshot timeout retries only the observation and retains the original failure', async () => {
  const original = Object.assign(new Error('The original capture timed out'), {name: 'TimeoutError'})
  const observed: Error[] = [], allowances: number[] = [], pixels = Buffer.from('captured original page')
  let attempts = 0
  const page = {isClosed: () => false, screenshot: async (options?: {timeout?: number}) => {
    allowances.push(options!.timeout!)
    if (++attempts === 1) throw original
    return pixels
  }}
  assert.deepEqual(await desktopScreenshot(page, new AbortController().signal, Date.now() + 10000, e => observed.push(e)), pixels)
  assert.deepEqual(observed, [original]); assert.equal(attempts, 2)
  assert.ok(allowances[1]! > 0 && allowances[1]! <= 10000)
  for (const condition of ['cancelled', 'closed', 'expired', 'other-error', 'second-timeout']) {
    const cancellation = new AbortController(); let calls = 0, retries = 0
    const failure = condition === 'other-error' ? new Error('Protocol closed') : original
    const subject = {isClosed: () => condition === 'closed', screenshot: async () => {
      calls++; if (condition === 'cancelled') cancellation.abort(failure)
      throw failure
    }}
    await assert.rejects(desktopScreenshot(subject, cancellation.signal, Date.now() + (condition === 'expired' ? -1 : 10000), () => retries++), e => e === failure)
    assert.equal(calls, condition === 'second-timeout' ? 2 : 1)
    assert.equal(retries, condition === 'second-timeout' ? 1 : 0)
  }
})

test('trial failures preserve evidence and cannot become successful grades', async () => {
  for (const [mode, status] of [['pass', 'pass'], ['fail', 'fail'], ['partial', 'inconclusive'], ['grader-error', 'error'],
    ['invalid-reference', 'error'], ['cleanup-error', 'error'], ['collect-error', 'error'], ['exercise-error', 'error'], ['exit', 'error']] as const) {
    const directory = join(root, mode)
    const report = await runTrial(source, directory, {scenario: witness, input: {mode}, environment: {OPENROUTER_API_KEY: 'sensitive-test-value'}})
    assert.equal(report.status, status, JSON.stringify(report))
    const reader = await EvidenceReader.open(join(directory, 'evidence'))
    assert.equal((await reader.json<{mode: string}>('result')).mode, mode)
    assert.ok(!(await readFile(join(directory, 'worker.log'), 'utf8')).includes('sensitive-test-value'))
    if (mode !== 'exit') assert.equal(await readFile(join(directory, 'cleaned'), 'utf8'), 'yes')
    assert.equal(report.workerProcess?.code, mode === 'exit' ? 17 : 0)
    assert.equal(report.workerProcess?.signal, null)
    assert.ok(report.workerProcess!.pid! > 0)
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'report.json'), 'utf8')), report)
    if (mode === 'exit') {
      assert.match(report.errors.at(-1)!.message, /child ended: code=17, signal=null;.*ENOENT/)
      assert.equal(reader.index.sealed, false, 'An exit receipt cannot seal the worker evidence')
      assert.equal(report.assessment, undefined)
    }
  }
})

test('an abruptly signalled evaluator retains the direct child outcome and original unsealed evidence', {skip: process.platform !== 'linux'}, async () => {
  const directory = join(root, 'signalled-worker'), controller = new AbortController()
  const pending = runTrial(source, directory, {scenario: witness, input: {mode: 'hang'}, signal: controller.signal})
  try {
    const deadline = Date.now() + 8000
    let original: string | undefined
    while (!original) {
      const bytes = await readFile(join(directory, 'evidence', 'index.json'), 'utf8').catch(() => undefined)
      if (bytes && JSON.parse(bytes).entries.some((entry: {name: string}) => entry.name === 'result')) original = bytes
      else {assert.ok(Date.now() < deadline, 'Worker must retain its original evidence before the injected loss'); await delay(25)}
    }
    // Signal only this supervisor's direct child with the exact trial argument.
    // With bwrap, this is the launcher; do not guess a nested namespace PID.
    const children: number[] = []
    for (const pid of (await readdir('/proc')).filter(name => /^\d+$/.test(name))) {
      const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
      if (!command.split('\0').includes(directory)) continue
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')
      if (Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) === process.pid) children.push(Number(pid))
    }
    assert.equal(children.length, 1)
    process.kill(children[0]!, 'SIGKILL')
    const report = await pending
    assert.equal(report.status, 'error')
    assert.deepEqual(report.workerProcess, {pid: children[0], launcher: isolation({read: [], write: []}) ? 'isolation' : 'node', code: null, signal: 'SIGKILL'})
    assert.match(report.errors.at(-1)!.message, /child ended: code=null, signal=SIGKILL;.*ENOENT/)
    assert.equal(await readFile(join(directory, 'evidence', 'index.json'), 'utf8'), original)
    const reader = await EvidenceReader.open(join(directory, 'evidence'))
    assert.equal(reader.index.sealed, false); assert.equal(report.assessment, undefined)
    assert.equal((await reader.json<{mode: string}>('result')).mode, 'hang')
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'report.json'), 'utf8')), report)
  } finally {controller.abort(); await pending}
})

test('a host credential found in retained evidence prevents a clean pass, also when regrading', async () => {
  // The value is never given to the worker, so the worker cannot redact it; only the supervisor knows it.
  const note = 'host-only-credential-value', input = {mode: 'pass', note}
  const clean = await runTrial(source, join(root, 'exposure-unknown'), {scenario: witness, input})
  assert.equal(clean.status, 'pass', JSON.stringify(clean))
  const directory = join(root, 'exposure')
  const report = await runTrial(source, directory, {scenario: witness, input, hostSecrets: [note, 'short']})
  assert.equal(report.status, 'inconclusive', JSON.stringify(report))
  assert.match(report.errors.at(-1)!.message, /Secret material of the evaluating host is present in evidence: result\./)
  assert.equal(report.assessment?.status, 'pass', 'The grades themselves are not rewritten')
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'report.json'), 'utf8')), report)
  assert.equal((await (await EvidenceReader.open(join(directory, 'evidence'))).json<{note: string}>('result')).note, note, 'Evidence stays unchanged')
  const regraded = await runTrial(source, join(root, 'exposure-regrade'), {scenario: witness, hostSecrets: [note]}, join(root, 'exposure-unknown'))
  assert.equal(regraded.status, 'inconclusive', JSON.stringify(regraded))
})

test('concurrent trials own independent state; reassessment does not run the subject again', async () => {
  const directories = ['parallel-a', 'parallel-b'].map(name => join(root, name))
  const reports = await Promise.all(directories.map(directory => runTrial(source, directory, {scenario: witness})))
  assert.ok(reports.every(report => report.status === 'pass'), JSON.stringify(reports))
  const owners = await Promise.all(directories.map(directory => readFile(join(directory, 'workspace', 'owned.txt'), 'utf8')))
  assert.deepEqual(owners, directories)
  const original = directories[0]!
  const index = await readFile(join(original, 'evidence', 'index.json'), 'utf8')
  const assessed = await runTrial(source, join(root, 'reassess'), {scenario: witness}, original)
  assert.equal(assessed.status, 'pass', JSON.stringify(assessed))
  assert.equal(await readFile(join(original, 'evidence', 'index.json'), 'utf8'), index)
  assert.equal((await readdir(join(original, 'assessments'))).length, 2)
  await assert.rejects(readFile(join(root, 'reassess', 'workspace', 'owned.txt')), /ENOENT/)
})

test('external cancellation terminates an uncooperative worker and retains an interrupted report', async () => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 1000)
  const report = await runTrial(source, join(root, 'interrupted'), {scenario: witness, input: {mode: 'hang'}, signal: controller.signal})
  clearTimeout(timer)
  assert.equal(report.status, 'interrupted', JSON.stringify(report))
})

test('the same runner accepts an independently authored bundle and a negative outcome witness', async () => {
  const bytes = buildComposition([{path: 'main.md', content: `---
name: echo
description: Return structured input without changing it.
language: javascript
input: {}
output: {}
---
export default input => input`}], 'echo')
  for (const expected of [{retained: ['payload', 4]}, {wrong: true}]) {
    const correct = 'retained' in expected
    const report = await runTrial(source, join(root, correct ? 'bundle-positive' : 'bundle-negative'), {
      scenario: 'evals/scenarios/bundle.ts', input: {bundle: Buffer.from(bytes).toString(), entry: 'echo', input: {retained: ['payload', 4]}, expected},
    })
    assert.equal(report.status, correct ? 'pass' : 'fail', JSON.stringify(report))
  }
})

test('comparison retains failures and resets a consecutive streak on failure or changed revision', () => {
  assert.deepEqual(summary([{status: 'pass', variant: 'a'}, {status: 'fail', variant: 'a'}, {status: 'pass', variant: 'a'}, {status: 'pass', variant: 'b'}]),
    {attempted: 4, counts: {pass: 3, fail: 1}, consecutive: 1})
  assert.throws(() => sourcePath('/safe', '../elsewhere'), /snapshot/)
})

test('external client failures use the same trial and evidence lifecycle', async () => {
  for (const code of [0, 4]) {
    const report = await runTrial(source, join(root, 'process-' + code), {scenario: 'evals/fixtures/process.ts', input: {code}})
    assert.equal(report.status, code === 0 ? 'pass' : 'fail', JSON.stringify(report))
  }
})

test('redaction cannot turn different business values into a passing comparison', async () => {
  const directory = join(root, 'redacted-comparison'), evidence = new Evidence(join(directory, 'evidence'), 4096)
  await evidence.json('result', {expected: {password: 'first'}, actual: {password: 'different'}})
  await evidence.seal()
  const result = await assess(directory, [{id: 'comparison', version: '1', required: true, async assess(reader) {
    const value = await reader.json<{expected: unknown; actual: unknown}>('result')
    return {status: JSON.stringify(value.expected) === JSON.stringify(value.actual) ? 'pass' : 'fail',
      explanation: 'Compare the retained values.', evidence: ['result']}
  }}], source.hash, new AbortController().signal)
  assert.equal(result.status, 'inconclusive')
})

test('a crashed worker cannot leave its ordinary process group running', {skip: process.platform !== 'linux'}, async () => {
  const directory = join(root, 'crashed-child')
  const report = await runTrial(source, directory, {scenario: witness, input: {mode: 'exit-child'}})
  assert.equal(report.status, 'error')
  assert.ok(Number(await readFile(join(directory, 'child-pid'), 'utf8')) > 0, 'The fixture started its child')
  // The recorded PID belongs to the trial's own namespace when it is isolated, so find the child by its
  // marker argument. A killed process can briefly remain as an init-owned zombie until reaped.
  for (const pid of (await readdir('/proc')).filter(name => /^\d+$/.test(name))) {
    const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
    if (!command.split('\0').includes(directory)) continue
    assert.match(await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => ') Z '), /\) Z /, 'The child of a crashed worker is still running: ' + pid)
  }
})

test('a Linux trial cannot read host files or see host processes outside its own directories', {skip: !isolation({read: [], write: []})}, async () => {
  // The marker stands for any file of the evaluating user: an environment file, a key store, another trial.
  const marker = join(root, 'host-only.txt'), directory = join(root, 'confined')
  await writeFile(marker, 'host-value')
  const report = await runTrial(source, directory, {scenario: witness, input: {probe: marker}})
  assert.equal(report.status, 'pass', JSON.stringify(report))
  assert.equal(JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')).isolation, 'filesystem')
  const {reach} = await (await EvidenceReader.open(join(directory, 'evidence'))).json<{reach: {probe: string; home: string[]; processes: number}}>('result')
  assert.equal(reach.probe, 'ENOENT', 'A host file outside the trial is absent, not merely unreadable')
  // The user's real home keeps only the parents of the bound runtime and dependency paths; the namespace holds only the trial's processes.
  const allowed = new Set([dirname(dirname(process.execPath)), source.directory, directory, ...source.dependencies ?? []]
    .map(path => relative(userInfo().homedir, path)).filter(path => !path.startsWith('..')).map(path => path.split(sep)[0]))
  assert.ok(reach.home.every(name => allowed.has(name)), 'Unexpected home entry: ' + reach.home.filter(name => !allowed.has(name)).join(', '))
  assert.ok(reach.processes <= 8, 'visible processes: ' + reach.processes)
  assert.equal(await readFile(join(directory, 'workspace', 'owned.txt'), 'utf8'), directory, 'The trial still owns its directory')
})

test('standalone authoring evaluations compile the current shared guide without active reference placeholders', () => {
  const source = authorSource('receive')
  assert.ok(buildComposition([source], 'author').length > 0)
  const parsed = parseSource(source.content)
  assert.ok('instructions' in parsed)
  assert.ok(parseTemplate(parsed.instructions, 'env', 1_048_576).every(part => typeof part === 'string'))
})

test('resource leases wait without stealing ownership and cancellation leaves the owner intact', async () => {
  const resource = 'queued-' + root, directory = join(root, 'leases')
  const first = await lease(resource, 'first', directory)
  const controller = new AbortController()
  const waiting = lease(resource, 'cancelled', directory, controller.signal)
  controller.abort(new Error('Cancelled waiter'))
  await assert.rejects(waiting, /abort|Cancelled waiter/i)
  await assert.rejects(lease(resource, 'intruder', directory), /reserved/)
  const second = lease(resource, 'second', directory, AbortSignal.timeout(5000))
  await first()
  await (await second)()
  await (await lease(resource, 'third', directory))()
})
