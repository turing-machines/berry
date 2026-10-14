import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Logger, logError, type LogRecord, type LogFields} from '../utils/log.ts'
import {LogQueue} from '../adapters/log/queue.ts'
import {LogFile} from '../adapters/log/node.ts'
import {logReport} from '../adapters/log/report.ts'
import {History} from '../machine/history/history.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {compose} from '../composition/compose.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {FaultStore, limits, program, TestClock, tool} from './helpers.ts'
import {ClientLogging} from '../clients/shared/logging.ts'

test('browser layout notifications remain classified without swallowing exceptions or logging event text', async () => {
  const lines:string[]=[]
  const diagnostics=new ClientLogging({runId:'browser-errors',write:async line=>{lines.push(line)}})
  diagnostics.browserFailure({message:'ResizeObserver loop completed with undelivered notifications.'})
  diagnostics.browserFailure({message:'private authored text',error:new TypeError('private secret')})
  diagnostics.browserFailure({message:'unknown private event'})
  diagnostics.browserFailure({message:'private exception',error:new TypeError('private value'),
    filename:'https://private.example/_expo/static/js/web/index-0123456789abcdef0123456789abcdef.js',lineno:41,colno:763})
  diagnostics.browserFailure({message:'private script',error:new Error('private value'),
    filename:'https://private.example/private.js?token=private',lineno:41,colno:763})
  await diagnostics.close()
  const records=lines.map(line=>JSON.parse(line)),layout=records.find(record=>record.name==='client.layout')
  assert.equal(layout.severityText,'warn')
  assert.equal(layout.attributes.reason,'resize-observer-loop')
  const failures=records.filter(record=>record.name==='client.failure')
  assert.deepEqual(failures.map(record=>record.attributes.errorType),['TypeError','UnknownError','TypeError','Error'])
  assert.equal(failures[2].attributes.sourceId,'renderer:0123456789abcdef0123456789abcdef')
  assert.equal(failures[2].attributes.sourceLine,41)
  assert.equal(failures[2].attributes.sourceColumn,763)
  assert.equal(failures[3].attributes.sourceId,undefined)
  assert.equal(failures[3].attributes.sourceLine,undefined)
  assert.ok(failures.every(record=>record.severityText==='error'))
  assert.ok(!lines.join('').includes('private'))
})
import {Api} from '../clients/shared/api.ts'
import {State} from '../machine/history/state.ts'
import {Usage} from '../machine/usage.ts'
import {describeModels} from '../composition/models.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'

function testLogger({now = () => 0, monotonic = () => performance.now(), ...options}:
  Omit<ConstructorParameters<typeof Logger>[0], 'timestamp' | 'monotonic'> & {now?: () => number; monotonic?: () => number}) {
  return new Logger({...options, timestamp: () => new Date(now()).toISOString(), monotonic})
}

test('structured logs isolate context and reject payload fields without evaluating disabled producers', () => {
  const records: LogRecord[] = [], log = testLogger({sink: {write: record => {records.push(record)}},
    level: 'warn,control=debug', now: () => 0})
  log.emit('info', 'invisible', () => {throw new Error('Disabled producer was evaluated')})
  const first = log.scope('control').with({executionId: 'machine/execution/1'})
  const second = log.scope('control').with({executionId: 'machine/execution/2'})
  first.emit('info', 'call.completed', {outcome: 'completed', durationMs: 12, body: 'private-input',
    message: 'private-error', token: 'private-token', path: '/private/profile', statusCode: NaN,
    nested: {secret: 'private-nested'}} as unknown as LogFields)
  second.emit('debug', 'call.dispatched')
  assert.equal(records.length, 2)
  assert.deepEqual(records[0]!.attributes, {executionId: 'machine/execution/1', outcome: 'completed', durationMs: 12})
  assert.equal(records[1]!.attributes.executionId, 'machine/execution/2')
  assert.equal(records[0]!.severityNumber, 9)
  assert.equal(records[0]!.timestamp, '1970-01-01T00:00:00.000Z')
  assert.equal(JSON.stringify(records).includes('private'), false)
  assert.equal(log.statistics.filtered, 1)
  assert.equal(log.statistics.invalid, 6)
  assert.throws(() => testLogger({sink: {write() {}}, level: 'inof'}), /threshold/)
  assert.throws(() => testLogger({sink: {write() {}}, level: 'info,control=unknown'}), /threshold/)
})

test('sink, clock, lazy producer and hostile error failures stay outside operation semantics', () => {
  const log = testLogger({sink: {write() {throw new Error('disk secret')}}, now: () => 0})
  assert.doesNotThrow(() => log.emit('error', 'example.failed', {outcome: 'unknown'}))
  assert.doesNotThrow(() => log.emit('error', 'example.failed', () => {throw new Error('input secret')}))
  assert.equal(log.statistics.failures, 2)
  const clock = testLogger({sink: {write() {}}, now: () => Infinity, monotonic: () => {throw new Error('clock')}})
  assert.doesNotThrow(() => clock.emit('info', 'example.completed'))
  assert.equal(clock.time(), 0)
  const error = Object.assign(new Error('private message'), {name: 'private-name', code: 'private-code', status: 429, headers: {authorization: 'private-token'}})
  assert.deepEqual(logError(error), {errorType: 'Error', errorCode: undefined, statusCode: 429})
  assert.deepEqual(logError(Object.defineProperty(new Error(), 'name', {get() {throw new Error('getter')}})), {errorType: 'UnknownError'})
})

test('filtered operation detail retains bounded duration summaries and off disables them', () => {
  const log = testLogger({sink: {write() {}}, level: 'warn'})
  for (const durationMs of [3, 8, 120, 70000]) log.scope('history').emit('debug', 'append', {durationMs, outcome: 'completed'})
  assert.deepEqual(log.measurements, [{category: 'history', operation: 'append', phase: 'operation', count: 4, failures: 0, meanMs: 17532.75,
    maximumMs: 70000, p50UpperMs: 10, p95UpperMs: undefined, p99UpperMs: undefined, overflow: 1}])
  for (let index = 0; index < 300; index++) log.emit('debug', `bounded.event${index}`, {durationMs: 1})
  assert.equal(log.measurements.length, 128)
  assert.equal(log.statistics.unmeasured, 173)
  const off = Logger.silent()
  off.emit('info', 'ignored', {durationMs: 1})
  assert.deepEqual(off.measurements, [])
})

test('bounded queue counts losses under a stalled output and reports an incomplete flush', async () => {
  const gate = Promise.withResolvers<void>(), lines: string[] = []
  const queue = new LogQueue(async line => {await gate.promise; lines.push(line)}, {bytes: 1024, recordBytes: 512})
  const log = testLogger({sink: queue})
  for (let index = 0; index < 100; index++) log.emit('info', 'operation.completed', {count: index})
  log.emit('error', 'operation.failed')
  assert.ok(queue.statistics.queuedBytes <= 1024)
  assert.ok(queue.statistics.dropped > 90)
  assert.equal(await queue.flush(5), false)
  gate.resolve()
  assert.equal(await queue.close(), true)
  assert.ok(lines.some(line => line.includes('operation.failed')), 'A detail flood leaves reserved room for failures')
  assert.equal(lines.length + queue.statistics.dropped, 101)
  log.emit('info', 'after.close')
  assert.equal(lines.length + queue.statistics.dropped, 102)
})

test('a failed output loses only its record and later writes continue', async () => {
  const lines: string[] = []
  let attempt = 0
  const queue = new LogQueue(async line => {if (++attempt === 1) throw new Error('ENOSPC'); lines.push(line)})
  const log = testLogger({sink: queue})
  log.emit('error', 'first.failed'); log.emit('info', 'second.completed')
  assert.equal(await queue.close(), true)
  assert.deepEqual(queue.statistics, {written: 1, dropped: 1, failures: 1, queuedBytes: 0})
  assert.match(lines[0]!, /second.completed/)
})

test('log file rotation preserves recent complete lines and restart appends without touching neighboring files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-logging-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'runtime.jsonl'), records: string[] = []
  await writeFile(join(directory, 'neighbor.jsonl'), 'neighbor evidence')
  const file = new LogFile(path, {bytes: 512, generations: 2})
  const queue = new LogQueue(line => {records.push(line); return file.write(line)})
  const log = testLogger({sink: queue, now: () => 0})
  for (let count = 0; count < 9; count++) log.emit('info', 'operation.completed', {count})
  assert.equal(await queue.close(), true)
  await file.close()
  const current = await readFile(path, 'utf8')
  const reopened = new LogFile(path, {bytes: 512, generations: 2})
  await reopened.write('{}\n'); await reopened.close()
  assert.equal(await readFile(path, 'utf8'), current + '{}\n')
  const names = await readdir(directory)
  assert.equal(names.length, 5)
  assert.equal(await readFile(join(directory, 'neighbor.jsonl'), 'utf8'), 'neighbor evidence')
  const retained: number[] = []
  for (const name of ['runtime.jsonl.2', 'runtime.jsonl.1', 'runtime.jsonl']) {
    const file = join(directory, name)
    assert.ok((await stat(file)).size <= 512)
    for (const line of (await readFile(file, 'utf8')).trim().split('\n')) {
      const record = JSON.parse(line) as LogRecord
      if (record.attributes) retained.push(record.attributes.count as number)
    }
  }
  assert.deepEqual(retained, [4, 5, 6, 7, 8])
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600)
})

test('a second log writer cannot rotate a live owner and can open after its release', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-log-ownership-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'runtime.jsonl')
  const first = new LogFile(path), second = new LogFile(path)
  t.after(async () => {await first.close(); await second.close()})
  await first.write('first\n')
  await assert.rejects(second.write('second\n'), /locked/)
  assert.equal(await readFile(path, 'utf8'), 'first\n')
  await first.close()
  await second.write('second\n')
  assert.equal(await readFile(path, 'utf8'), 'first\nsecond\n')
})

test('Control logs committed causality and uncertain Tool outcome without copying inputs or replaying restored events', async t => {
  const records: LogRecord[] = [], store = new MemoryStore(), clock = new TestClock()
  let monotonic = 10
  const log = testLogger({sink: {write: record => {records.push(record)}}, level: 'debug', monotonic: () => monotonic})
  const bindings = new Bindings([program(({state, results}) => state === null
    ? {state: 'private-state', consume: [], calls: [{target: 'echo', args: 'private-argument'}]}
    : {state: null, consume: results.map(result => result.id), calls: [], result: {status: 'completed', content: 'private-output'}}),
  tool(() => {monotonic += 7; throw new Error('private-provider-secret')})])
  const history = await History.open(store, () => 'logging-machine', {log})
  const control = await Control.open(history, bindings, clock, 2, log)
  t.after(() => control.close())
  const id = await control.start('main', 'private-input', ['echo'], limits)
  await control.run(id)
  assert.equal(control.view(id).calls[0]!.outcome!.status, 'unknown')
  const dispatch = records.find(record => record.name === 'call.dispatched')!
  const completed = records.find(record => record.name === 'call.completed')!
  assert.equal(dispatch.attributes.callId, completed.attributes.callId)
  assert.equal(completed.attributes.executionId, id)
  assert.equal(completed.attributes.outcome, 'unknown')
  assert.equal(records.find(record => record.name === 'tool.observed')!.attributes.durationMs, 7)
  assert.equal(JSON.stringify(records).includes('private-'), false)
  const original = await Array.fromAsync(store.read())
  await control.close()
  records.length = 0
  const restoredHistory = await History.open(new MemoryStore(original), () => 'unused', {log})
  const restored = await Control.open(restoredHistory, bindings, clock, 2, log)
  t.after(() => restored.close())
  assert.deepEqual(await restored.run(id), await restored.outcome(control.view(id).outcome!))
  assert.equal(records.some(record => record.name === 'call.dispatched' || record.name === 'call.completed'), false)
  assert.equal(records.filter(record => record.name === 'control.restore').length, 1)
})

test('logging and a throwing sink leave exact accepted History unchanged', async () => {
  async function run(log: Logger) {
    const store = new MemoryStore(), history = await History.open(store, () => 'same-machine', {log})
    const control = await Control.open(history, new Bindings([program(() => ({state: null, consume: [], calls: [],
      result: {status: 'completed', content: 'same-result'}}))]), new TestClock(), 1, log)
    try {await control.run(await control.start('main', 'same-input', [], limits)); return await Array.fromAsync(store.read())}
    finally {await control.close()}
  }
  const silent = await run(Logger.silent())
  assert.deepEqual(await run(testLogger({sink: {write() {throw new Error('broken sink')}}})), silent)
})

test('an uncertain storage append is diagnosed as unknown and never as successful', async t => {
  const store = new FaultStore(), records: LogRecord[] = []
  const log = testLogger({sink: {write: record => {records.push(record)}}, level: 'debug'})
  const history = await History.open(store, () => 'failed-storage', {log})
  t.after(() => history.close())
  store.failAt = 1; store.after = true
  await assert.rejects(history.commit(1, [{type: 'test'}]), /Injected/)
  assert.equal(history.available, false)
  const append = records.filter(record => record.name === 'history.append' && record.attributes.revision === 1)
  assert.equal(append.length, 1)
  assert.equal(append[0]!.attributes.outcome, 'unknown')
})

test('analysis reads bounded original lines and keeps cumulative summaries once per run', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-log-report-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const lines: string[] = [], log = testLogger({sink: {write: record => {lines.push(JSON.stringify(record))}}}).with({runId: 'run-one'})
  log.scope('history').emit('debug', 'history.append', {durationMs: 3, outcome: 'completed'})
  for (const fields of log.measurements) log.scope('logging').emit('info', 'operation.summary', fields)
  log.scope('history').emit('debug', 'history.append', {durationMs: 14, outcome: 'completed'})
  for (const fields of log.measurements) log.scope('logging').emit('info', 'operation.summary', fields)
  const path = join(directory, 'events.jsonl')
  await writeFile(path, lines.join('\n') + '\n' + 'x'.repeat(50_000) + '\n{malformed}\n' + lines.at(-1) + '\n' + '{"tail":true}')
  const report = await logReport([path])
  assert.equal(report.records, 2)
  assert.equal(report.measurements.length, 1)
  assert.equal(report.measurements[0]!.fields.count, 2)
  assert.equal(report.measurements[0]!.fields.maximumMs, 14)
  assert.equal(report.oversized, 1)
  assert.equal(report.invalid, 2)
  assert.equal(report.outOfOrder, 1)
  assert.equal(JSON.stringify(report).includes('malformed'), false)
})

test('real SQLite observations retain payload only in History and preserve private file output', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-log-sqlite-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'history.sqlite'), logs: LogRecord[] = []
  const log = testLogger({sink: {write: record => {logs.push(record)}}, level: 'trace'})
  const history = await History.open(new FileStore(path), () => 'sqlite-log-test', {log, cacheBytes: 0})
  try {
    const ref = await history.retain({text: 'private-sqlite-payload', secret: 'private-sqlite-secret'})
    assert.deepEqual(await history.value(ref), {text: 'private-sqlite-payload', secret: 'private-sqlite-secret'})
    assert.ok(logs.some(record => record.name === 'history.read' && record.attributes.cached === false))
    assert.ok(logs.some(record => record.name === 'history.append' && record.attributes.outcome === 'completed'))
    assert.equal(JSON.stringify(logs).includes('private-'), false)
  } finally {await history.close()}
})

test('HTTP logs retain route classes, refusal and response lifetime without capabilities or query input', async t => {
  const records: LogRecord[] = [], log = testLogger({sink: {write: record => {records.push(record)}}, level: 'debug'})
  const machine = await compose(new MemoryStore(), [], 1, {log})
  const token = 'private-token-never-logged-123456789012345'
  const host = new Host(machine, {token, limits: {calls: 2, steps: 4, concurrency: 1, timeout: 5000}}, new SystemClock(), [], undefined, undefined, log)
  t.after(() => host.close())
  const url = await host.listen()
  for (const [path, authorization, status] of [['/machine', 'Bearer ' + token, 200],
    ['/resources/private-capability?code=private-code', 'Bearer private-credential', 401],
    ['/values/private-value-id', 'Bearer ' + token, 404]] as const) {
    const response = await fetch(url + path, {headers: {authorization}, signal: AbortSignal.timeout(5000)})
    assert.equal(response.status, status); await response.text()
  }
  await host.close()
  const requests = records.filter(record => record.name === 'http.request')
  assert.deepEqual(requests.map(record => record.attributes.statusCode), [200, 401, 404])
  assert.deepEqual(requests.map(record => record.attributes.route), ['machine', 'admission', 'values'])
  assert.ok(requests.every(record => typeof record.attributes.durationMs === 'number' && record.attributes.complete))
  assert.equal(JSON.stringify(records).includes('private-'), false)
})

test('a restart preserves an unfinished old line without corrupting its new record', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-log-tail-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'runtime.jsonl')
  await writeFile(path, '{"unfinished":')
  const file = new LogFile(path), queue = new LogQueue(line => file.write(line)), log = testLogger({sink: queue})
  log.emit('info', 'process.started')
  await queue.close(); await file.close()
  const report = await logReport([path])
  assert.equal(report.invalid, 1)
  assert.equal(report.records, 1)
  assert.equal(report.events[0]!.event, 'platform:process.started')
})

test('client request observations correlate with the actual server without retaining URL or payload', async t => {
  const records: LogRecord[] = [], log = testLogger({sink: {write: record => {records.push(record)}}, level: 'debug'})
  const machine = await compose(new MemoryStore(), [], 1, {log})
  const token = 'private-client-token-12345678901234567890'
  const host = new Host(machine, {token, limits: {calls: 2, steps: 4, concurrency: 1, timeout: 5000}}, new SystemClock(), [], undefined, undefined, log)
  t.after(() => host.close())
  const api = new Api({url: await host.listen(), token}, fetch, 'stream', log)
  await api.info(AbortSignal.timeout(5000))
  await assert.rejects(api.resource('private-component', AbortSignal.timeout(5000), {password: 'private-password'}))
  await host.close()
  const server = records.filter(record => record.name === 'http.request')
  const client = records.filter(record => record.name === 'request.headers')
  assert.equal(server.length, 2); assert.equal(client.length, 2)
  assert.deepEqual(client.map(record => record.attributes.requestId), server.map(record => record.attributes.requestId))
  assert.notEqual(client[0]!.attributes.requestId, client[1]!.attributes.requestId)
  assert.equal(client[1]!.attributes.outcome, 'refused')
  assert.equal(JSON.stringify(records).includes('private-'), false)
})

test('client observation failure logs bounded metadata and cancels the original stream', async () => {
  const records: LogRecord[] = [], log = testLogger({sink: {write: record => {records.push(record)}}, level: 'debug'})
  let cancelled = false
  const api = new Api({url: 'http://localhost:1', token: 'private-stream-token-123456789012345'}, async () => new Response(new ReadableStream({
    start(controller) {controller.enqueue(new TextEncoder().encode('event: resources/private-resource\ndata: private-malformed-output\n\n'))},
    cancel() {cancelled = true},
  }), {headers: {'content-type': 'text/event-stream'}}), 'stream', log)
  await assert.rejects(Array.fromAsync(api.observe('private-resource', AbortSignal.timeout(5000))))
  assert.equal(cancelled, true)
  assert.ok(records.some(record => record.name === 'stream.closed' && Number(record.attributes.bytes) > 0))
  assert.ok(records.some(record => record.name === 'observation.failed' && record.attributes.errorType === 'SyntaxError'))
  assert.equal(JSON.stringify(records).includes('private-'), false)
})

test('a saturated client output cannot block work and reports loss after the writer recovers', async () => {
  const gate = Promise.withResolvers<void>(), lines: string[] = []
  const diagnostics = new ClientLogging({runId: 'client-log-test', write: async line => {await gate.promise; lines.push(line)}})
  try {
    for (let index = 0; index < 2000; index++) diagnostics.log.emit('info', 'client.test', {count: index})
    gate.resolve()
    await new Promise(resolve => setTimeout(resolve, 5))
    diagnostics.failure(new Error('private-client-error'), 'render')
    assert.equal(await diagnostics.close(), true)
    const records = lines.map(line => JSON.parse(line) as LogRecord)
    assert.ok(records.some(record => record.name === 'logging.output' && Number(record.attributes.dropped) > 0))
    assert.ok(records.some(record => record.name === 'client.failure' && record.attributes.operation === 'render'))
    assert.equal(lines.join('').includes('private-'), false)
    assert.ok(lines.length < 2000)
  } finally {gate.resolve(); await diagnostics.close()}
})

test('model first accepted output and completion measurements preserve original port receipts and Usage', async t => {
  const records: LogRecord[] = [], log = testLogger({sink: {write: record => {records.push(record)}}, level: 'warn'})
  const descriptor = describeModels([new OpenRouterComponent()]).models.find(model => model.connection === 'openrouter-gpt-6-luna')!
  const run = async (logger: Logger) => {
    const store = new MemoryStore(), history = await History.open(store, () => 'model-log-test')
    t.after(() => history.close())
    const usage = new Usage(new State(history), 0, '10', logger)
    let emitted = 0
    const bound = usage.bind(descriptor, {definition: {name: 'observed', description: 'Logging witness'}, execute: async (_args, call) => {
      assert.equal(await call.port!.emit({id: 'first', kind: 'progress', content: 'private-progress'}), 7)
      assert.deepEqual(await call.port!.emitBatch([{id: 'second', kind: 'message', content: 'private-message'}]), [8])
      assert.deepEqual(await call.port!.receive(), {id: 'input', content: 'private-input'})
      return {isError: false, content: {usage: {prompt_tokens: 4, completion_tokens: 3}}}
    }})
    await bound.execute({}, {id: 'model-call', signal: AbortSignal.timeout(5000), port: {
      emit: async () => {emitted++; return 7}, emitBatch: async () => {emitted++; return [8]},
      receive: async () => ({id: 'input', content: 'private-input'}),
    }})
    assert.equal(emitted, 2)
    return Array.fromAsync(store.read())
  }
  assert.deepEqual(await run(log), await run(Logger.silent()))
  assert.equal(log.measurements.find(record => record.operation === 'model.first-output')?.count, 1)
  assert.equal(log.measurements.find(record => record.operation === 'model.completed')?.count, 1)
  assert.equal(JSON.stringify(records).includes('private-'), false)
})
