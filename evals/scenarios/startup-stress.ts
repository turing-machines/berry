import assert from 'node:assert/strict'
import {mkdir, stat, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {scenario} from '../scenario.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {History} from '../../machine/history/history.ts'
import {Control} from '../../machine/control/control.ts'
import {Bindings} from '../../machine/control/bindings.ts'
import {eventJson, type Event} from '../../machine/control/events.ts'
import {readOutcome} from '../../machine/control/call.ts'
import {address} from '../../machine/memory/value.ts'
import {Reset} from '../../composition/reset.ts'
import {Host} from '../../composition/host.ts'
import {Machine} from '../../machine/machine.ts'
import {Api} from '../../clients/shared/api.ts'

type Result = {records: number; executions: number; commits: number; databaseBytes: number; payloadBytes: number;
  historyMs: number; replayMs: number; resetMs: number; resetTotalMs: number; emptyOpenMs: number; correct: boolean}

export default scenario({
  id: 'startup-stress', version: '2', description: 'Restore and reset isolated SQLite histories with long and distributed execution records.',
  boundary: 'contract', modelMode: 'none', timeoutMs: 600000, evidenceBytes: 536870912,
  async run(context) {
    const records = Number(context.input.records ?? 10000), perExecution = Number(context.input.perExecution ?? 100)
    const payloadBytes = Number(context.input.payloadBytes ?? 0)
    assert.ok(Number.isSafeInteger(records) && records >= 1 && records <= 100000)
    assert.ok(Number.isSafeInteger(perExecution) && perExecution >= 1 && perExecution <= records)
    assert.ok(Number.isSafeInteger(payloadBytes) && payloadBytes >= 0 && payloadBytes <= 1024)
    const directory = join(context.directory, 'subject'), path = join(directory, 'machine.sqlite')
    await mkdir(join(directory, 'workspace'), {recursive: true})
    await writeFile(join(directory, 'workspace', 'owned.txt'), 'Reset must remove this file.')
    const memory = new MemoryStore(), seed = await History.open(memory, () => 'startup-stress', {log: context.log})
    const content = (index: number) => payloadBytes ? `${index}:` + 'x'.repeat(payloadBytes) : 'Exact retained output for startup stress.'
    const ref = address(content(0))
    const outcome = {status: 'completed' as const, content: 'Finished without dispatching a Tool.'}
    const target = {id: 'fixture', version: '1', kind: 'step' as const,
      definition: {name: 'fixture', description: 'Retained output fixture'},
      port: {input: true, output: true, limits: {messages: records + 1, bytes: 1000000000, pending: 1}}}
    let executions = 0
    try {
      for (let offset = 0; offset < records; offset += perExecution) {
        context.signal.throwIfAborted()
        const id = `execution-${executions++}`, count = Math.min(perExecution, records - offset)
        const start: Event = {type: 'execution.started', executionId: id, rootId: id, parentCallId: null,
          target, input: null, permissions: [], limits: {calls: 1, steps: 1, concurrency: 1, deadline: 2000000000000}, at: 1}
        await seed.commit(seed.revision, [eventJson(start)])
        for (let index = 0; index < count; index++) await seed.commit(seed.revision, [eventJson({type: 'port.message',
          executionId: id, portId: id, at: index + 2, message: {sequence: index + 1, id: `message-${index}`,
            direction: 'output', kind: 'message', content: address(content(offset + index))}})], [content(offset + index)])
        await seed.commit(seed.revision, [eventJson({type: 'execution.completed', executionId: id, at: count + 2, outcome})], [outcome])
      }
      const store = new FileStore(path)
      try { await store.initialize((await Array.fromAsync(memory.read())).map((record, sequence) => ({sequence, record}))) }
      finally { await store.close() }
    } finally { await seed.close() }
    const begin = performance.now(), history = await History.open(new FileStore(path), () => {throw Error('Lost machine identity')}, {log: context.log})
    const historyMs = performance.now() - begin, commits = history.revision
    context.defer('close history', () => history.close())
    await context.evidence.json('opened', {records, executions, historyMs, commits})
    await context.evidence.save('history', history.exportStream(undefined, {bytes: 500000000, values: 500000}), 'application/vnd.berry.bundle')
    const replayStart = performance.now(), control = await Control.open(history, new Bindings([]), new SystemClock(), 1, context.log)
    const replayMs = performance.now() - replayStart
    context.defer('close control', () => control.close())
    assert.equal(control.executions.length, executions)
    let observed = 0
    for (const view of control.executions) {
      assert.deepEqual(await readOutcome(view.outcome!, ref => control.value(ref)), outcome)
      const messages = view.ports[view.id]!.records
      for (const [index, message] of messages.entries()) {
        assert.equal(message.id, `message-${index}`)
        assert.equal(message.sequence, index + 1)
        assert.equal(await control.value(message.content), content(observed + index))
      }
      assert.ok(Object.isFrozen(view) && Object.isFrozen(messages) && Object.isFrozen(messages[0]))
      observed += messages.length
    }
    assert.equal(observed, records)
    await control.pump()
    assert.equal(control.revision, commits, 'Restoration must not dispatch work or append events')
    const databaseBytes = (await stat(path)).size, reset = new Reset(directory)
    const clock = new SystemClock(), configuration = {token: 'startup-stress-isolated-owner-token',
      limits: {calls: 1, steps: 1, concurrency: 1, timeout: 60000}}
    const host = new Host(new Machine(control), configuration, clock, [], () => reset.request(control.machineId, control.generation), undefined, context.log)
    context.defer('close host', () => host.close())
    const connection = {url: await host.listen(), token: configuration.token}, api = new Api(connection, fetch, undefined, context.log)
    assert.equal((await api.info(context.signal)).generation, 0)
    const resetTotalStart = performance.now()
    await api.reset(0, context.signal)
    await host.closed
    const resetStart = performance.now()
    await reset.complete()
    const resetMs = performance.now() - resetStart, emptyStart = performance.now()
    const empty = await History.open(new FileStore(path), () => {throw Error('Reset lost identity')}, {log: context.log})
    const emptyOpenMs = performance.now() - emptyStart
    try {
      assert.equal(empty.machineId, 'startup-stress')
      assert.equal(empty.generation, commits)
      assert.equal(empty.commits.length, 1)
      assert.equal(empty.has(ref), false)
      assert.equal(reset.pending, false)
      await assert.rejects(stat(join(directory, 'workspace', 'owned.txt')), {code: 'ENOENT'})
    } finally { await empty.close() }
    const reopened = await History.open(new FileStore(path), () => {throw Error('Missing reset history')}, {log: context.log})
    const ready = new Host(new Machine(await Control.open(reopened, new Bindings([]), clock, 1, context.log)), configuration, clock, undefined, undefined, undefined, context.log)
    try {
      await ready.listen(Number(new URL(connection.url).port))
      assert.equal((await api.info(context.signal)).generation, commits)
    } finally { await ready.close() }
    const resetTotalMs = performance.now() - resetTotalStart
    const result: Result = {records, executions, commits, databaseBytes, payloadBytes, historyMs, replayMs, resetMs, resetTotalMs, emptyOpenMs, correct: true}
    await context.evidence.json('result', result)
    console.log(JSON.stringify(result))
  },
  graders: [{id: 'restoration', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Result>('result')
    return {status: result.correct && result.historyMs + result.replayMs < 30000 && result.resetTotalMs < 30000 ? 'pass' : 'fail',
      explanation: 'Exact records and completed outcomes survive reopening without new work; reset preserves identity and advances generation. Opening and reset each have a 30 second local regression ceiling.',
      evidence: ['history', 'opened', 'result'], metrics: {...result, correct: Number(result.correct)}}
  }}],
})
