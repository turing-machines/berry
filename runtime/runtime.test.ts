import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {assembleControl, Runtime} from './runtime.ts'
import {HistorySnapshot} from './control/history-snapshot.ts'
import {captureSuspension} from './control/call/suspension.ts'
import type {Executor, CallHandle, InvocationContext} from './control/executor.ts'
import type {Value} from './memory/value.ts'
import {isReference} from './memory/reference.ts'
import type {Outcome} from './control/outcome.ts'
import {generation, type GenerationInput} from './models/generation.ts'
import {Logger, parseLog, type LogRecord} from '../utils/log.ts'
import {LogQueue} from '../adapters/log/queue.ts'

function manualClock() {
  let time = 1000
  const pending = new Set<{deadline: number; finish(error?: unknown): void}>()
  return {
    now: () => time,
    pending,
    wait: (milliseconds: number, signal: AbortSignal): Promise<void> => {
      signal.throwIfAborted()
      if (milliseconds === 0) return nextTurn(undefined, {signal})
      return new Promise((resolve, reject) => {
        const abort = () => entry.finish(signal.reason)
        const entry = {deadline: time + milliseconds, finish: (error?: unknown) => {
          pending.delete(entry)
          signal.removeEventListener('abort', abort)
          if (error === undefined) resolve()
          else reject(error)
        }}
        pending.add(entry)
        signal.addEventListener('abort', abort, {once: true})
      })
    },
    advance: (milliseconds: number) => {
      time += milliseconds
      for (const entry of [...pending]) if (entry.deadline <= time) entry.finish()
    },
  }
}

async function invoke(ctx: InvocationContext, name: string, input: Value, access?: Parameters<InvocationContext['call']>[2]) {
  const outcome = await (await ctx.call(name, input, access)).wait()
  if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome.value))
  return outcome.value
}

function setup(executor: Executor, sessions = 2, calls = 32, dispatches = 4, log?: Logger, operations: readonly string[] = []) {
  const clock = manualClock()
  const runtime = assembleControl({id: 'test', identify: randomUUID, clock, ...(log ? {log} : {}), bindings: [{id: 'entry', body: null, imports: Object.fromEntries(['entry', ...operations].map(id => [id, id])), executor}],
    limits: {receipts: 64, sessions, calls, dispatches, cleanupMs: 20, valueBytes: operations.length ? 8192 : 1024, io: {messages: 2, bytes: 1024}}})
  return {runtime, clock, access: {permissions: ['entry', ...operations], deadline: 1100}}
}

test('invalid runtime custody is rejected before invoking the host binding supplier', () => {
  assert.throws(() => assembleControl({id: 'test', identify: randomUUID, clock: manualClock(), custody: '',
    limits: {receipts: 8, sessions: 1, calls: 4, dispatches: 1, cleanupMs: 20, valueBytes: 1024, io: {messages: 2, bytes: 1024}},
    bindings: () => assert.fail('Bindings were requested for an invalid runtime')}), /Invalid storage name/)
})

test('a saved position and the operation carrying its page each respect the value limit', () => {
  const page = '\x01'.repeat(12) + '🌍'
  const continuation = {position: 'forwarded', state: page}
  const wait = {operation: 'io.write', value: page}
  const limit = Math.max(...[continuation, wait].map(item => Buffer.byteLength(JSON.stringify(item))))
  assert.deepEqual(captureSuspension({continuation, wait}, limit), {continuation, wait})
  assert.throws(() => captureSuspension({continuation: {...continuation, state: page + '!'}, wait: {...wait, value: null}}, limit), /exceeds byte limit/)
  assert.throws(() => captureSuspension({continuation: {...continuation, state: null}, wait: {...wait, value: page + '!'}}, limit), /exceeds byte limit/)
})

test('a binding supplier cannot enlarge the engine value limit during assembly', () => {
  const limits = {receipts: 8, sessions: 1, calls: 4, dispatches: 1, cleanupMs: 20, valueBytes: 1024, io: {messages: 2, bytes: 1024}}
  assert.throws(() => new Runtime({id: 'test', identify: randomUUID, clock: manualClock(), limits, bindings: () => {
    limits.valueBytes = 8192
    return [{id: 'large', body: 'x'.repeat(2048), executor: {
      execute: async () => ({status: 'completed', value: null}), release: async () => {},
    }}]
  }}), /exceeds byte limit/)
})

test('embedding captures its binding and input, returns a result, then releases the finite session', {timeout: 5000}, async () => {
  const clock = manualClock()
  const body = {increment: 2}, input = {number: 40}, output = {number: 0}
  const schema = {type: 'object', properties: {number: {type: 'integer', minimum: 0}}, required: ['number'], additionalProperties: false}
  const releasing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let executions = 0, releases = 0
  const executor: Executor = {
    execute: async ctx => {
      executions++
      output.number = (ctx.body.value as {increment: number}).increment + (ctx.input as {number: number}).number
      return {status: 'completed', value: output}
    },
    release: async () => {releases++; releasing.resolve(); await release.promise},
  }
  const issued = new Set<string>()
  const identify = () => {
    const id = 'finite-' + issued.size
    issued.add(id)
    return id
  }
  const runtime = assembleControl({id: 'finite', identify, clock, bindings: [{id: 'entry', body, executor, input: schema, output: schema}],
    limits: {receipts: 64, sessions: 1, calls: 32, dispatches: 4, cleanupMs: 20, valueBytes: 1024, io: {messages: 2, bytes: 1024}}})
  body.increment = 99
  schema.properties.number.minimum = 100
  executor.execute = async () => {throw new Error('Replacement must not execute')}
  const session = (await runtime.start('entry', input, {permissions: ['entry'], deadline: 1100})).attachment!
  const admitted = session.view
  assert.ok(issued.has(admitted.id), 'The embedding supplies the anonymous session identity')
  input.number = 0
  assert.equal(executions, 0, 'Acceptance precedes dispatch')
  await releasing.promise
  assert.equal(runtime.active, 1, 'A result cannot release occupied capacity')
  assert.deepEqual(session.view.thread.call.outcome, {status: 'completed', value: {number: 42}})
  assert.equal(admitted.thread.call.outcome, null, 'Earlier observations remain immutable')
  output.number = 0
  await session.stop()
  release.resolve()
  const done = await session.done
  assert.deepEqual(done.thread.call.outcome?.value, {number: 42})
  assert.equal(done.thread.call.release, 'released')
  assert.equal(executions, 1)
  assert.equal(releases, 1)
  assert.equal(runtime.active, 0)
  assert.equal(clock.pending.size, 0)
  assert.deepEqual(await session.read(new AbortController().signal), {done: true},
    'Returning a result does not publish output')
  await assert.rejects(async () => await session.send('late', 'input-1'), /closed/)
  await runtime.close()
})

test('call contracts refuse invalid arguments before admission and invalid success after effects', {timeout: 5000}, async () => {
  const clock = manualClock(), effects: unknown[] = []
  const definition = {id: 'entry', body: null, imports: {entry: 'entry'}, input: {type: 'integer', minimum: 0}, output: {type: 'integer'}}
  const executor: Executor = {release: async () => {}, execute: async ctx => {
    effects.push(ctx.input)
    if (ctx.input === 0) {
      await assert.rejects(ctx.call('entry', 'one'), /Invalid call input/)
      return await (await ctx.call('entry', '1')).wait()
    }
    if (ctx.input === 1) return {status: 'completed', value: 42}
    if (ctx.input === 2) return {status: 'completed', value: '42'}
    return {status: 'failed', value: 'Operation refused'}
  }}
  const configuration = {id: 'contracts', identify: randomUUID, clock, bindings: [{...definition, executor}],
    limits: {receipts: 64, sessions: 1, calls: 2, dispatches: 1, cleanupMs: 20, valueBytes: 1024, io: {messages: 1, bytes: 1024}}}
  const access = {permissions: ['entry'], deadline: 1100}
  const runtime = assembleControl(configuration)
  try {
    await assert.rejects(runtime.start('entry', 'zero', access), /Invalid call input/)
    assert.deepEqual(effects, [])
    assert.equal(runtime.active, 0)
    const nested = (await runtime.start('entry', '0', access)).attachment!
    const done = await nested.done
    assert.deepEqual(done.thread.call.outcome, {status: 'completed', value: 42})
    assert.equal(done.callBudget.used, 2, 'Refused child calls do not consume admission budget')
    const malformed = (await runtime.start('entry', 2, access)).attachment!
    const invalid = await malformed.done
    assert.equal(invalid.thread.call.outcome?.status, 'unknown')
    assert.match(invalid.thread.call.error!, /Invalid call result/)
    const failed = (await runtime.start('entry', 3, access)).attachment!
    assert.deepEqual((await failed.done).thread.call.outcome, {status: 'failed', value: 'Operation refused'})
    assert.deepEqual(effects, [0, 1, 2, 3], 'Malformed output cannot retry its original effect')
    for (const [input, error] of [
      [{type: 'integer', minumum: 1}, /unknown keyword/],
      [{$ref: 'https://unavailable.invalid/schema'}, /resolve reference/],
      [{$schema: 'https://unsupported.invalid/schema'}, /Supported schema documents/],
      [{type: 'string', format: 'unsupported-format'}, /unknown format/],
    ] as const) {
      assert.throws(() => assembleControl({...configuration, bindings: [{...definition, executor, input}]}), error)
    }
  } finally {await runtime.close()}
})

test('a competing input call explains its refusal and preserves the pending read', {timeout: 5000}, async t => {
  const refused = Promise.withResolvers<Outcome>()
  const {runtime, access} = setup({async release() {}, async execute(ctx) {
    const pending = ctx.io.read()
    refused.resolve(await (await ctx.call('io_read', {})).wait())
    const message = await pending
    return {status: 'completed', value: message.done ? null : message.value}
  }}, 1, 2, 2, undefined, ['io_read'])
  t.after(() => runtime.close())
  const {attachment} = await runtime.start('entry', null, access)
  assert.deepEqual(await refused.promise, {status: 'failed', value: {error: 'Port already has a waiting receiver'}})
  await attachment!.send('April only', 'clarification')
  const done = await attachment!.done
  assert.deepEqual(done.thread.call.outcome, {status: 'completed', value: 'April only'})
  assert.equal(done.thread.call.inputQueue.messages, 0)
})

test('a direct send requires the addressed call to own its input', {timeout: 5000}, async t => {
  const delivery = Promise.withResolvers<{reader: string; outcome: Outcome}>()
  const {runtime, access} = setup({async release() {}, async execute(ctx) {
    if (ctx.input === 'child') {
      const first = await ctx.io.read()
      const second = await ctx.io.read()
      return {status: 'completed', value: [first.done ? null : first.value, second.done ? null : second.value]}
    }
    const child = await ctx.call('entry', 'child')
    const reader = await ctx.call('io_read', {})
    const input = {value: 'for the child'}
    const refused = await ctx.call('call_send', {call: reader.id, ...input})
    delivery.resolve({reader: reader.id, outcome: await refused.wait()})
    await invoke(ctx, 'call_send', {call: child.id, ...input})
    await invoke(ctx, 'call_send', {call: child.id, ...input})
    return {status: 'completed', value: [(await child.wait()).value, (await reader.wait()).value]}
  }}, 1, 6, 4, undefined, ['io_read', 'call_send'])
  t.after(() => runtime.close())
  const session = (await runtime.start('entry', null, access)).attachment!
  const {reader, outcome} = await delivery.promise
  assert.deepEqual(outcome, {status: 'failed', value: 'Call reads from its parent. Send input to the port owner.'})
  assert.equal(session.readCall(reader).inputQueue.messages, 0)
  await session.send('for the parent', 'input-1')
  assert.deepEqual((await session.done).thread.call.outcome, {
    status: 'completed', value: [['for the child', 'for the child'], {done: false, value: 'for the parent'}],
  })
})

test('a resident call drains bounded input through one session, with explicit streaming output and EOF', {timeout: 5000}, async () => {
  const handling = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  const children: string[] = []
  let calls = 0, releases = 0
  const {runtime, access, clock} = setup({execute: async ctx => {
    calls++
    if (ctx.input === 'finite') return {status: 'completed', value: 42}
    if (typeof ctx.input === 'string') {
      children.push(ctx.id)
      return {status: 'completed', value: ctx.input.toUpperCase()}
    }
    let count = 0
    for (;;) {
      const reading = ctx.io.read()
      // Both subsequent messages are queued. A competing read must leave the
      // second one in the FIFO even when neither reader needs to wait for data.
      if (count === 1) await assert.rejects(ctx.io.read(), /waiting receiver/)
      const message = await reading
      if (message.done) return {status: 'completed', value: count}
      const answer = await (await ctx.call('entry', message.value)).wait()
      assert.equal(answer.status, 'completed')
      await ctx.io.write(answer.value)
      if (count === 0) {handling.resolve(); await resume.promise}
      count++
    }
  }, release: async () => {releases++}})
  const resident = (await runtime.start('entry', null, access)).attachment!
  const identity = resident.view.thread.call.id
  const signal = new AbortController().signal
  const detached = new AbortController()
  const lostRead = assert.rejects(resident.read(detached.signal), /Detached/)
  detached.abort(new Error('Detached'))
  await lostRead
  const first = resident.read(signal)
  await resident.send('one', 'input-2')
  await handling.promise
  assert.deepEqual(await first, {done: false, value: 'ONE'})
  assert.equal(resident.view.thread.call.outcome, null, 'Published data precedes the final result')
  assert.equal((await ((await runtime.start('entry', 'finite', access)).attachment!).done).thread.call.outcome?.value, 42)
  assert.equal(runtime.active, 1)
  await resident.send('two', 'input-3')
  await resident.send('three', 'input-4')
  await assert.rejects(async () => await resident.send('refused', 'input-5'), /capacity/)
  await resident.endInput()
  await assert.rejects(async () => await resident.send('after EOF', 'input-6'), /closed/)
  resume.resolve()
  const output: unknown[] = []
  for (;;) {
    const message = await resident.read(signal)
    if (message.done) break
    output.push(message.value)
  }
  const report = await resident.done
  assert.deepEqual(output, ['TWO', 'THREE'])
  assert.equal(report.thread.call.id, identity)
  assert.equal(report.thread.call.outcome?.value, 3)
  assert.equal(report.thread.call.inputQueue.messages, 0)
  assert.equal(report.thread.call.outputQueue.messages, 0)
  assert.equal(calls, 5, 'Three messages invoke three finite children; the coordinator starts once')
  assert.equal(report.callBudget.used, 1, 'Only the last input’s child spends its allowance')
  for (const id of children) {
    const call = resident.readCall(id)
    assert.equal(call.parent, identity)
    assert.equal(call.release, 'released')
  }
  assert.equal(releases, 5)
  assert.equal(clock.pending.size, 0)
  assert.equal(runtime.active, 0)
})

test('call cancellation ends I/O, wakes input waits and preserves already published fragments', {timeout: 5000}, async t => {
  for (const reason of ['cancel', 'deadline'] as const) await t.test(reason, async () => {
    const waiting = Promise.withResolvers<void>()
    let emit: ((value: string) => void) | undefined
    const {runtime, access, clock} = setup({execute: async ctx => {
      emit = ctx.io.write
      await ctx.io.write('accepted fragment')
      const receiving = ctx.io.read()
      waiting.resolve()
      await assert.rejects(receiving, error => error === ctx.signal.reason,
        'Cancellation must not look like ordinary EOF or deliver input to the body')
      return {status: reason === 'cancel' ? 'cancelled' : 'deadline', value: null}
    }, release: async () => {}}, 2, 32, 1)
    const session = (await runtime.start('entry', null, access)).attachment!
    await waiting.promise
    await nextTurn()
    assert.equal(session.view.thread.call.inputQueue.waiting, true)
    if (reason === 'cancel') {
      // Delivery wins queue consumption, but cancellation wins before the body
      // resumes. It must not compute from the already delivered message.
      await session.send('racing cancellation', 'input-7')
      await session.stop()
    } else clock.advance(100)
    const report = await session.done
    assert.equal(report.thread.call.outcome?.status, reason === 'cancel' ? 'cancelled' : 'deadline')
    assert.throws(() => emit!('late'), /cancelled|deadline/)
    await assert.rejects(async () => await session.send('late', 'input-8'), /closed/)
    const signal = new AbortController().signal
    assert.deepEqual(await session.read(signal), {done: false, value: 'accepted fragment'})
    assert.deepEqual(await session.read(signal), {done: true})
    assert.equal(report.thread.call.inputQueue.waiting, false)
    assert.equal(runtime.active, 0)
    assert.equal(clock.pending.size, 0)
  })
})

test('streaming output waits for capacity while another session progresses, without publishing the final result', {timeout: 5000}, async () => {
  const waiting = Promise.withResolvers<void>(), records: LogRecord[] = []
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: performance.now.bind(performance),
    sink: {write: record => {
      records.push(record)
      if (record.name === 'operation.started' && record.attributes.operation === 'output.wait') waiting.resolve()
    }}})
  const clock = manualClock(), access = {permissions: ['entry'], deadline: 1100}
  const runtime = assembleControl({id: 'stream', identify: randomUUID, clock, log,
    limits: {receipts: 4, sessions: 2, calls: 4, dispatches: 1, cleanupMs: 20, valueBytes: 1024, io: {messages: 2, bytes: 1024}},
    bindings: [{id: 'entry', body: null, executor: {execute: async ctx => {
      if (ctx.input === 'finite') return {status: 'completed', value: 42}
      await ctx.io.write('first')
      await ctx.io.write('second')
      const value = {text: 'third'}, publishing = ctx.io.write(value)
      value.text = 'changed after publication request'
      await assert.rejects(ctx.io.write('unbounded extra writer'), /pending output/)
      await publishing
      return {status: 'completed', value: 'result is separate'}
    }, release: async () => {}}}]})
  try {
    const session = (await runtime.start('entry', null, access)).attachment!
    await waiting.promise
    assert.equal(session.view.thread.call.outcome, null)
    assert.equal(session.view.thread.call.outputQueue.messages, 2)
    assert.equal(session.view.thread.call.outputQueue.bytes, 15)
    const peer = (await runtime.start('entry', 'finite', access)).attachment!
    assert.equal((await peer.done).thread.call.outcome?.value, 42)
    const signal = new AbortController().signal
    assert.deepEqual(await session.read(signal), {done: false, value: 'first'})
    assert.deepEqual(await session.read(signal), {done: false, value: 'second'})
    assert.deepEqual(await session.read(signal), {done: false, value: {text: 'third'}})
    assert.equal((await session.read(signal)).done, true)
    const done = await session.done
    assert.equal(done.thread.call.outcome?.value, 'result is separate')
    assert.equal(done.callBudget.used, 1, 'Fragments do not create more Calls')
    assert.equal(done.thread.call.release, 'released')
    assert.equal(runtime.active, 0)
    const completed = records.find(record => record.name === 'output.wait' && record.attributes.outcome === 'completed')
    assert.equal(completed?.attributes.callId, done.thread.call.id)
  } finally {await runtime.close()}
})

test('cancellation or deadline interrupts a blocked writer without accepting its pending fragment', {timeout: 5000}, async t => {
  for (const reason of ['cancel', 'deadline'] as const) await t.test(reason, async () => {
    const waiting = Promise.withResolvers<void>()
    const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: performance.now.bind(performance),
      sink: {write: record => {
        if (record.name === 'operation.started' && record.attributes.operation === 'output.wait') waiting.resolve()
      }}})
    const {runtime, access, clock} = setup({execute: async ctx => {
      await ctx.io.write('first')
      await ctx.io.write('second')
      const pending = ctx.io.write('must remain unaccepted')
      await assert.rejects(pending, error => error === ctx.signal.reason)
      return {status: reason === 'cancel' ? 'cancelled' : 'deadline', value: null}
    }, release: async () => {}}, 2, 32, 1, log)
    try {
      const session = (await runtime.start('entry', null, access)).attachment!
      await waiting.promise
      if (reason === 'cancel') await session.stop()
      else clock.advance(100)
      const result = await session.done
      assert.equal(result.thread.call.outcome?.status, reason === 'cancel' ? 'cancelled' : 'deadline')
      const signal = new AbortController().signal
      assert.deepEqual(await session.read(signal), {done: false, value: 'first'})
      assert.deepEqual(await session.read(signal), {done: false, value: 'second'})
      assert.equal((await session.read(signal)).done, true)
      assert.equal(result.thread.call.release, 'released')
      assert.equal(runtime.active, 0)
      assert.equal(clock.pending.size, 0)
    } finally {await runtime.close()}
  })
})

test('parallel threads and nested calls share the root allowance and cannot widen delegated authority or deadlines', {timeout: 5000}, async () => {
  const identities = new Set<string>()
  const flows = new Map<string, string>()
  const clock = manualClock(), access = {permissions: ['entry', 'thread_spawn', 'thread_read'], deadline: 1100}
  const executor: Executor = {execute: async ctx => {
    assert.equal(identities.has(ctx.id), false)
    identities.add(ctx.id)
    flows.set(ctx.id, ctx.threadId)
    if (ctx.input === 'leaf') return {status: 'completed', value: 1}
    if (ctx.input && typeof ctx.input === 'object' && 'branch' in ctx.input) {
      const leaf = ctx.call('entry', 'leaf')
      await assert.rejects(ctx.call('entry', 'leaf'), /budget/)
      return await (await leaf).wait()
    }
    const spawn = (input: Value, access: Value) => invoke(ctx, 'thread_spawn', {routine: 'entry', input, access})
    await assert.rejects(spawn('leaf', {permissions: ['entry', 'ungranted']}), /not permitted/)
    await assert.rejects(spawn('leaf', {permissions: []}), /not permitted/)
    await assert.rejects(spawn('leaf', {deadline: access.deadline + 1}), /parent deadline/)
    await assert.rejects(ctx.call('entry', 'leaf', {deadline: access.deadline + 1, timeout: 1}), /parent deadline/)
    for (const timeout of [0, -1, 0.5]) await assert.rejects(async () => await ctx.call('entry', 'leaf', {timeout}), /Invalid call input/)
    const results = await Promise.all([{branch: true}, '{"branch":true}'].map(async input => {
      const {thread} = await spawn(input, {calls: 2, permissions: ['entry']}) as {thread: string}
      const result = await invoke(ctx, 'thread_read', {thread, mode: 'wait'}) as {outcome: Outcome}
      return result.outcome
    }))
    await assert.rejects(ctx.call('entry', 'leaf'), /budget/)
    return {status: 'completed', value: results.map(result => result.value)}
  }, release: async () => {}}
  const runtime = assembleControl({id: 'budgets', identify: randomUUID, clock, bindings: [
    {id: 'entry', body: null, input: {enum: [null, 'leaf', {branch: true}]}, imports: {entry: 'entry', ungranted: 'ungranted', thread_spawn: 'thread_spawn', thread_read: 'thread_read'}, executor},
    {id: 'ungranted', body: null, executor},
  ], limits: {receipts: 64, sessions: 1, calls: 12, dispatches: 1, cleanupMs: 20, valueBytes: 8192, io: {messages: 2, bytes: 1024}}})
  const session = (await runtime.start('entry', null, access)).attachment!
  const done = await session.done
  assert.deepEqual(done.thread.call.outcome, {status: 'completed', value: [1, 1]})
  assert.deepEqual(done.callBudget, {limit: 12, used: 12})
  assert.equal(identities.size, 5)
  assert.equal(new Set(flows.values()).size, 3, 'Nested calls stay in their owning flow')
  for (const threadId of new Set(flows.values())) {
    const thread = session.readThread(threadId)
    assert.equal(thread.parent, threadId === done.thread.id ? null : done.thread.id)
    assert.equal(thread.call.release, 'released')
  }
  for (const id of identities) assert.equal(session.readCall(id).release, 'released')
  assert.equal(runtime.active, 0, 'A single dispatch slot permits a waiting parent and its children to progress')
})

test('child timeouts expire from admission and remain capped by explicit and inherited deadlines', {timeout: 5000}, async t => {
  for (const [access, duration] of [[{timeout: 10}, 10], [{timeout: 200}, 100],
    [{timeout: Number.MAX_SAFE_INTEGER}, 100], [{timeout: 20, deadline: 1010}, 10]] as const) await t.test(JSON.stringify(access), async () => {
    const entered = Promise.withResolvers<void>()
    const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: performance.now.bind(performance),
      sink: {write: record => {
        if (record.name === 'call.suspended' && record.attributes.operation === 'io.read') entered.resolve()
      }}})
    let effects = 0
    const {runtime, clock, access: rootAccess} = setup({release: async () => {}, execute: async ctx => {
      if (ctx.input === 'child') {
        if (!ctx.continuation) return {continuation: {position: 'input', state: null}, wait: {operation: 'io.read'}}
        effects++
        return {status: 'completed', value: null}
      }
      if (ctx.resumption?.operation === 'call') return ctx.resumption.outcome
      return {continuation: {position: 'child', state: null}, wait: {operation: 'call', binding: 'entry', input: 'child', access}}
    }}, 2, 32, 4, log)
    try {
      const session = (await runtime.start('entry', null, rootAccess)).attachment!
      await entered.promise
      clock.advance(duration - 1)
      await nextTurn()
      assert.equal(session.view.thread.call.outcome, null)
      clock.advance(1)
      const result = await session.done
      assert.equal(result.thread.call.outcome?.status, 'deadline')
      assert.equal(result.thread.call.release, 'released')
      assert.equal(result.callBudget.used, 2)
      assert.equal(effects, 0)
      assert.equal(runtime.active, 0)
      assert.equal(clock.pending.size, 0)
    } finally {await runtime.close()}
  })
})

test('a nested call streams through its caller with bounded output and a separate final outcome', {timeout: 5000}, async t => {
  for (const status of ['completed', 'failed'] as const) await t.test(status, async () => {
    const blocked = Promise.withResolvers<void>(), drain = Promise.withResolvers<void>()
    const identities: {id: string; thread: string}[] = []
    const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: performance.now.bind(performance),
      sink: {write: record => {
        if (record.name === 'operation.started' && record.attributes.operation === 'output.wait') blocked.resolve()
      }}})
    let handle: CallHandle | undefined
    const {runtime, access, clock} = setup({release: async () => {}, execute: async ctx => {
      identities.push({id: ctx.id, thread: ctx.threadId})
      if (ctx.input === 'producer') {
        for (const fragment of ['one', 'two', 'three']) await ctx.io.write(fragment)
        return {status, value: 'separate result'}
      }
      const child = handle = await ctx.call('entry', 'producer')
      const outcome = child.wait()
      assert.equal(child.wait(), outcome, 'Repeated observation joins the same owned wait')
      await drain.promise
      for (;;) {
        const fragment = await child.read(ctx.signal)
        if (fragment.done) break
        await ctx.io.write(fragment.value)
      }
      // EOF is not success. Publish only selected fragments, then observe the
      // original outcome; a failure after partial output remains a failure.
      return await outcome
    }}, 1, 2, 1, log)
    try {
      const session = (await runtime.start('entry', null, access)).attachment!
      await blocked.promise
      assert.ok(handle)
      assert.equal(session.readCall(handle.id).outputQueue.messages, 2)
      assert.equal(session.readCall(handle.id).outcome, null)
      assert.equal(session.view.thread.call.outputQueue.messages, 0, 'Child output is not implicitly published by its caller')
      drain.resolve()
      const fragments = []
      const signal = new AbortController().signal
      for (;;) {
        const message = await session.read(signal)
        if (message.done) break
        fragments.push(message.value)
      }
      const result = await session.done
      assert.deepEqual(fragments, ['one', 'two', 'three'])
      assert.deepEqual(result.thread.call.outcome, {status, value: 'separate result'})
      assert.equal(result.callBudget.used, 2)
      assert.equal(new Set(identities.map(value => value.id)).size, 2)
      assert.equal(new Set(identities.map(value => value.thread)).size, 1, 'Reading fragments needs no extra Thread')
      assert.equal(session.readCall(handle.id).outputQueue.messages, 0)
      assert.equal(session.readCall(handle.id).release, 'released')
      assert.throws(() => handle!.wait(), /complete/)
      assert.throws(() => handle!.read(signal), /complete/)
      assert.equal(runtime.active, 0)
      assert.equal(clock.pending.size, 0)
    } finally {drain.resolve(); await runtime.close()}
  })
})

test('forwarded output delegates its retained content through both calls', {timeout: 5000}, async t => {
  const {runtime, access} = setup({async execute(ctx) {
    if (ctx.input === 'source') {
      await ctx.io.write(await ctx.content.retain('forwarded value'))
      return {status: 'completed', value: null}
    }
    if (ctx.input === 'relay') {
      if (ctx.resumption) return {status: 'completed', value: null}
      return {continuation: {position: 'done', state: null},
        wait: {operation: 'call', binding: 'entry', input: 'source', io: {output: 'parent'}}}
    }
    const relay = await ctx.call('entry', 'relay')
    const message = await relay.read(ctx.signal)
    assert.ok(!message.done && isReference(message.value))
    const value = await ctx.content.resolve(message.value.$ref)
    await relay.wait()
    return {status: 'completed', value}
  }}, 1, 3, 1, undefined, ['content_retain'])
  t.after(() => runtime.close())
  const {attachment} = await runtime.start('entry', null, access)
  assert.deepEqual((await attachment!.done).thread.call.outcome, {status: 'completed', value: 'forwarded value'})
})

test('cancelling a child output read leaves the original invocation available to its caller', {timeout: 5000}, async () => {
  const ready = Promise.withResolvers<void>(), produce = Promise.withResolvers<void>()
  let effects = 0
  const {runtime, access, clock} = setup({release: async () => {}, execute: async ctx => {
    if (ctx.input === 'producer') {
      effects++
      await produce.promise
      await ctx.io.write('fragment')
      return {status: 'completed', value: 42}
    }
    const child = await ctx.call('entry', 'producer')
    const observer = new AbortController()
    const interrupted = child.read(observer.signal)
    observer.abort(new Error('Observer detached'))
    await assert.rejects(interrupted, error => error === observer.signal.reason)
    const receiving = child.read(ctx.signal)
    ready.resolve()
    assert.deepEqual(await receiving, {done: false, value: 'fragment'})
    assert.equal((await child.read(ctx.signal)).done, true)
    return await child.wait()
  }}, 1, 2, 1)
  try {
    const session = (await runtime.start('entry', null, access)).attachment!
    await ready.promise
    produce.resolve()
    assert.deepEqual((await session.done).thread.call.outcome, {status: 'completed', value: 42})
    assert.equal(effects, 1, 'Reattaching a consumer never invokes the producer again')
    assert.equal((await session.read(new AbortController().signal)).done, true, 'Reading does not forward output')
    assert.equal(clock.pending.size, 0)
  } finally {produce.resolve(); await runtime.close()}
})

test('pending child reads and completion waits cannot outlive their invoking body', {timeout: 5000}, async t => {
  for (const action of ['return', 'cancel', 'deadline'] as const) await t.test(action, async () => {
    const ready = Promise.withResolvers<void>()
    let handle: CallHandle | undefined, reading: Promise<unknown> | undefined, waiting: Promise<unknown> | undefined
    const {runtime, access, clock} = setup({release: async () => {}, execute: async ctx => {
      if (ctx.input === 'child') {
        await ctx.io.read()
        return {status: 'completed', value: 'unreachable'}
      }
      handle = await ctx.call('entry', 'child')
      // A caller-supplied signal is not the lifetime owner. Even an observer
      // that never cancels must be fenced when this body returns or stops.
      reading = assert.rejects(handle.read(new AbortController().signal), /complete|cancelled|deadline/)
      waiting = assert.rejects(handle.wait(), /complete|cancelled|deadline/)
      ready.resolve()
      if (action === 'return') return {status: 'completed', value: 'finite'}
      await reading
      return {status: action === 'deadline' ? 'deadline' : 'cancelled', value: null}
    }}, 1, 2, 1)
    try {
      const session = (await runtime.start('entry', null, access)).attachment!
      await ready.promise
      if (action === 'cancel') await session.stop()
      if (action === 'deadline') clock.advance(100)
      const result = await session.done
      await Promise.all([reading, waiting])
      assert.equal(result.thread.call.outcome?.status, action === 'return' ? 'completed' : action === 'cancel' ? 'cancelled' : 'deadline')
      assert.equal(result.thread.call.release, 'released')
      const child = session.readCall(handle!.id)
      assert.equal(child.release, 'released')
      assert.equal(child.outputQueue.waiting, false)
      assert.equal(child.inputQueue.waiting, false)
      assert.equal(runtime.active, 0)
      assert.equal(clock.pending.size, 0)
    } finally {await runtime.close()}
  })
})

test('returning from a parent cancels and joins unawaited work before releasing the session', {timeout: 5000}, async t => {
  for (const kind of ['call', 'thread'] as const) await t.test(kind, async () => {
    const executing = Promise.withResolvers<void>(), releasing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    let childId = ''
    let childLifetime: AbortSignal
    let lateCall: (() => Promise<CallHandle>) | undefined
    const {runtime, access} = setup({execute: async ctx => {
      if (ctx.input === 'child') {
        childId = ctx.id
        childLifetime = ctx.signal
        lateCall = () => ctx.call('entry', 'forbidden late work')
        const cancelled = new Promise<Outcome>(resolve => ctx.signal.addEventListener('abort', () => {
          resolve({status: 'cancelled', value: null})
        }, {once: true}))
        executing.resolve()
        return cancelled
      }
      if (kind === 'call') void ctx.call('entry', 'child')
      else await invoke(ctx, 'thread_spawn', {input: 'child'})
      await executing.promise
      return {status: 'completed', value: 'parent result'}
    }, release: async lifetime => {
      if (lifetime === childLifetime) {releasing.resolve(); await release.promise}
    }}, 1, 3, 1, undefined, ['thread_spawn'])
    const session = (await runtime.start('entry', null, access)).attachment!
    await releasing.promise
    assert.equal(session.view.thread.call.outcome?.value, 'parent result')
    assert.equal(runtime.active, 1)
    assert.throws(() => lateCall!(), /cancelled|complete/)
    release.resolve()
    const done = await session.done
    assert.equal(done.thread.call.release, 'released')
    assert.equal(session.readCall(childId).outcome?.status, 'cancelled')
    assert.equal(done.callBudget.used, kind === 'thread' ? 3 : 2)
    assert.equal(runtime.active, 0)
  })
})

test('uncertain child cleanup stays owned after the parent reports and can settle later', {timeout: 5000}, async () => {
  const executing = Promise.withResolvers<void>(), releasing = Promise.withResolvers<void>()
  const result = Promise.withResolvers<Outcome>(), release = Promise.withResolvers<void>()
  let childId = ''
  let childLifetime: AbortSignal
  let thread = ''
  const {runtime, access, clock} = setup({execute: async ctx => {
    if (ctx.input === 'child') {childId = ctx.id; childLifetime = ctx.signal; thread = ctx.threadId; executing.resolve(); return result.promise}
    const target = await invoke(ctx, 'thread_spawn', {input: 'child'}) as {thread: string}
    const report = await invoke(ctx, 'thread_read', {thread: target.thread, mode: 'wait'}) as {outcome: Outcome}
    return report.outcome
  }, release: async lifetime => {
    if (lifetime === childLifetime) {releasing.resolve(); await release.promise}
  }}, 2, 4, 1, undefined, ['thread_spawn', 'thread_read'])
  const session = (await runtime.start('entry', null, access)).attachment!
  await executing.promise
  await session.stop()
  await releasing.promise
  clock.advance(20)
  const report = await session.done
  assert.equal(report.thread.call.release, 'pending')
  assert.ok(report.thread.call.cleanup)
  assert.equal(session.readThread(thread).call.release, 'pending')
  const child = session.readCall(childId)
  assert.equal(child.outcome?.status, 'unknown')
  assert.equal(runtime.active, 1)
  result.resolve({status: 'completed', value: 'confirmed later'})
  release.resolve()
  await nextTurn()
  assert.equal(session.readCall(childId).evidence?.value, 'confirmed later')
  assert.equal(child.evidence, null, 'Late evidence cannot rewrite an earlier observation')
  assert.equal(session.view.thread.call.release, 'released')
  assert.equal(session.readThread(thread).call.release, 'released')
  assert.equal(runtime.active, 0)
})

test('admission rejects unauthorized, invalid and excess work without dispatch', async () => {
  let executions = 0, releases = 0
  const {runtime, access} = setup({execute: async () => {executions++; return {status: 'completed', value: null}},
    release: async () => {releases++}}, 1)
  await assert.rejects(async () => await runtime.start('entry', null, {...access, permissions: []}), /not permitted/)
  await assert.rejects(async () => await runtime.start('missing', null, access), /Unknown/)
  await assert.rejects(async () => await runtime.start('entry', NaN, access), /JSON value/)
  await assert.rejects(runtime.start('entry', null, {...access, persist: true}), /requires storage/)
  const retired = {...access, persistent: true}
  await assert.rejects(runtime.start('entry', null, retired), /Invalid session access fields/)
  for (const durable of [null, 'true', 1]) {
    await assert.rejects(runtime.start('entry', null, {...access, persist: durable as unknown as boolean}), /Invalid execution durability/)
  }
  await assert.rejects(async () => await runtime.start('entry', null, {...access, deadline: 1000}), /future/)
  assert.equal(runtime.active, 0)
  // Race admission while the first session owns capacity, then cancel from its
  // admission reply. Awaiting an unrelated refusal is not a dispatch barrier.
  const admitted = runtime.start('entry', null, access)
  const excess = assert.rejects(runtime.start('entry', null, access), /capacity/)
  const session = (await admitted).attachment!
  await session.stop()
  await excess
  const done = await session.done
  assert.equal(done.thread.call.outcome?.status, 'cancelled')
  assert.equal(done.thread.call.phase, 'ready')
  assert.equal(done.thread.call.release, 'released')
  assert.equal(runtime.active, 0)
  assert.equal(executions, 0)
  assert.equal(releases, 0)
  await runtime.close()
  await assert.rejects(async () => await runtime.start('entry', null, access), /closed/)
})

test('closing a child thread leaves its parent and sibling usable', {timeout: 5000}, async () => {
  const {runtime, access} = setup({execute: async ctx => {
    if (ctx.input === 'park') {
      try {await ctx.io.read()} catch (error) {if (!ctx.signal.aborted) throw error}
      return {status: ctx.signal.aborted ? 'cancelled' : 'completed', value: null}
    }
    if (ctx.input === 'replacement') return {status: 'completed', value: 42}
    const parked = await invoke(ctx, 'thread_spawn', {input: 'park'}) as {thread: string}
    const sibling = await invoke(ctx, 'thread_spawn', {input: 'replacement'}) as {thread: string}
    await invoke(ctx, 'thread_close', {thread: parked.thread})
    const stopped = await invoke(ctx, 'thread_read', {thread: parked.thread, mode: 'wait'}) as {outcome: Outcome}
    assert.equal(stopped.outcome.status, 'cancelled')
    const result = await invoke(ctx, 'thread_read', {thread: sibling.thread, mode: 'wait'}) as {outcome: Outcome}
    await assert.rejects(invoke(ctx, 'thread_spawn', {input: 'excess'}), /budget/)
    return result.outcome
  }, release: async () => {}}, 1, 8, 1, undefined, ['thread_spawn', 'thread_read', 'thread_close'])
  try {
    const session = (await runtime.start('entry', null, access)).attachment!
    const {thread, callBudget} = await session.done
    assert.deepEqual(thread.call.outcome, {status: 'completed', value: 42}, JSON.stringify(thread.call))
    assert.equal(callBudget.used, 8)
    assert.equal(runtime.active, 0)
  } finally {await runtime.close()}
})

test('two sessions remain independent while cancellation joins only owned work', {timeout: 5000}, async () => {
  const ready = Promise.withResolvers<void>(), result = Promise.withResolvers<Outcome>()
  const lifetimes = new Set<AbortSignal>(), releases: AbortSignal[] = []
  const {runtime, access} = setup({execute: async ctx => {
    lifetimes.add(ctx.signal)
    if (ctx.input === 'peer') {ready.resolve(); return result.promise}
    return new Promise(resolve => ctx.signal.addEventListener('abort', () => resolve({status: 'cancelled', value: null}), {once: true}))
  }, release: async lifetime => {releases.push(lifetime)}})
  const first = (await runtime.start('entry', 'cancel', access)).attachment!, peer = (await runtime.start('entry', 'peer', access)).attachment!
  assert.throws(() => first.readCall(peer.view.thread.call.id), /Unknown call/)
  assert.throws(() => first.readThread(peer.view.thread.id), /Unknown thread/)
  await ready.promise
  await first.stop()
  assert.equal((await first.done).thread.call.outcome?.status, 'cancelled')
  assert.equal(peer.view.thread.call.cancellation, null)
  result.resolve({status: 'completed', value: 'peer result'})
  const [one, two] = await Promise.all([peer.done, peer.done])
  assert.equal(one, two)
  assert.equal(one.thread.call.outcome?.value, 'peer result')
  assert.equal(releases.length, 2)
  assert.equal(lifetimes.size, 2)
  assert.ok(releases.every(lifetime => lifetimes.delete(lifetime)))
  assert.equal(runtime.active, 0)
})

test('a deadline reports uncertainty within the cleanup bound and retains late evidence', {timeout: 5000}, async () => {
  const executing = Promise.withResolvers<void>(), releasing = Promise.withResolvers<void>()
  const result = Promise.withResolvers<Outcome>(), release = Promise.withResolvers<void>()
  let executions = 0
  let emit: ((value: string) => void) | undefined
  const {runtime, access, clock} = setup({execute: async ctx => {
    executions++
    emit = ctx.io.write
    await ctx.io.write('before cancellation')
    executing.resolve()
    return result.promise
  },
    release: async () => {releasing.resolve(); await release.promise}}, 1)
  const session = (await runtime.start('entry', null, access)).attachment!
  await executing.promise
  clock.advance(100)
  await releasing.promise
  clock.advance(20)
  const report = await session.done
  assert.equal(report.thread.call.cancellation, 'deadline')
  assert.equal(report.thread.call.outcome?.status, 'unknown')
  assert.equal(report.thread.call.release, 'pending')
  assert.ok(report.thread.call.cleanup)
  assert.equal(runtime.active, 1)
  assert.throws(() => emit!('late output'), /deadline/)
  const signal = new AbortController().signal
  assert.deepEqual(await session.read(signal), {done: false, value: 'before cancellation'})
  assert.equal((await session.read(signal)).done, true, 'Unconfirmed work cannot keep output open')
  result.resolve({status: 'completed', value: 'late confirmation'})
  release.resolve()
  // Drain the resolved work before observing its later evidence, without a
  // wall-clock delay or a guessed number of internal promise continuations.
  await nextTurn()
  assert.equal(session.view.thread.call.outcome?.status, 'unknown')
  assert.equal(session.view.thread.call.evidence?.value, 'late confirmation')
  assert.equal(report.thread.call.evidence, null)
  assert.equal(runtime.active, 0)
  assert.equal(clock.pending.size, 0)
  assert.equal(executions, 1)
})

test('cleanup failure preserves the result and keeps unconfirmed resources accounted for', async () => {
  const {runtime, access} = setup({execute: async () => ({status: 'completed', value: 'effect confirmed'}),
    release: async () => {throw new Error('Release failed')}}, 1)
  const session = (await runtime.start('entry', null, access)).attachment!
  const report = await session.done
  assert.equal(report.thread.call.outcome?.value, 'effect confirmed')
  assert.equal(report.thread.call.release, 'failed')
  assert.equal(report.thread.call.cleanup, 'Release failed')
  assert.equal(runtime.active, 1)
  await assert.rejects(async () => await runtime.start('entry', null, access), /capacity/)
  assert.equal((await runtime.close())[0]?.thread.call.release, 'failed')
})

test('a retained owner throwing during release preserves the outcome and releases its peers', async () => {
  let childReleases = 0
  const runtime = assembleControl({id: 'retained', identify: randomUUID, clock: manualClock(),
    limits: {receipts: 8, sessions: 1, calls: 2, dispatches: 2, cleanupMs: 20, valueBytes: 8192, io: {messages: 1, bytes: 1024}},
    bindings: [
      {id: 'parent', body: null, imports: {child: 'child'}, executor: {async execute(ctx) {return (await ctx.call('child', null)).wait()},
        releaseRetained() {throw new Error('Original owner is unavailable')}}},
      {id: 'child', body: null, executor: {async execute() {return {status: 'completed', value: 'accepted'}},
        async releaseRetained() {childReleases++}}},
    ]})
  const handle = (await runtime.start('parent', null, {permissions: ['parent', 'child'], deadline: 1100})).attachment!
  await assert.rejects(handle.done, /Original owner is unavailable/)
  assert.equal(handle.view.thread.call.outcome?.value, 'accepted')
  assert.equal(childReleases, 1)
  assert.equal(runtime.active, 1)
  await assert.rejects(runtime.close(), /Original owner is unavailable/)
})

test('executor failures and invalid outputs do not authorize a second effect', async t => {
  for (const [name, execute] of [
    ['throw after dispatch', async () => {throw new Error('External outcome unavailable')}],
    ['malformed outcome', async () => ({status: 'invalid', value: null} as unknown as Outcome)],
    ['oversized outcome', async () => ({status: 'completed', value: 'x'.repeat(2000)} as const)],
  ] as const) await t.test(name, async () => {
    let effects = 0, releases = 0
    const {runtime, access} = setup({execute: async () => {effects++; return execute()}, release: async () => {releases++}})
    const report = await ((await runtime.start('entry', null, access)).attachment!).done
    assert.equal(report.thread.call.outcome?.status, 'unknown')
    assert.ok(report.thread.call.error)
    assert.equal(report.thread.call.release, 'released')
    assert.equal(effects, 1)
    assert.equal(releases, 1)
  })
})

test('reentrant shutdown shares one completion and closes admission before abort callbacks', async () => {
  const executing = Promise.withResolvers<void>()
  let nested: Promise<readonly unknown[]> | undefined
  const {runtime, access} = setup({execute: async ctx => {
    executing.resolve()
    return new Promise(resolve => ctx.signal.addEventListener('abort', async () => {
      nested = runtime.close()
      await assert.rejects(async () => await runtime.start('entry', null, access), /closed/)
      resolve({status: 'cancelled', value: null})
    }, {once: true}))
  }, release: async () => {}})
  const session = (await runtime.start('entry', null, access)).attachment!
  await executing.promise
  const closing = runtime.close()
  assert.equal(nested, closing)
  assert.equal(runtime.close(), closing)
  assert.equal((await closing)[0]?.id, session.view.id)
  assert.equal(runtime.active, 0)
})

test('shutdown closes child admission across sessions before the first external abort callback', {timeout: 5000}, async () => {
  const ready = Promise.withResolvers<void>()
  const invokePeer: (() => unknown)[] = []
  const attempted: Promise<unknown>[] = []
  const {runtime, access} = setup({execute: async ctx => {
    if (ctx.input === 'second') {
      invokePeer.push(() => ctx.call('entry', 'late'), () => ctx.call('thread_spawn', {input: 'late'}))
      ready.resolve()
    }
    return new Promise(resolve => ctx.signal.addEventListener('abort', () => {
      if (ctx.input === 'first') {
        for (const invoke of invokePeer) {
          try {attempted.push(Promise.resolve(invoke()).catch(error => error))} catch (error) {attempted.push(Promise.resolve(error))}
        }
      }
      resolve({status: 'cancelled', value: null})
    }, {once: true}))
  }, release: async () => {}}, 2, 32, 4, undefined, ['thread_spawn'])
  await runtime.start('entry', 'first', access)
  await runtime.start('entry', 'second', access)
  await ready.promise
  const reports = await runtime.close()
  assert.equal(attempted.length, 2)
  assert.ok((await Promise.all(attempted)).every(error => error instanceof Error && /closed/.test(error.message)))
  assert.ok(reports.every(report => report.callBudget.used === 1))
  assert.equal(runtime.active, 0)
})

test('clock failure before dispatch and during cleanup cannot strand completion', async t => {
  await t.test('before dispatch', async () => {
    let effects = 0
    const {runtime, access, clock} = setup({execute: async () => {effects++; return {status: 'completed', value: null}}, release: async () => {}})
    const session = (await runtime.start('entry', null, access)).attachment!
    clock.now = () => {throw new Error('Clock unavailable')}
    const report = await session.done
    assert.equal(report.thread.call.outcome?.status, 'failed')
    assert.equal(report.thread.call.phase, 'ready')
    assert.equal(report.thread.call.error, 'Clock unavailable')
    assert.equal(effects, 0)
    assert.equal(runtime.active, 0)
  })
  await t.test('during cleanup', async () => {
    const release = Promise.withResolvers<void>()
    const {runtime, access, clock} = setup({execute: async () => {
      clock.now = () => {throw new Error('Clock unavailable')}
      return {status: 'completed', value: 'confirmed'}
    }, release: async () => release.promise})
    const session = (await runtime.start('entry', null, access)).attachment!
    const report = await session.done
    assert.equal(report.thread.call.outcome?.value, 'confirmed')
    assert.equal(report.thread.call.cleanup, 'Clock unavailable')
    assert.equal(runtime.active, 1)
    release.resolve()
    await nextTurn()
    assert.equal(runtime.active, 0)
  })
})

test('a returned continuation resumes exact content and captured data in the same Call', {timeout: 5000}, async () => {
  const firstWait = Promise.withResolvers<void>(), secondWait = Promise.withResolvers<void>()
  const frame = {position: 'add', state: {total: 40}}
  const ids: string[] = [], content: string[] = []
  let old: InvocationContext | undefined
  let releases = 0
  const {runtime, access, clock} = setup({execute: async ctx => {
    ids.push(ctx.id)
    content.push(ctx.body.ref)
    if (!ctx.continuation) {
      old = ctx
      await ctx.io.write('entry ran')
      return {continuation: frame, wait: {operation: 'timer.delay', ms: 20}}
    }
    assert.equal(ctx.continuation.position, 'add')
    const total = (ctx.continuation.state as {total: number}).total + 1
    if (total === 41) return {continuation: {position: 'add', state: {total}}, wait: {operation: 'timer.delay', ms: 10}}
    return {status: 'completed', value: total}
  }, release: async () => {releases++}}, 1, 1, 1)
  const wait = clock.wait
  clock.wait = (milliseconds, signal) => {
    const pending = wait(milliseconds, signal)
    if (clock.now() + milliseconds === 1020) firstWait.resolve()
    if (clock.now() + milliseconds === 1030) secondWait.resolve()
    return pending
  }
  const session = (await runtime.start('entry', null, access)).attachment!
  await firstWait.promise
  const accepted = session.view.thread.call
  assert.deepEqual(accepted.suspension?.continuation, frame)
  assert.deepEqual(accepted.timer, {id: 1, deadline: 1020})
  frame.state.total = 1000
  await assert.rejects(async () => await old!.io.write('stale'), /yielded/)
  assert.throws(() => old!.call('entry', null), /yielded/)
  assert.throws(() => old!.timer.delay(1), /yielded/)
  // A spurious host wake must not consume this firing or restart its deadline.
  for (const wait of [...clock.pending]) if (wait.deadline === 1020) wait.finish()
  await nextTurn()
  assert.equal(ids.length, 1)
  assert.deepEqual(session.view.thread.call.timer, accepted.timer)
  clock.advance(20)
  await secondWait.promise
  assert.equal(ids.length, 2)
  assert.deepEqual(session.view.thread.call.timer, {id: 2, deadline: 1030})
  assert.deepEqual(accepted.suspension?.continuation, {position: 'add', state: {total: 40}})
  clock.advance(10)
  const done = await session.done
  assert.deepEqual(done.thread.call.outcome, {status: 'completed', value: 42})
  assert.equal(new Set(ids).size, 1)
  assert.equal(new Set(content).size, 1)
  assert.equal(done.callBudget.used, 1, 'Resumption is not another Call or allowance')
  assert.equal(done.thread.call.suspension, null)
  assert.equal(done.thread.call.timer, null)
  assert.equal(releases, 1)
  assert.deepEqual(await session.read(new AbortController().signal), {done: false, value: 'entry ran'})
  assert.equal((await session.read(new AbortController().signal)).done, true)
  assert.equal(clock.pending.size, 0)
  assert.equal(runtime.active, 0)
})

test('native timer waits are bounded, cancellable and owned even when not awaited', {timeout: 5000}, async t => {
  for (const action of ['wake', 'cancel', 'deadline', 'return'] as const) await t.test(action, async () => {
    const waiting = Promise.withResolvers<void>()
    let resumed = false
    let late: (() => Promise<CallHandle>) | undefined
    const refused: unknown[] = []
    const {runtime, access, clock} = setup({execute: async ctx => {
      if (ctx.input === 'peer') return {status: 'completed', value: 'independent'}
      late = () => ctx.call('entry', 'late child')
      for (const ms of [-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER]) assert.throws(() => ctx.timer.delay(ms), /safe integer/)
      assert.throws(() => ctx.timer.delay({id: 1, deadline: 1020} as unknown as number), /safe integer/)
      const timer = ctx.timer.delay(20)
      assert.throws(() => ctx.timer.delay(30), /pending timer/)
      waiting.resolve()
      if (action === 'return') return {status: 'completed', value: 'finite'}
      if (action === 'wake') {
        await timer
        resumed = true
        return {status: 'completed', value: 'awake'}
      }
      await assert.rejects(timer, error => error === ctx.signal.reason)
      return {status: action === 'cancel' ? 'cancelled' : 'deadline', value: null}
    }, release: async () => {}}, 2, 1, 1)
    const wait = clock.wait
    let observedTimer = false
    clock.wait = (milliseconds, signal) => {
      // Observe this Call's timer, not the peer's later cleanup deadline.
      if (action === 'cancel' && !observedTimer && clock.now() + milliseconds === 1020) {
        observedTimer = true
        signal.addEventListener('abort', () => {
          try {refused.push(late!())} catch (error) {refused.push(error)}
        }, {once: true})
      }
      return wait(milliseconds, signal)
    }
    const session = (await runtime.start('entry', null, access)).attachment!
    await waiting.promise
    assert.equal((await ((await runtime.start('entry', 'peer', access)).attachment!).done).thread.call.outcome?.value, 'independent')
    if (action === 'wake') clock.advance(20)
    if (action === 'cancel') {
      clock.advance(20)
      await session.stop() // A due timer cannot resume a cancelled body.
    }
    if (action === 'deadline') clock.advance(100)
    const done = await session.done
    assert.equal(done.thread.call.outcome?.status, action === 'wake' || action === 'return' ? 'completed'
      : action === 'cancel' ? 'cancelled' : 'deadline')
    assert.equal(resumed, action === 'wake')
    if (action === 'cancel') {
      assert.equal(refused.length, 1)
      assert.match((refused[0] as Error).message, /cancelled/)
    }
    assert.equal(done.thread.call.timer, null)
    assert.equal(clock.pending.size, 0)
    assert.equal(runtime.active, 0)
  })
})

test('explicit input and child continuations drain a resident flow without restarting its entry', {timeout: 5000}, async () => {
  const handling = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const children: string[] = [], resumes: string[] = []
  let entries = 0, releases = 0
  let stale: InvocationContext | undefined
  const {runtime, access, clock} = setup({execute: async ctx => {
    if (typeof ctx.input === 'string') {
      children.push(ctx.id)
      const parent = session.view.thread.call
      assert.deepEqual(parent.suspension?.wait, {operation: 'call', id: ctx.id},
        'The parent continuation is accepted before child dispatch')
      if (ctx.input === 'one') {handling.resolve(); await finish.promise}
      return {status: 'completed', value: ctx.input.toUpperCase()}
    }
    const state = ctx.continuation?.state as number | undefined
    if (!ctx.continuation) {
      entries++
      stale = ctx
      assert.equal(ctx.resumption, null)
      return {continuation: {position: 'input', state: 0}, wait: {operation: 'io.read'}}
    }
    resumes.push(ctx.id)
    if (ctx.resumption?.operation === 'io.read') {
      const message = ctx.resumption.message
      assert.deepEqual(session.view.thread.call.suspension?.wait, {operation: 'io.read', message})
      if (message.done) return {status: 'completed', value: state!}
      return {continuation: {position: 'result', state: state!},
        wait: {operation: 'call', binding: 'entry', input: message.value, access: {calls: 1}}}
    }
    assert.equal(ctx.resumption?.operation, 'call')
    if (ctx.resumption?.operation !== 'call') throw new Error('Missing child outcome')
    assert.equal(ctx.resumption.outcome, session.readCall(ctx.resumption.id).outcome,
      'Resumption observes the original accepted outcome, not a second result store')
    assert.equal(ctx.resumption.outcome.status, 'completed')
    await ctx.io.write(ctx.resumption.outcome.value)
    return {continuation: {position: 'input', state: state! + 1}, wait: {operation: 'io.read'}}
  }, release: async () => {releases++}}, 1, 4, 1)
  const session = (await runtime.start('entry', null, access)).attachment!
  const root = session.view.thread.call.id
  await nextTurn()
  assert.equal(session.view.thread.call.inputQueue.waiting, true)
  await session.send('one', 'input-14')
  assert.deepEqual(session.view.thread.call.suspension?.wait,
    {operation: 'io.read', message: {done: false, value: 'one'}},
    'Consumption is retained before send returns, not in a later microtask')
  await handling.promise
  await assert.rejects(async () => await stale!.io.write('late'), /yielded/)
  await session.send('two', 'input-15')
  await session.send('three', 'input-16')
  await assert.rejects(async () => await session.send('overflow', 'input-17'), /capacity/)
  await session.endInput()
  finish.resolve()
  const output = []
  for (;;) {
    const message = await session.read(new AbortController().signal)
    if (message.done) break
    output.push(message.value)
  }
  const report = await session.done
  assert.deepEqual(output, ['ONE', 'TWO', 'THREE'])
  assert.equal(entries, 1)
  assert.equal(resumes.length, 7)
  assert.ok(resumes.every(id => id === root))
  assert.equal(new Set(children).size, 3)
  assert.equal(report.thread.call.outcome?.value, 3)
  assert.equal(report.callBudget.used, 1, 'Only the last input’s child spends its allowance')
  assert.equal(report.thread.call.suspension, null)
  assert.equal(releases, 4)
  assert.equal(runtime.active, 0)
  assert.equal(clock.pending.size, 0)
})

test('explicit waits fence cancellation and retain uncertain child outcomes without repeating effects', {timeout: 5000}, async t => {
  for (const mode of ['input cancel', 'input deadline', 'child cancel', 'unknown child'] as const) await t.test(mode, async () => {
    let resumed = false, effects = 0
    const {runtime, access, clock} = setup({execute: async ctx => {
      if (ctx.input === 'child') {
        effects++
        if (mode === 'unknown child') throw new Error('Effect receipt unavailable')
        await ctx.io.read()
        return {status: 'completed', value: null}
      }
      if (!ctx.continuation) return {continuation: {position: 'next', state: null},
        wait: mode.startsWith('input') ? {operation: 'io.read'} : {operation: 'call', binding: 'entry', input: 'child'}}
      resumed = true
      assert.equal(ctx.resumption?.operation, 'call')
      if (ctx.resumption?.operation !== 'call') throw new Error('Missing child outcome')
      return ctx.resumption.outcome
    }, release: async () => {}})
    const session = (await runtime.start('entry', null, access)).attachment!
    await nextTurn()
    if (mode === 'input cancel') {
      await session.send('racing input', 'input-18')
      await session.stop()
    } else if (mode === 'input deadline') clock.advance(100)
    else if (mode === 'child cancel') await session.stop()
    const report = await session.done
    assert.equal(report.thread.call.outcome?.status, mode === 'unknown child' ? 'unknown'
      : mode === 'input deadline' ? 'deadline' : 'cancelled')
    assert.equal(resumed, mode === 'unknown child')
    assert.equal(effects, mode.startsWith('input') ? 0 : 1)
    assert.equal(report.callBudget.used, mode === 'input cancel' ? 0 : mode === 'input deadline' ? 1 : 2)
    if (mode === 'unknown child') {
      const wait = report.thread.call.suspension?.wait
      assert.equal(wait?.operation, 'call')
      if (wait?.operation === 'call') assert.equal(session.readCall(wait.id).outcome?.status, 'unknown')
    }
    assert.equal(clock.pending.size, 0)
    assert.equal(runtime.active, 0)
  })
})

test('cancellation at interruptible wait registration settles every child observer', {timeout: 5000}, async t => {
  const start = Promise.withResolvers<void>()
  let cancellation: Promise<void> | undefined
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: performance.now.bind(performance),
    sink: {write: record => {
      // Cancel after admission, before the call registers its input wait.
      if (record.name === 'call.suspended' && record.attributes.operation === 'call') cancellation = session.stop()
    }}})
  const {runtime, access} = setup({async execute(ctx) {
    if (ctx.input === 'child') {
      await ctx.io.read()
      return {status: 'completed', value: null}
    }
    await start.promise
    return {continuation: {position: 'done', state: null},
      wait: {operation: 'call', binding: 'entry', input: 'child', interruptible: true}}
  }}, 1, 2, 2, log)
  t.after(() => runtime.close())
  const session = (await runtime.start('entry', null, access)).attachment!
  start.resolve()
  const report = await session.done
  assert.ok(cancellation)
  await cancellation
  assert.equal(report.thread.call.outcome?.status, 'cancelled')
  await nextTurn()
})

test('independently started children progress across parent waits and stay owned until completion', {timeout: 5000}, async t => {
  for (const mode of ['complete', 'cancel', 'return', 'foreign', 'unknown'] as const) await t.test(mode, async () => {
    const waiting = Promise.withResolvers<void>(), ids: string[] = []
    let childTimers = 0
    const timersReady = Promise.withResolvers<void>()
    const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: performance.now.bind(performance),
      sink: {write: record => {
        if (record.name === 'call.suspended' && record.attributes.operation === 'io.read') waiting.resolve()
        if (record.name === 'call.suspended' && record.attributes.operation === 'timer.delay' && ++childTimers === 2) timersReady.resolve()
      }}})
    let effects = 0
    const {runtime, clock, access} = setup({release: async () => {}, execute: async ctx => {
      if (typeof ctx.input === 'number') {
        if (!ctx.continuation) return {continuation: {position: 'effect', state: null}, wait: {operation: 'timer.delay', ms: 20}}
        effects++
        return {status: mode === 'unknown' ? 'unknown' : 'completed', value: ctx.input + 1}
      }
      if (!ctx.continuation) return {continuation: {position: 'first', state: null},
        wait: {operation: 'call.start', binding: 'entry', input: 20, access: {calls: 1}}}
      if (ctx.resumption?.operation === 'call.start') {
        ids.push(ctx.resumption.id)
        assert.equal(effects, 0, 'Admission resumes the parent while child work remains pending')
        if (ids.length === 1) return {continuation: {position: 'second', state: ctx.resumption.id},
          wait: {operation: 'call.start', binding: 'entry', input: 21, access: {calls: 1}}}
        return {continuation: {position: 'input', state: ids}, wait: {operation: 'io.read'}}
      }
      if (ctx.resumption?.operation === 'io.read') {
        if (mode === 'return') return {status: 'completed', value: null}
        return {continuation: {position: 'joined', state: ids[1]!},
          wait: {operation: 'call.wait', calls: [{id: mode === 'foreign' ? ctx.id : ids[0]!}]}}
      }
      assert.equal(ctx.resumption?.operation, 'call.wait')
      if (ctx.resumption?.operation !== 'call.wait') throw new Error('Missing child result')
      if (ctx.resumption.outcome.status !== 'completed') return ctx.resumption.outcome
      if (ctx.continuation.position === 'joined') return {continuation: {position: 'sum', state: ctx.resumption.outcome.value},
        wait: {operation: 'call.wait', calls: [{id: String(ctx.continuation.state)}]}}
      return {status: 'completed', value: Number(ctx.continuation.state) + Number(ctx.resumption.outcome.value)}
    }}, 1, 3, 1, log)
    t.after(() => runtime.close())
    const session = (await runtime.start('entry', null, access)).attachment!
    await waiting.promise
    assert.equal(session.view.callBudget.used, 3)
    assert.equal(ids.length, 2)
    for (const id of ids) assert.equal(session.readCall(id).outcome, null)
    if (mode === 'cancel') await session.stop()
    else {
      await session.send('join', 'join')
      if (mode === 'complete' || mode === 'unknown') {
        await timersReady.promise
        clock.advance(20)
      }
    }
    const result = await session.done
    assert.equal(result.callBudget.used, mode === 'cancel' ? 3 : 0, 'Joining observes the original Call without spending admission again')
    assert.equal(result.thread.call.outcome?.status, mode === 'cancel' ? 'cancelled' : mode === 'foreign' ? 'failed'
      : mode === 'unknown' ? 'unknown' : 'completed')
    if (mode === 'complete') assert.equal(result.thread.call.outcome?.value, 43)
    if (mode === 'foreign') assert.match(result.thread.call.error!, /independently started child/)
    if (mode === 'cancel' || mode === 'return' || mode === 'foreign') assert.equal(effects, 0)
    for (const id of ids) assert.equal(session.readCall(id).release, 'released')
    assert.equal(runtime.active, 0)
    assert.equal(clock.pending.size, 0)
  })
})

test('refused child continuations preserve earlier effects without inventing uncertain execution', {timeout: 5000}, async t => {
  for (const operation of ['call', 'call.start'] as const) {
  for (const mode of ['budget', 'permission', 'deadline', 'capture cancellation', 'prior effect'] as const) await t.test(mode, async () => {
    let effects = 0
    let accepted: CallHandle | undefined
    const {runtime, access, clock} = setup({execute: async ctx => {
      if (ctx.input === 'child') {effects++; return {status: 'completed', value: null}}
      if (mode === 'prior effect') {
        accepted = await ctx.call('entry', 'child')
        assert.equal((await accepted.wait()).status, 'completed')
      }
      const input = mode === 'capture cancellation' ? new Proxy({value: 'child'}, {
        ownKeys: target => {void session.stop(); return Reflect.ownKeys(target)},
      }) : 'child'
      return {continuation: {position: 'child', state: null}, wait: {
        operation, binding: 'entry', input,
        access: mode === 'permission' ? {permissions: ['forbidden']} : mode === 'deadline' ? {deadline: 1200} : {calls: 1},
      }}
    }, release: async () => {}}, 1, mode === 'budget' ? 1 : mode === 'prior effect' ? 2 : 4)
    const session = (await runtime.start('entry', null, access)).attachment!
    const report = await session.done
    assert.equal(effects, mode === 'prior effect' ? 1 : 0)
    assert.equal(report.callBudget.used, mode === 'prior effect' ? 2 : 1)
    if (accepted) assert.deepEqual(session.readCall(accepted.id).outcome, {status: 'completed', value: null})
    assert.equal(report.thread.call.suspension, null)
    assert.equal(report.thread.call.outcome?.status, mode === 'capture cancellation' ? 'cancelled' : 'failed')
    if (mode === 'budget' || mode === 'prior effect') {
      const used = mode === 'budget' ? 1 : 2
      assert.match(report.thread.call.error!, new RegExp(`session startup: ${used} of ${used} calls used or reserved, 1 more requested.*Split the task`))
      assert.deepEqual(report.thread.call.outcome?.value, {error: report.thread.call.error})
    }
    assert.ok(report.thread.call.error)
    assert.equal(clock.pending.size, 0)
    assert.equal(runtime.active, 0)
  })
  }
})

test('cancelling an accepted continuation never dispatches its successor', {timeout: 5000}, async t => {
  for (const action of ['cancel', 'deadline', 'clock failure'] as const) await t.test(action, async () => {
    let dispatches = 0
    const {runtime, access, clock} = setup({execute: async () => {
      dispatches++
      return {continuation: {position: 'effect', state: null}, wait: {operation: 'timer.delay', ms: 20}}
    }, release: async () => {}})
    const session = (await runtime.start('entry', null, access)).attachment!
    await nextTurn()
    assert.equal(session.view.thread.call.suspension?.continuation.position, 'effect')
    if (action === 'cancel') {clock.advance(20); await session.stop()}
    else if (action === 'deadline') clock.advance(100)
    else {
      for (const wait of [...clock.pending]) if (wait.deadline === 1020) wait.finish(new Error('Clock unavailable'))
    }
    const done = await session.done
    assert.equal(done.thread.call.outcome?.status, action === 'cancel' ? 'cancelled' : action === 'deadline' ? 'deadline' : 'failed')
    assert.equal(dispatches, 1)
    assert.equal(done.thread.call.release, 'released')
    assert.equal(clock.pending.size, 0)
    assert.equal(runtime.active, 0)
  })
})

test('unsafe continuation boundaries are refused without repeating the body', {timeout: 5000}, async t => {
  for (const action of ['oversized', 'deadline', 'input', 'queued input', 'timer', 'child', 'retry'] as const) await t.test(action, async () => {
    let dispatches = 0
    const {runtime, access, clock} = setup({execute: async ctx => {
      dispatches++
      if (ctx.input === 'child') {
        const message = await ctx.io.read()
        return {status: 'completed', value: message.done === true}
      }
      if (action === 'input' || action === 'queued input') void ctx.io.read()
      if (action === 'timer' || action === 'retry') void ctx.timer.delay(20)
      if (action === 'retry') return {retryAt: 1020, failure: 'busy'}
      if (action === 'child') void ctx.call('entry', 'child')
      const state = action === 'oversized' ? 'x'.repeat(2000) : null
      return {continuation: {position: 'next', state},
        wait: {operation: 'timer.delay', ms: action === 'deadline' ? NaN : 20}}
    }, release: async () => {}})
    const session = (await runtime.start('entry', null, access)).attachment!
    if (action === 'queued input') await session.send('accepted', 'input-19')
    const done = await session.done
    assert.equal(done.thread.call.outcome?.status, 'unknown')
    assert.equal(done.thread.call.suspension, null, 'A refused boundary accepts neither frame nor wait')
    assert.ok(done.thread.call.error)
    assert.ok(dispatches <= 2)
    assert.equal(clock.pending.size, 0)
    assert.equal(runtime.active, 0)
  })
})

test('trace correlates owned execution without payloads and failed logging preserves its results', {timeout: 5000}, async t => {
  for (const mode of ['off', 'info', 'trace', 'failed', 'saturated'] as const) await t.test(mode, async () => {
    const records: LogRecord[] = []
    const clock = manualClock()
    const drain = Promise.withResolvers<void>()
    const queue = mode === 'saturated' ? new LogQueue(async line => {
      await drain.promise
      records.push(JSON.parse(line) as LogRecord)
    }, {bytes: 2048, recordBytes: 1024}) : undefined
    const log = new Logger({level: mode === 'off' || mode === 'info' ? mode : 'trace', monotonic: () => performance.now(),
      timestamp: () => new Date(clock.now()).toISOString(), sink: queue ?? {write: record => {
        if (mode === 'failed') throw new Error('Sink unavailable')
        records.push(record)
      }}})
    let effects = 0, releases = 0
    const runtime = assembleControl({id: 'observed', identify: randomUUID, clock, log,
      limits: {receipts: 64, sessions: 2, calls: 2, dispatches: 4, cleanupMs: 20, valueBytes: 1024, io: {messages: 2, bytes: 1024}},
      bindings: [{id: 'entry', body: 'private body', imports: {entry: 'entry'}, executor: {
        execute: async ctx => {
          effects++
          if (ctx.input === 'failure') throw new Error('private credential in error')
          if (ctx.input === 'child') return {status: 'completed', value: 41}
          if (!ctx.continuation) return {continuation: {position: 'private input', state: null}, wait: {operation: 'io.read'}}
          if (ctx.resumption?.operation === 'io.read') {
            await assert.rejects(ctx.call('entry', 'refused', {permissions: []}), /not permitted/)
            return {continuation: {position: 'private child', state: null}, wait: {operation: 'call', binding: 'entry', input: 'child'}}
          }
          if (ctx.resumption?.operation === 'call') {
            await ctx.io.write('private output')
            return {continuation: {position: 'private timer', state: ctx.resumption.outcome.value}, wait: {operation: 'timer.delay', ms: 0}}
          }
          return {status: 'completed', value: (ctx.continuation.state as number) + 1}
        }, release: async () => {releases++},
      }}]})
    const access = {permissions: ['entry'], deadline: 1100}
    await assert.rejects(async () => await runtime.start('entry', 'private refused input', {...access, permissions: []}), /not permitted/)
    const session = (await runtime.start('entry', 'private input', access)).attachment!
    await session.send('private message', 'input-20')
    assert.equal((await session.done).thread.call.outcome?.value, 42)
    const failed = await ((await runtime.start('entry', 'failure', access)).attachment!).done
    assert.equal(failed.thread.call.outcome?.status, 'unknown')
    await runtime.close()
    assert.equal(effects, 6, 'Observations never repeat execution')
    assert.equal(releases, 3)
    assert.equal(runtime.active, 0)
    assert.equal(log.statistics.invalid, 0)
    if (mode === 'trace') {
      assert.ok(records.every(record => parseLog(JSON.stringify(record))))
      for (const name of ['call.dispatch', 'input.wait', 'call.suspended', 'timer.delay', 'call.refused', 'session.refused', 'call.failed']) {
        assert.ok(records.some(record => record.name === name), name)
      }
      const dispatch = records.filter(record => record.name === 'call.dispatch')
      assert.ok(dispatch.every(record => record.severityText === 'trace' && record.attributes.runtimeId === 'observed'
        && record.attributes.rootId && record.attributes.executionId && record.attributes.callId))
      assert.ok(dispatch.some(record => record.attributes.rootId === session.view.id
        && record.attributes.executionId === session.view.thread.id && record.attributes.callId === session.view.thread.call.id))
      assert.ok(dispatch.some(record => record.attributes.parentCallId === session.view.thread.call.id))
      assert.ok(records.some(record => record.name === 'timer.delay' && typeof record.attributes.durationMs === 'number'))
      assert.ok(records.some(record => record.name === 'call.outcome' && typeof record.attributes.durationMs === 'number'))
      assert.ok(records.some(record => record.name === 'call.failed' && record.severityText === 'error'))
      assert.ok(records.some(record => record.name === 'call.outcome' && record.severityText === 'warn'
        && record.attributes.outcome === 'unknown'))
      assert.equal(JSON.stringify(records).includes('private'), false)
    } else if (mode === 'info') {
      assert.ok(records.some(record => record.name === 'session.opened'))
      assert.ok(records.some(record => record.name === 'call.outcome' && record.attributes.outcome === 'unknown'))
      assert.ok(records.every(record => record.severityText !== 'trace' && record.severityText !== 'debug'))
    } else assert.equal(records.length, 0)
    if (mode === 'failed') assert.ok(log.statistics.failures > 0)
    if (queue) {
      assert.ok(queue.statistics.dropped > 0)
      assert.ok(queue.statistics.queuedBytes <= 2048)
      assert.equal(await queue.close(0), false, 'Host shutdown can bound a blocked diagnostic flush')
      drain.resolve()
      assert.equal(await queue.close(1000), true)
      assert.equal(queue.statistics.queuedBytes, 0)
    }
  })
})

test('cancellation reentering through an observer wins before dispatch or native resumption', {timeout: 5000}, async t => {
  for (const boundary of ['call.dispatch', 'input.wait', 'timer.delay']) await t.test(boundary, async () => {
    let effects = 0
    const clock = manualClock()
    const log = new Logger({level: 'trace', timestamp: () => new Date(clock.now()).toISOString(), monotonic: () => 0,
      sink: {write: async record => {
        if (record.name === boundary) await session.stop()
      }}})
    const runtime = assembleControl({id: 'reentrant-observer', identify: randomUUID, clock, log,
      limits: {receipts: 64, sessions: 1, calls: 1, dispatches: 1, cleanupMs: 20, valueBytes: 1024, io: {messages: 1, bytes: 1024}},
      bindings: [{id: 'entry', body: null, executor: {
        execute: async ctx => {
          try {
            if (boundary === 'input.wait') await ctx.io.read()
            if (boundary === 'timer.delay') await ctx.timer.delay(0)
            effects++
            return {status: 'completed', value: null}
          } catch {return {status: 'cancelled', value: null}}
        }, release: async () => {},
      }}]})
    const session = (await runtime.start('entry', null, {permissions: ['entry'], deadline: 1100})).attachment!
    await session.send('accepted', 'input-21')
    const done = await session.done
    assert.equal(done.thread.call.outcome?.status, 'cancelled')
    assert.equal(effects, 0)
    assert.equal(clock.pending.size, 0)
    assert.equal(runtime.active, 0)
  })
})

test('the public embedding entry finishes in a separate process without a listener or database', {timeout: 5000}, async () => {
  const source = `
    import {setTimeout as delay} from 'node:timers/promises'
    import {Runtime} from ${JSON.stringify(new URL('./runtime.ts', import.meta.url).href)}
    import {randomUUID} from 'node:crypto'
    const runtime = new Runtime({id: 'embedded', identify: randomUUID, clock: {
      now: () => Date.now(), wait: (ms, signal) => delay(ms, undefined, {signal})
    }, limits: {receipts: 64, sessions: 1, calls: 32, dispatches: 4, cleanupMs: 100, valueBytes: 1024, io: {messages: 2, bytes: 1024}}, bindings: [{
      id: 'sum', body: {add: 2}, executor: {
        execute: async ctx => ctx.continuation
          ? {status: 'completed', value: ctx.continuation.state + ctx.body.value.add}
          : {continuation: {position: 'sum', state: ctx.input}, wait: {operation: 'timer.delay', ms: 5}},
        release: async () => {}
      }
    }]})
    const client = runtime.connect({scope: 'owner', entries: ['sum'], permissions: ['sum'], deadline: Date.now() + 1000})
    const session = (await client.startSession({binding: 'sum', input: 40, requestId: 'addition'}, undefined, {attach: true})).attachment
    const report = await session.done
    await runtime.close()
    process.stdout.write(JSON.stringify(report.thread.call.outcome))
  `
  const {stdout, stderr} = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {timeout: 3000})
  assert.deepEqual(JSON.parse(stdout), {status: 'completed', value: 42})
  assert.equal(stderr, '')
})

test('each consumed external input funds its work and cannot refill a still running sibling', {timeout: 5000}, async () => {
  const release = Promise.withResolvers<void>(), waiting = Promise.withResolvers<void>()
  const {runtime, access} = setup({release: async () => {}, execute: async ctx => {
    if (ctx.input === 'old') {
      waiting.resolve()
      await release.promise
      await assert.rejects(ctx.call('entry', 'leaf'), /budget/)
      return {status: 'completed', value: null}
    }
    if (ctx.input === 'leaf') return {status: 'completed', value: null}
    const old = await ctx.call('entry', 'old')
    await waiting.promise
    for (let input = 0; input < 4; input++) {
      assert.deepEqual(await ctx.io.read(), {done: false, value: input})
      release.resolve()
      assert.equal((await old.wait()).status, 'completed')
      await invoke(ctx, 'entry', 'leaf')
      await invoke(ctx, 'entry', 'leaf')
      await assert.rejects(ctx.call('entry', 'leaf'), /budget/)
      await ctx.io.write(input)
    }
    return {status: 'completed', value: null}
  }}, 1, 2)
  const session = (await runtime.start('entry', null, access)).attachment!
  try {
    for (let input = 0; input < 4; input++) {
      await session.send(input, 'message-' + input)
      assert.deepEqual(await session.read(new AbortController().signal), {done: false, value: input})
    }
    assert.equal((await session.done).thread.call.outcome?.status, 'completed')
  } finally {release.resolve(); await runtime.close()}
})

test('scoped State, read-only isolation, and hierarchical token usage rollup enforce invariants', {timeout: 10000}, async t => {
  const clock = manualClock()
  const runtime = assembleControl({id: 'kernel-invariants', identify: randomUUID, clock,
    limits: {receipts: 64, sessions: 2, calls: 64, dispatches: 16, cleanupMs: 500, valueBytes: 65536, io: {messages: 8, bytes: 65536}},
    bindings: [
      {id: 'meter', body: null, executor: {async execute(ctx) {
        const tokens = Number(ctx.input)
        return {status: 'completed', value: {ok: true, usage: {inputTokens: tokens, totalTokens: tokens * 2, cachedTokens: 1}}}
      }}},
      {id: 'worker', body: null, imports: {state_read: 'state_read', state_write: 'state_write', meter: 'meter'},
        executor: {async execute(ctx) {
          const cmd = ctx.input as string
          if (cmd === 'write-scoped') {
            await invoke(ctx, 'state_write', {key: 'k', version: 0, value: 'in-team'})
            await invoke(ctx, 'state_write', {key: 'a', version: 0, value: 'alpha'})
            const read = await invoke(ctx, 'state_read', {key: 'k'}) as {value: Value}
            return {status: 'completed', value: read.value}
          }
          if (cmd === 'read-only-check') {
            const seen = await invoke(ctx, 'state_read', {key: 'k'}) as {value: Value}
            const refused = await (await ctx.call('state_write', {key: 'k', version: 1, value: 'tamper'})).wait()
            assert.equal(refused.status, 'failed')
            return {status: 'completed', value: seen.value}
          }
          if (cmd === 'spend-tokens') {
            await invoke(ctx, 'meter', 30) // 60 total tokens
            await invoke(ctx, 'meter', 25) // +50 = 110 total tokens
            return {status: 'completed', value: 'ok'}
          }
          throw new Error('Unknown command: ' + cmd)
        }}},
      {id: 'entry', body: null, imports: {worker: 'worker', state_read: 'state_read', state_write: 'state_write', meter: 'meter'},
        executor: {async execute(ctx) {
          // 1. Root namespace is isolated from scoped team namespace.
          await invoke(ctx, 'state_write', {key: 'k', version: 0, value: 'in-root'})
          const scopedVal = await invoke(ctx, 'worker', 'write-scoped', {state: {scope: 'team-1'}})
          assert.equal(scopedVal, 'in-team')
          const rootK = await invoke(ctx, 'state_read', {key: 'k'}) as {value: Value}
          assert.equal(rootK.value, 'in-root')

          // 2. Read-only view of team-1 reads team-1's state and refuses writes.
          const roVal = await invoke(ctx, 'worker', 'read-only-check', {state: {scope: 'team-1', readOnly: true}})
          assert.equal(roVal, 'in-team')

          // 3. Nested scope segments isolate sub-namespaces monotonically.
          await invoke(ctx, 'state_write', {key: 'nested', version: 0, value: 'deep'}, {state: {scope: ['outer', 'inner']}})
          const outerRead = await invoke(ctx, 'state_read', {key: 'nested'}, {state: {scope: ['outer', 'inner'], readOnly: true}})
          assert.deepEqual(outerRead, {key: 'nested', version: 1, value: 'deep'})

          // 4. Child and parent token usage roll up cleanly to the root session meter.
          await invoke(ctx, 'worker', 'spend-tokens')
          await invoke(ctx, 'meter', 5) // +10 -> total 120
          return {status: 'completed', value: {scopedVal, roVal}}
        }}},
    ]})
  t.after(() => runtime.close())
  const permissions = ['entry', 'worker', 'meter', 'state_read', 'state_write']
  const session = (await runtime.start('entry', null, {permissions, deadline: 5000})).attachment!
  const done = await session.done
  assert.equal(done.thread.call.outcome?.status, 'completed', done.thread.call.error ?? JSON.stringify(done.thread.call.outcome))
  assert.deepEqual(done.thread.call.outcome!.value, {scopedVal: 'in-team', roVal: 'in-team'})
})

test('ChildAccess.deny and atomic state_cas enforce kernel invariants', {timeout: 10000}, async t => {
  const clock = manualClock()
  const runtime = assembleControl({id: 'deny-cas', identify: randomUUID, clock,
    limits: {receipts: 64, sessions: 2, calls: 20, dispatches: 16, cleanupMs: 500, valueBytes: 65536, io: {messages: 8, bytes: 65536}},
    bindings: [
      {id: 'secret', body: null, executor: {async execute() {return {status: 'completed', value: 'allowed'}}}},
      {id: 'leaf', body: null, executor: {async execute() {return {status: 'completed', value: 'ok'}}}},
      {id: 'child', body: null, imports: {secret: 'secret', leaf: 'leaf', state_cas: 'state_cas'},
        executor: {async execute(ctx) {
          const mode = ctx.input as string
          if (mode === 'check-deny') {
            await assert.rejects(ctx.call('secret', null), /not permitted/)
            return {status: 'completed', value: await invoke(ctx, 'leaf', null)}
          }
          if (mode === 'cas-ro') {
            const refused = await (await ctx.call('state_cas', {key: 'k', expectedVersion: 0, value: 'bad'})).wait()
            assert.equal(refused.status, 'failed')
            return {status: 'completed', value: 'ro-refused'}
          }
          throw new Error('Unknown mode: ' + mode)
        }}},
      {id: 'entry', body: null, imports: {child: 'child', secret: 'secret', leaf: 'leaf', state_cas: 'state_cas'},
        executor: {async execute(ctx) {
          // 1. Atomic state_cas: commit -> mismatch returns live entry -> commit again -> read-only fails hard.
          const c1 = await invoke(ctx, 'state_cas', {key: 'k', expectedVersion: 0, value: 'v1'}) as {committed: boolean; entry: {version: number; value: Value}}
          assert.deepEqual(c1, {committed: true, entry: {key: 'k', version: 1, value: 'v1'}})
          const c2 = await invoke(ctx, 'state_cas', {key: 'k', expectedVersion: 0, value: 'stale'}) as {committed: boolean; entry: {version: number; value: Value}}
          assert.deepEqual(c2, {committed: false, entry: {key: 'k', version: 1, value: 'v1'}})
          const c3 = await invoke(ctx, 'state_cas', {key: 'k', expectedVersion: c2.entry.version, value: 'v2'}) as {committed: boolean; entry: {version: number; value: Value}}
          assert.deepEqual(c3, {committed: true, entry: {key: 'k', version: 2, value: 'v2'}})
          assert.equal(await invoke(ctx, 'child', 'cas-ro', {state: {readOnly: true}}), 'ro-refused')

          // 2. ChildAccess.deny revokes 'secret' without enumerating all allowed bindings.
          assert.equal(await invoke(ctx, 'child', 'check-deny', {deny: ['secret']}), 'ok')
          return {status: 'completed', value: 'all-ok'}
        }}},
    ]})
  t.after(() => runtime.close())
  const permissions = ['entry', 'child', 'secret', 'leaf', 'state_cas']
  const session = (await runtime.start('entry', null, {permissions, deadline: 5000})).attachment!
  const done = await session.done
  assert.equal(done.thread.call.outcome?.status, 'completed', done.thread.call.error ?? JSON.stringify(done.thread.call.outcome))
  assert.equal(done.thread.call.outcome!.value, 'all-ok')
})

test('invalid child access names allowed schema fields, logs InvalidCallInput with Berry stack, and clean cancellation emits no call.failed', {timeout: 10000}, async t => {
  const clock = manualClock()
  const records: LogRecord[] = []
  const log = new Logger({sink: {write(record) {records.push(record)}}, level: 'debug', timestamp: () => '2026-12-05T00:00:00.000Z', monotonic: () => clock.now()})
  const runtime = assembleControl({id: 'access-diag', identify: randomUUID, clock, log,
    limits: {receipts: 64, sessions: 4, calls: 20, dispatches: 16, cleanupMs: 500, valueBytes: 65536, io: {messages: 8, bytes: 65536}},
    bindings: [
      {id: 'leaf', body: null, executor: {async execute() {return {status: 'completed', value: 'ok'}}}},
      {id: 'bad-access', body: null, imports: {leaf: 'leaf'}, executor: {proposalsOnly: true, async execute() {
        return {continuation: {position: 'after', state: null},
          wait: {operation: 'call', binding: 'leaf', input: null, access: {unknownSecretKey: 1} as never}}
      }}},
      {id: 'waiter', body: null, executor: {proposalsOnly: true, async execute() {
        return {continuation: {position: 'wait', state: null}, wait: {operation: 'io.read'}}
      }}},
    ]})
  t.after(() => runtime.close())

  // 1. Unknown property in wait.access reports allowed schema fields without leaking the caller's key, and logs structured InvalidCallInput + Berry stack.
  const bad = (await runtime.start('bad-access', null, {permissions: ['bad-access', 'leaf'], deadline: 5000})).attachment!
  const badDone = await bad.done
  assert.equal(badDone.thread.call.outcome?.status, 'failed')
  const errorText = String((badDone.thread.call.outcome?.value as {error?: string})?.error)
  assert.match(errorText, /Invalid call input \(access\): data must NOT have additional properties \(allowed:.*"fork".*\)/)
  assert.ok(!errorText.includes('unknownSecretKey'), 'Unknown caller keys must never leak in schema diagnostics')
  const failedRecord = records.find(r => r.name === 'call.failed' && r.attributes.rootId === bad.view.id)
  assert.ok(failedRecord)
  assert.equal(failedRecord.attributes.errorType, 'InvalidCallInput')
  assert.equal(failedRecord.attributes.reason, 'INVALID_CALL_INPUT')
  assert.match(String(failedRecord.attributes['exception.stacktrace']), /berry:runtime\/control\/call\/child-access\.ts:/)

  // 2. Clean cancellation via stop() emits no spurious error call.failed record.
  const waiting = (await runtime.start('waiter', null, {permissions: ['waiter'], deadline: 5000})).attachment!
  await waiting.stop()
  const cancelledDone = await waiting.done
  assert.equal(cancelledDone.thread.call.outcome?.status, 'cancelled')
  assert.equal(records.filter(r => r.name === 'call.failed' && r.attributes.rootId === waiting.view.id).length, 0)
})

test('kernel session_stop, session_delete, and session_send enforce creator vs manageSessions authority', {timeout: 10000}, async t => {
  const {mkdtempDisposable} = await import('node:fs/promises')
  const {tmpdir} = await import('node:os')
  const {join} = await import('node:path')
  const {SQLiteStore} = await import('../adapters/storage/sqlite.ts')
  const {History} = await import('./history/history.ts')
  await using dir = await mkdtempDisposable(join(tmpdir(), 'berry-session-api-'))
  const storeOpts = {entries: 128, valueBytes: 65536, pending: 16, timeoutMs: 5000} as const
  const store = await SQLiteStore.open(join(dir.path, 'runtime.sqlite'), storeOpts)
  t.after(() => store.close())
  const clock = manualClock()
  const history = new History('session-api', store, storeOpts)
  const runtime = assembleControl({id: 'session-api', identify: randomUUID, clock, history,
    limits: {receipts: 64, sessions: 8, calls: 20, dispatches: 16, cleanupMs: 500, valueBytes: 8192, io: {messages: 8, bytes: 4096}},
    bindings: [
      {id: 'echo', body: null, imports: {io_read: 'io_read'}, executor: {async execute(ctx) {
        const msg = await ctx.io.read()
        return {status: 'completed', value: msg.done ? 'eof' : msg.value}
      }}},
      {id: 'mgr', body: null, imports: {mgr: 'mgr', session_stop: 'session_stop', session_delete: 'session_delete', session_send: 'session_send', session_start: 'session_start', echo: 'echo', io_read: 'io_read'},
        executor: {async execute(ctx) {
          const {op, target, value} = ctx.input as {op: string; target?: string; value?: Value}
          if (op === 'send') return (await ctx.call('session_send', {sessionId: target!, value: value!})).wait()
          if (op === 'stop') return (await ctx.call('session_stop', {sessionId: target!})).wait()
          if (op === 'delete') return (await ctx.call('session_delete', {sessionId: target!})).wait()
          if (op === 'delete-self') return (await ctx.call('session_delete', {sessionId: ctx.sessionId})).wait()
          if (op === 'spawn-delete') {
            const started = await invoke(ctx, 'session_start', {binding: 'mgr', input: {op: 'delete', target: target ?? ''}, calls: 4, permissions: ['mgr', 'session_delete'], persist: true}) as {sessionId: string}
            return {status: 'completed', value: started.sessionId}
          }
          throw new Error('Unknown op')
        }}},
    ]})
  t.after(() => runtime.close())
  const perms = ['mgr', 'echo', 'io_read', 'session_stop', 'session_delete', 'session_send', 'session_start']

  // Operator client (deleteSessions: true -> manageSessions: true) vs restricted client (no deleteSessions).
  const operator = runtime.connect({scope: 'op', entries: ['mgr', 'echo'], permissions: perms, deadline: 5000, deleteSessions: true})
  const restricted = runtime.connect({scope: 'op', entries: ['mgr', 'echo'], permissions: perms, deadline: 5000})

  // 1. Operator-admitted session can send input to a sibling session, then delete it after completion.
  const target = await operator.startSession({binding: 'echo', input: null, requestId: 'target-1', persist: true}, t.signal, {attach: true})
  const sent = await operator.startSession({binding: 'mgr', input: {op: 'send', target: target.sessionId, value: 'hello-sibling'}, requestId: 'op-send'}, t.signal, {attach: true})
  assert.equal((await sent.attachment!.done).thread.call.outcome?.status, 'completed')
  assert.equal((await target.attachment!.done).thread.call.outcome?.value, 'hello-sibling')

  // 2. Restricted client (without deleteSessions) CANNOT delete or stop a sibling session.
  const deniedDel = await restricted.startSession({binding: 'mgr', input: {op: 'delete', target: target.sessionId}, requestId: 'restricted-del'}, t.signal, {attach: true})
  assert.match(JSON.stringify((await deniedDel.attachment!.done).thread.call.outcome), /outside the calling routine/)

  // 3. A child session spawned via session_start does NOT inherit manageSessions from an operator parent.
  const spawned = await operator.startSession({binding: 'mgr', input: {op: 'spawn-delete', target: target.sessionId}, requestId: 'op-spawn'}, t.signal, {attach: true})
  const spawnedOut = (await spawned.attachment!.done).thread.call.outcome
  assert.equal(spawnedOut?.status, 'completed', JSON.stringify(spawnedOut))
  const childId = spawnedOut.value as string
  await t.waitFor(async () => assert.ok((await runtime.read(childId, t.signal)).call.outcome), {timeout: 3000})
  const childView = await runtime.read(childId, t.signal)
  assert.match(JSON.stringify(childView.call.outcome), /outside the calling routine/)

  // 4. Operator-admitted session refuses self-delete, and succeeds deleting sibling persisted session.
  const selfDel = await operator.startSession({binding: 'mgr', input: {op: 'delete-self'}, requestId: 'self-del-check'}, t.signal, {attach: true})
  assert.match(JSON.stringify((await selfDel.attachment!.done).thread.call.outcome), /cannot delete itself/)
  const del = await operator.startSession({binding: 'mgr', input: {op: 'delete', target: target.sessionId}, requestId: 'op-del'}, t.signal, {attach: true})
  assert.equal((await del.attachment!.done).thread.call.outcome?.status, 'completed')
  assert.ok(!(await operator.listSessions({}, t.signal)).items.some(row => row.id === target.sessionId))
})

test('session_wait, structured refusal reasons, and typed history entry filtering work as kernel atoms', {timeout: 10000}, async t => {
  const {mkdtempDisposable} = await import('node:fs/promises')
  const {tmpdir} = await import('node:os')
  const {join} = await import('node:path')
  const {SQLiteStore} = await import('../adapters/storage/sqlite.ts')
  const {History} = await import('./history/history.ts')
  await using dir = await mkdtempDisposable(join(tmpdir(), 'berry-kernel-atoms-'))
  const storeOpts = {entries: 128, valueBytes: 65536, pending: 16, timeoutMs: 5000} as const
  const store = await SQLiteStore.open(join(dir.path, 'runtime.sqlite'), storeOpts)
  t.after(() => store.close())
  const clock = manualClock()
  const history = new History('kernel-atoms', store, storeOpts)
  const runtime = assembleControl({id: 'kernel-atoms', identify: randomUUID, clock, history,
    limits: {receipts: 64, sessions: 8, calls: 20, dispatches: 16, cleanupMs: 500, valueBytes: 8192, io: {messages: 8, bytes: 4096}},
    bindings: [
      {id: 'chat', body: null, imports: {io_read: 'io_read', io_write: 'io_write'}, executor: {async execute(ctx) {
        if (ctx.input === 'multi') {
          if (!ctx.continuation) {
            await ctx.io.write('turn1:ready')
            return {continuation: {position: 'wait', state: null}, wait: {operation: 'io.read'}}
          }
          return {status: 'completed', value: 'resumed'}
        }
        const msg = await ctx.io.read()
        if (msg.done) return {status: 'completed', value: 'done'}
        await ctx.io.write('reply:' + String(msg.value))
        return {status: 'completed', value: 'ok'}
      }}},
      {id: 'observer', body: null, imports: {session_wait: 'session_wait', session_read: 'session_read', session_delete: 'session_delete'},
        executor: {async execute(ctx) {
          const {op, target, afterRevision, until} = ctx.input as {op: string; target: string; afterRevision?: number; until?: 'terminal' | 'settled'}
          if (op === 'wait') return (await ctx.call('session_wait', {sessionId: target, ...(afterRevision !== undefined && {afterRevision}), ...(until && {until})})).wait()
          if (op === 'read') return (await ctx.call('session_read', {sessionId: target})).wait()
          if (op === 'delete') return (await ctx.call('session_delete', {sessionId: target})).wait()
          throw new Error('Unknown op')
        }}},
    ]})
  t.after(() => runtime.close())
  const perms = ['chat', 'observer', 'io_read', 'io_write', 'session_wait', 'session_read', 'session_delete']
  const client = runtime.connect({scope: 'op', entries: ['chat', 'observer'], permissions: perms, deadline: 5000, deleteSessions: true})

  // 1. Structured refusal reason on missing session (no English regex needed).
  const missing = await client.startSession({binding: 'observer', input: {op: 'read', target: 'sha256:' + '0'.repeat(64)}, requestId: 'ref-missing'}, t.signal, {attach: true})
  const missingOut = (await missing.attachment!.done).thread.call.outcome
  assert.equal(missingOut?.status, 'failed')
  assert.equal((missingOut?.value as {reason?: string})?.reason, 'SESSION_NOT_FOUND')

  // 2. session_wait reacts immediately when the target session completes (zero polling).
  const target = await client.startSession({binding: 'chat', input: null, requestId: 'chat-1', persist: true}, t.signal, {attach: true})
  const waiter = await client.startSession({binding: 'observer', input: {op: 'wait', target: target.sessionId}, requestId: 'wait-1'}, t.signal, {attach: true})
  await client.writeSessionInput(target.sessionId, {value: 'ping', requestId: 'in-1'})
  const waitOut = (await waiter.attachment!.done).thread.call.outcome
  assert.equal(waitOut?.status, 'completed')
  assert.equal((waitOut?.value as {status: string; outcome: {status: string; value: string}})?.status, 'completed')
  assert.deepEqual((waitOut?.value as {outcome: unknown})?.outcome, {status: 'completed', value: 'ok'})

  // 3. session_wait with until: 'settled' wakes in one call when an interactive session finishes a turn and enters waiting-for-input.
  const multi = await client.startSession({binding: 'chat', input: 'multi', requestId: 'chat-multi', persist: true}, t.signal, {attach: true})
  const settledWait = await client.startSession({binding: 'observer', input: {op: 'wait', target: multi.sessionId, until: 'settled'}, requestId: 'wait-settled'}, t.signal, {attach: true})
  const settledOut = (await settledWait.attachment!.done).thread.call.outcome
  assert.equal(settledOut?.status, 'completed')
  assert.equal((settledOut?.value as {status: string; outcome: unknown})?.status, 'waiting-for-input')
  assert.equal((settledOut?.value as {outcome: unknown})?.outcome, null)
  await client.stopSession(multi.sessionId)

  // 4. history.readEntries with types filter returns ONLY requested entry types.
  const ioOnly = await client.history.readEntries(target.sessionId, {limit: 20, types: ['io.input', 'io.output']}, t.signal)
  assert.ok(ioOnly.entries.length >= 2)
  assert.ok(ioOnly.entries.every(e => e.type === 'io.input' || e.type === 'io.output'))
  const proposals = await HistorySnapshot.open(client.history, {sessionId: target.sessionId, types: ['model.proposal'], limit: 1}, t.signal)
  for await (const page of proposals) assert.deepEqual(page.entries, [], 'excluded port writes never consume the result limit')
})

test('session_rename persists session titles and enforces caller scope', {timeout: 10000}, async t => {
  const {mkdtempDisposable} = await import('node:fs/promises')
  const {tmpdir} = await import('node:os')
  const {join} = await import('node:path')
  const {SQLiteStore} = await import('../adapters/storage/sqlite.ts')
  const {History} = await import('./history/history.ts')
  await using dir = await mkdtempDisposable(join(tmpdir(), 'berry-session-rename-'))
  const storeOpts = {entries: 128, valueBytes: 65536, pending: 16, timeoutMs: 5000} as const
  const store = await SQLiteStore.open(join(dir.path, 'runtime.sqlite'), storeOpts)
  t.after(() => store.close())
  const clock = manualClock()
  const history = new History('session-rename', store, storeOpts)
  const runtime = assembleControl({id: 'session-rename', identify: randomUUID, clock, history,
    limits: {receipts: 64, sessions: 8, calls: 20, dispatches: 16, cleanupMs: 500, valueBytes: 8192, io: {messages: 8, bytes: 4096}},
    bindings: [
      {id: 'renamer', body: null, imports: {session_rename: 'session_rename'}, executor: {async execute(ctx) {
        const {target, ...rename} = ctx.input as {target?: string; title: string; expected?: string | null}
        return (await ctx.call('session_rename', {sessionId: target ?? ctx.sessionId, ...rename})).wait()
      }}},
    ]})
  t.after(() => runtime.close())
  const perms = ['renamer', 'session_rename']
  const op = runtime.connect({scope: 'op', entries: ['renamer'], permissions: perms, deadline: 5000, deleteSessions: true})
  const restricted = runtime.connect({scope: 'op', entries: ['renamer'], permissions: perms, deadline: 5000})

  // 1. A session can rename itself and the title persists in SQLite.
  const self = await op.startSession({binding: 'renamer', input: {title: 'Self title', expected: null}, requestId: 'r1', persist: true}, t.signal, {attach: true})
  assert.deepEqual((await self.attachment!.done).thread.call.outcome, {status: 'completed', value: {title: 'Self title'}})
  assert.equal((await op.readSession(self.sessionId)).title, 'Self title')

  // 2. An operator session with manageSessions can rename a sibling session.
  const sibling = await op.startSession({binding: 'renamer', input: {target: self.sessionId, title: 'Updated title', expected: 'Self\n  title'}, requestId: 'r2'}, t.signal, {attach: true})
  assert.deepEqual((await sibling.attachment!.done).thread.call.outcome, {status: 'completed', value: {title: 'Updated title'}})
  assert.equal((await op.readSession(self.sessionId)).title, 'Updated title')

  const stale = await op.startSession({binding: 'renamer', input: {target: self.sessionId, title: 'Late suggestion', expected: 'Self title'}, requestId: 'stale'}, t.signal, {attach: true})
  assert.equal((await stale.attachment!.done).thread.call.outcome?.status, 'failed')
  assert.equal((await op.readSession(self.sessionId)).title, 'Updated title')

  // 3. A restricted session without manageSessions can rename itself, NOT a sibling session.
  const foreign = await restricted.startSession({binding: 'renamer', input: {target: self.sessionId, title: 'Hijack'}, requestId: 'r3'}, t.signal, {attach: true})
  assert.equal((await foreign.attachment!.done).thread.call.outcome?.status, 'failed')
  assert.equal((await op.readSession(self.sessionId)).title, 'Updated title')
})

test('ephemeral streaming deduplicates against committed output, confines private children, and batches parallel admissions', {timeout: 10000}, async t => {
  const {mkdtempDisposable} = await import('node:fs/promises')
  const {tmpdir} = await import('node:os')
  const {join} = await import('node:path')
  const {SQLiteStore} = await import('../adapters/storage/sqlite.ts')
  const {History} = await import('./history/history.ts')
  await using dir = await mkdtempDisposable(join(tmpdir(), 'berry-stream-batch-'))
  const storeOpts = {entries: 128, valueBytes: 65536, pending: 16, timeoutMs: 5000} as const
  const store = await SQLiteStore.open(join(dir.path, 'runtime.sqlite'), storeOpts)
  t.after(() => store.close())
  const clock = manualClock()
  const history = new History('stream-batch', store, storeOpts)
  const draftSeen = Promise.withResolvers<void>()
  t.signal.addEventListener('abort', () => draftSeen.resolve(), {once: true})
  let firstStream: InvocationContext['stream']
  const runtime = assembleControl({id: 'stream-batch', identify: randomUUID, clock, history,
    limits: {receipts: 64, sessions: 8, calls: 20, dispatches: 16, cleanupMs: 500, valueBytes: 8192, io: {messages: 16, bytes: 8192}},
    bindings: [
      {id: 'root', body: null, imports: {worker: 'worker', secret: 'secret', leaf: 'leaf'}, executor: {proposalsOnly: true, async execute(ctx) {
        if (!ctx.continuation) {
          return {continuation: {position: 'secret', state: null}, wait: {operation: 'call', binding: 'secret', input: null}}
        }
        if (ctx.continuation.position === 'secret') {
          return {continuation: {position: 'batch', state: null}, wait: {operation: 'call.batch', calls: [
            {binding: 'leaf', input: 'a'},
            {binding: 'leaf', input: 'b'},
            {binding: 'leaf', input: 'c'},
          ]}}
        }
        if (ctx.continuation.position === 'batch') {
          if (ctx.resumption?.operation !== 'call.batch') throw new Error('expected call.batch')
          return {continuation: {position: 'wait', state: ctx.resumption.ids},
            wait: {operation: 'call.wait', all: true, calls: ctx.resumption.ids.map(id => ({id}))}}
        }
        if (ctx.continuation.position === 'wait') {
          if (ctx.resumption?.operation !== 'call.wait') throw new Error('expected call.wait')
          const done = (ctx.continuation.state as string[]).map(id => ctx.completed(id, 'drained')?.value)
          assert.deepEqual(done, ['A', 'B', 'C'])
          return {continuation: {position: 'stream', state: done}, wait: {operation: 'call', binding: 'worker', input: done.join(','), io: {output: 'parent'}}}
        }
        return {status: 'completed', value: ctx.continuation.state}
      }}},
      {id: 'secret', body: null, imports: {}, executor: {async execute(ctx) {
        // Unforwarded child must never leak ephemeral stream text to the primary observer.
        ctx.stream?.('LEAKED')
        await ctx.io.write('private-port')
        return {status: 'completed', value: 'ok'}
      }}},
      {id: 'leaf', body: null, imports: {}, executor: {async execute(ctx) {
        return {status: 'completed', value: String(ctx.input).toUpperCase()}
      }}},
      {id: 'worker', body: null, imports: {}, executor: {async execute(ctx) {
        if (ctx.attempt === 1) {
          firstStream = ctx.stream
          ctx.stream?.('Draft')
          await draftSeen.promise
          return {retryAt: ctx.now, failure: 'busy'}
        }
        firstStream?.('STALE')
        const text = 'Final:' + String(ctx.input)
        for (const ch of text) ctx.stream?.(ch)
        await ctx.io.write(text)
        return {status: 'completed', value: text}
      }}},
    ]})
  t.after(() => runtime.close())
  const client = runtime.connect({scope: 'op', entries: ['root'], permissions: ['root', 'worker', 'secret', 'leaf'], deadline: 5000})
  const started = await client.startSession({binding: 'root', input: null, requestId: 'stream-1', persist: true}, t.signal)
  const liveText: string[] = []
  for await (const ev of await client.streamSessionEvents(started.sessionId, {}, t.signal)) {
    if (ev.type === 'output' && ev.value === 'Draft') draftSeen.resolve()
    if (ev.type === 'output' && typeof ev.value === 'string') liveText.push(ev.value)
    if (ev.type === 'outcome') break
  }
  const joined = liveText.join('')
  assert.ok(!joined.includes('LEAKED'), 'private child stream must not leak to primary output')
  assert.ok(!joined.includes('private-port'), 'private child port write must not leak to primary output')
  assert.equal(joined, 'DraftFinal:A,B,C', 'a discarded attempt must not duplicate or mask the accepted answer')

  // History contains only ONE committed io.output entry on primary (not per-character chunks)
  // and primaryPortsOnly excludes child port writes.
  const primaryOnly = await client.history.readEntries(started.sessionId, {types: ['io.output'], primaryPortsOnly: true, limit: 20}, t.signal)
  assert.equal(primaryOnly.entries.length, 1)
  assert.equal(primaryOnly.entries[0]!.content, 'Final:A,B,C')
  const allPorts = await client.history.readEntries(started.sessionId, {types: ['io.output'], limit: 20}, t.signal)
  assert.ok(allPorts.entries.length > 1)

  // Live entities hold ONE current row per Call (no historical frame_records bloat)
  // and events hold only semantic entries.
  const checkpoint = await history.checkpoint({kind: 'session', id: started.sessionId}, 'complete', 'call', t.signal)
  assert.equal(checkpoint.frames.length, 6)
  const evPage = await history.events({kind: 'session', id: started.sessionId}, {throughRevision: checkpoint.revision, descending: false, limit: 50}, t.signal)
  assert.ok(!evPage.events.some(ev => ev.kind === 'call.transition'))
})

test('live streamed output is never duplicated across interleaved concurrent activity, title outputs, or multi-chunk durable writes', {timeout: 10000}, async t => {
  const {mkdtempDisposable} = await import('node:fs/promises')
  const {tmpdir} = await import('node:os')
  const {join} = await import('node:path')
  const {SQLiteStore} = await import('../adapters/storage/sqlite.ts')
  const {History} = await import('./history/history.ts')
  await using directory = await mkdtempDisposable(join(tmpdir(), 'berry-stream-dedup-'))
  const storeOpts = {entries: 128, valueBytes: 65536, pending: 16, timeoutMs: 5000} as const
  const store = await SQLiteStore.open(join(directory.path, 'runtime.sqlite'), storeOpts)
  t.after(() => store.close())
  const history = new History('stream-dedup', store, storeOpts)
  const ready = Promise.withResolvers<void>(), resumed = Promise.withResolvers<void>(), observing = Promise.withResolvers<void>()
  const titleDone = Promise.withResolvers<void>()
  const streamedFirst = Promise.withResolvers<void>()
  const runtime = assembleControl({
    id: 'stream-dedup',
    identify: randomUUID,
    clock: manualClock(),
    history,
    limits: {receipts: 32, sessions: 4, calls: 16, dispatches: 8, cleanupMs: 500, valueBytes: 8192, io: {messages: 16, bytes: 8192}},
    bindings: [
      {id: 'root', body: null, imports: {streamer: 'streamer', title: 'title'}, executor: {proposalsOnly: true, async execute(ctx) {
        if (!ctx.continuation) {
          return {continuation: {position: 'start-title', state: null}, wait: {operation: 'call.start', binding: 'title', input: null}}
        }
        if (ctx.continuation.position === 'start-title') {
          const titleId = (ctx.resumption as {id: string}).id
          return {continuation: {position: 'start-stream', state: {titleId}},
            wait: {operation: 'call.start', binding: 'streamer', input: null}}
        }
        if (ctx.continuation.position === 'start-stream') {
          const {titleId} = ctx.continuation.state as {titleId: string}
          const streamId = (ctx.resumption as {id: string}).id
          return {continuation: {position: 'wait', state: {titleId, streamId}},
            wait: {operation: 'call.wait', calls: [{id: titleId}, {id: streamId, output: true}]}}
        }
        if (ctx.continuation.position === 'wait') {
          const {titleId, streamId} = ctx.continuation.state as {titleId: string | null; streamId: string | null}
          const res = ctx.resumption as {id: string}
          if (res.id === titleId) {
            return {continuation: {position: 'after-title', state: {titleId: null, streamId}},
              wait: {operation: 'io.write', value: {event: 'title', title: 'Concurrent Title'}}}
          }
          return {continuation: {position: 'end-turn', state: null},
            wait: {operation: 'io.write', value: {event: 'turn', phase: 'end'}}}
        }
        if (ctx.continuation.position === 'after-title') {
          titleDone.resolve()
          const {streamId} = ctx.continuation.state as {streamId: string}
          return {continuation: {position: 'wait', state: {titleId: null, streamId}},
            wait: {operation: 'call.wait', calls: [{id: streamId, output: true}]}}
        }
        return {status: 'completed', value: 'done'}
      }}},
      {id: 'title', body: null, imports: {}, executor: {async execute() {
        await streamedFirst.promise
        return {status: 'completed', value: 'Concurrent Title'}
      }}},
      {id: 'streamer', body: null, imports: {}, executor: {async execute(ctx) {
        await ctx.io.write({event: 'ready'})
        await ready.promise
        ctx.stream?.('First ')
        await titleDone.promise
        // The title won the wait. This fragment has no route to the primary port.
        ctx.stream?.('middle ')
        await ctx.io.write({event: 'resumed'})
        await resumed.promise
        ctx.progress?.({phase: 'generating'})
        await observing.promise
        ctx.stream?.('last.')
        await ctx.io.write('First middle last.')
        await ctx.io.write(' Done.')
        return {status: 'completed', value: null}
      }}},
    ],
  })
  t.after(() => runtime.close())
  const client = runtime.connect({scope: 'op', entries: ['root'], permissions: ['root', 'streamer', 'title'], deadline: 5000})
  const started = await client.startSession({binding: 'root', input: null, requestId: 'dedup-1', persist: true}, t.signal)
  const strings: string[] = []
  for await (const ev of await client.streamSessionEvents(started.sessionId, {}, t.signal)) {
    if (ev.type === 'outcome') break
    if (ev.type === 'progress') observing.resolve()
    if (ev.type !== 'output') continue
    if (typeof ev.value === 'string') {
      strings.push(ev.value)
      streamedFirst.resolve()
    } else {
      const {event} = ev.value as {event: string}
      if (event === 'ready') ready.resolve()
      if (event === 'resumed') resumed.resolve()
    }
  }
  assert.equal(strings.join(''), 'First middle last. Done.')
})

test('input interrupting inference carries a newly settled tool once without waiting for other work', {timeout: 5000}, async t => {
  const {createGenerationExecutor} = await import('./routines/generation.ts')
  const {generation} = await import('./models/generation.ts')
  const started = Promise.withResolvers<string>(), steering = Promise.withResolvers<string>()
  const first = Promise.withResolvers<void>(), last = Promise.withResolvers<void>()
  const requests: GenerationInput[] = []
  const runtime = assembleControl({id: 'steer', identify: randomUUID, clock: manualClock(),
    limits: {receipts: 16, sessions: 1, calls: 16, dispatches: 6, cleanupMs: 100, valueBytes: 32768, io: {messages: 4, bytes: 4096}},
    bindings: [
      {id: 'work', body: {tools: ['tool']}, imports: {tool: 'tool', __model__: 'model'},
        executor: createGenerationExecutor({instructions: 'Inspect', interactive: false, stream: false})},
      {id: 'tool', body: null, input: {type: 'object'}, executor: {async execute(ctx) {
        const {id} = ctx.input as {id: string}
        if (id === 'first') started.resolve(ctx.id)
        await (id === 'first' ? first : last).promise
        return {status: 'completed', value: id}
      }}},
      {id: 'model', body: null, ...generation, executor: {async execute(ctx) {
        requests.push(ctx.input as GenerationInput)
        const calls = requests.length === 1 ? ['first', 'last'].map(id => ({id, binding: 'tool', input: {id}})) : []
        if (requests.length === 2) {
          steering.resolve(ctx.id)
          await new Promise<void>(resolve => ctx.signal.addEventListener('abort', () => resolve(), {once: true}))
          ctx.signal.throwIfAborted()
        }
        if (requests.length === 3) last.resolve()
        return {status: 'completed', value: {content: '', calls, state: null, usage: null}}
      }}},
    ]})
  t.after(() => runtime.close())
  const session = (await runtime.start('work', 'start', {permissions: ['work', 'tool', 'model'], deadline: 100000})).attachment!
  const id = await started.promise
  await session.send('update', 'one')
  const superseded = await steering.promise
  first.resolve()
  await t.waitFor(() => assert.ok(session.readCall(id).outcome))
  await session.send('update again', 'two')
  assert.equal((await session.done).thread.call.outcome?.status, 'completed')
  assert.deepEqual(requests[2]!.userInput, ['update', 'update again'])
  assert.equal(session.readCall(superseded).outcome?.status, 'cancelled')
  assert.deepEqual(requests.map(r => r.notifications.map(n => n.outcome.value)), [[], [], [], ['last']])
  assert.deepEqual(requests[2]!.turns[0]!.results.map(r => r.outcome?.value), ['first', undefined])
})

test('a truncated summary and streamed reply resume after the last accepted tool effect', async t => {
  const {createGenerationExecutor} = await import('./routines/generation.ts')
  const {generation} = await import('./models/generation.ts')
  const {turnNotice} = await import('./models/turn-observation.ts')
  const requests: GenerationInput[] = []
  const cutoff = {status: 'failed', value: {error: 'output_length_exceeded'}} as const
  const handoff = {goal: 'Edit', decisions: [], open: [], rejected: [], next: 'Verify'}
  let edits = 0
  const runtime = assembleControl({id: 'limit', identify: randomUUID, clock: manualClock(),
    limits: {receipts: 16, sessions: 1, calls: 16, dispatches: 2, cleanupMs: 100, valueBytes: 32768, io: {messages: 4, bytes: 4096}},
    bindings: [
      {id: 'work', body: {tools: ['edit']}, imports: {edit: 'edit', __model__: 'model'},
        executor: createGenerationExecutor({instructions: 'Edit once', interactive: false, stream: true})},
      {id: 'edit', body: null, input: {type: 'object'}, executor: {async execute() {
        return {status: 'completed', value: ++edits}
      }}},
      {id: 'model', body: null, ...generation, executor: {async execute(ctx) {
        requests.push(ctx.input as GenerationInput)
        switch (requests.length) {
          case 1: return {status: 'completed', value: {content: '', calls: [{id: 'e', binding: 'edit', input: {}}], state: null, usage: null}}
          case 2: return cutoff
          case 3: return {status: 'failed', value: {error: 'context_length_exceeded'}}
          case 4: return cutoff
          case 5: return {status: 'completed', value: {content: handoff, calls: [], state: null, usage: null}}
          case 6: return {status: 'completed', value: {content: 'done', calls: [], state: null, usage: null}}
          default: throw new Error('Unexpected generation')
        }
      }}},
    ]})
  t.after(() => runtime.close())
  const session = await runtime.start('work', 'start', {permissions: ['work', 'edit', 'model'], deadline: 100000})
  assert.deepEqual((await session.attachment!.done).thread.call.outcome, {status: 'completed', value: 'done'})
  assert.equal(edits, 1)
  const [, , corrected, first, retry, resumed] = requests
  assert.equal(JSON.parse(turnNotice(corrected!)!).previousResponse, 'output_length_exceeded')
  assert.equal(first!.correction, undefined)
  assert.deepEqual(retry!.input, first!.input)
  assert.deepEqual(retry!.tools, [])
  assert.equal(JSON.parse(turnNotice(retry!)!).previousResponse, 'output_length_exceeded')
  assert.equal(retry!.config.max_output_tokens, undefined, 'The model supplies its own default on retry')
  assert.deepEqual(resumed!.epoch?.handoff, handoff)
  assert.deepEqual(resumed!.correction, corrected!.correction)
  assert.equal(resumed!.stream, true)
  assert.deepEqual(resumed!.tools.map(tool => tool.id), ['edit'])
})

test('byte recovery requires a smaller request and never replays an accepted effect', async t => {
  const {createGenerationExecutor} = await import('./routines/generation.ts')
  const {generation} = await import('./models/generation.ts')
  const refusal = {error: 'request_bytes_exceeded', limitBytes: 1024, requestBytes: 1500, message: 'Request is too large.'}
  const handoff = {goal: 'Inspect', decisions: [], open: [], rejected: [], next: 'Report'}
  for (const mode of ['fixed', 'unchanged', 'remote', 'recovered', 'smaller']) {
    let summaries = 0, effects = 0, refusals = 0
    const runtime = assembleControl({id: 'pressure', identify: randomUUID, clock: manualClock(),
      limits: {receipts: 32, sessions: 1, calls: 32, dispatches: 2, cleanupMs: 100, valueBytes: 32768, io: {messages: 4, bytes: 4096}},
      bindings: [
        {id: 'work', body: {tools: ['step']}, imports: {step: 'step', __model__: 'model'},
          executor: createGenerationExecutor({instructions: 'Inspect', interactive: false, stream: false})},
        {id: 'step', body: null, input: {type: 'object'}, executor: {async execute() {
          return {status: 'completed', value: ++effects}
        }}},
        {id: 'model', body: null, ...generation, executor: {async execute(ctx) {
          const input = ctx.input as GenerationInput
          const base = {calls: [], state: null, usage: null}
          if (!input.tools.length) {
            summaries++
            return {status: 'completed', value: {...base, content: handoff}}
          }
          if (effects < 6) return {status: 'completed', value: {...base, content: '',
            calls: [{id: 'step-' + effects, binding: 'step', input: {}}]}}
          if (mode === 'recovered' && input.epoch || mode === 'smaller' && summaries === 2)
            return {status: 'completed', value: {...base, content: String(input.turns.at(-1)?.results[0]?.outcome?.value)}}
          refusals++
          return {status: 'failed', value: mode === 'remote' ? {error: refusal.error, status: 413}
            : {...refusal, ...(mode === 'fixed' && {fixedBytes: 1200}), ...(mode === 'smaller' && input.epoch && {requestBytes: 1200})}}
        }}},
      ]})
    t.after(() => runtime.close())
    const access = {scope: 'operator', permissions: ['work', 'model', 'step'], deadline: 100000}
    const run = await runtime.start('work', 'go', access)
    const client = runtime.connect({...access, entries: ['work']})
    const notices = []
    for await (const event of await client.streamSessionEvents(run.sessionId, {}, t.signal, run.attachment)) {
      if (event.type === 'progress') notices.push(event.value.detail)
    }
    const result = (await run.attachment!.done).thread.call.outcome!
    assert.equal(effects, 6)
    assert.equal(summaries, mode === 'fixed' ? 0 : mode === 'smaller' ? 2 : 1, mode)
    if (mode === 'fixed') assert.deepEqual(notices, [])
    if (mode === 'recovered') assert.deepEqual(notices, ['Request 1500 / 1024 bytes · summarizing 4 of 6 turns'])
    assert.equal(refusals, mode === 'fixed' || mode === 'recovered' ? 1 : 2, mode)
    if (mode === 'recovered' || mode === 'smaller') assert.deepEqual(result, {status: 'completed', value: '6'})
    else {
      assert.partialDeepStrictEqual(result, {status: 'failed', value: {error: refusal.error}})
      if (mode !== 'fixed') assert.match(String((result.value as {message: string}).message), /recovery/i)
    }
  }
})

test('failed admission keeps a compacted receipt for exact forks without granting it to portable forks', async t => {
  const {createGenerationExecutor} = await import('./routines/generation.ts')
  const {generation} = await import('./models/generation.ts')
  const runtime = assembleControl({id: 'receipts', identify: randomUUID, clock: manualClock(),
    limits: {receipts: 32, sessions: 1, calls: 32, dispatches: 2, cleanupMs: 100, valueBytes: 32768, io: {messages: 4, bytes: 4096}},
    bindings: [
      {id: 'root', body: null, imports: {chat: 'chat'}, executor: {async execute(ctx) {
        const first = await ctx.call('chat', 'original')
        assert.equal((await first.wait()).status, 'failed')
        const observations = []
        for (const mode of ['exact', 'portable'] as const) {
          const via = await ctx.call('chat', 'next', {fork: {call: first.id, mode}})
          await via.wait()
          observations.push(await (await ctx.call('chat', 'verify', {fork: {call: via.id}})).wait())
        }
        return {status: 'completed', value: observations}
      }}},
      {id: 'chat', body: {tools: ['context_read']}, imports: {context_read: 'context_read', __model__: 'model'},
        executor: createGenerationExecutor({instructions: 'Inspect', interactive: false, stream: false})},
      {id: 'model', body: null, ...generation,
        // Reject the first request with the new epoch before model dispatch.
        input: {...generation.input, not: {required: ['epoch'], not: {required: ['userInput']}, properties: {turns: {maxItems: 0}}}},
        executor: {async execute(ctx) {
        const {turns, tools, epoch, userInput} = ctx.input as GenerationInput
        const base = {calls: [], state: null, usage: null}
        if (!tools.length) return {status: 'completed', value: {...base,
          content: {goal: 'verify', decisions: [], open: [], rejected: [], next: 'read'}}}
        const read = (input: Value) => ({id: 'read', binding: 'context_read', input})
        if (!epoch) return {status: 'completed', value: {...base, content: '', calls: [read({input: true})],
          inputCapacity: 1000, usage: {inputTokens: 990, totalTokens: 1000}}}
        const {call} = epoch.ledger[0] as {call: string}
        const calls = userInput?.includes('verify') ? [read({call})] : []
        return {status: 'completed', value: {...base, calls, content: turns.at(-1)?.results[0]?.outcome?.status ?? ''}}
      }}},
    ]})
  t.after(() => runtime.close())
  const access = {scope: 'op', permissions: ['root', 'chat', 'context_read', 'model'], deadline: 100000}
  const session = await runtime.start('root', null, access)
  const client = runtime.connect({...access, entries: ['root']})
  const summaries = []
  const progress = new Map<string, string | undefined>()
  for await (const event of await client.streamSessionEvents(session.sessionId, {}, t.signal, session.attachment)) {
    if (event.type === 'progress') progress.set(event.value.call, event.value.detail)
    if (event.type === 'activity' && event.value.name === 'compaction' && event.value.phase === 'started') {
      assert.equal(progress.get(event.value.parent!), 'Context window · summarizing 1 of 1 turns')
      summaries.push(event.value.input)
    }
  }
  assert.deepEqual((await session.attachment!.done).thread.call.outcome, {status: 'completed', value: [
    {status: 'completed', value: 'completed'}, {status: 'completed', value: 'failed'},
  ]})
  assert.deepEqual(summaries, [undefined], 'One visible compaction with no model prompt in the activity stream')
})

test('a fork keeps delayed results through the last settled turn and excludes work still in flight', async () => {
  const {createGenerationExecutor} = await import('./routines/generation.ts')
  const {Content} = await import('./memory/content.ts')
  const {Compaction} = await import('./context/compaction.ts')
  const {Context} = await import('./context/context.ts')
  const agent = createGenerationExecutor({instructions: 'Inspect', interactive: false, stream: false})
  const pending = (id: string) => ({id, notifications: [], results: [{id: id + '-tool', outcome: null}],
    response: {content: '', calls: [{id, binding: 'read', input: {}}], state: null, usage: null}})
  const closed = {id: 'reply', results: [], response: {content: 'ok', calls: [], state: null, usage: null},
    notifications: [{id: 'first-tool', outcome: {status: 'completed', value: 'ready'}}]}
  const turns = [pending('first'), closed]
  const snapshot = agent.snapshot!(new Content(null, 64), null, {position: 'batch',
    state: {turns: [...turns, {...pending('last'), userInput: ['during']}], notifications: [], userInput: ['after']}}, ['unread'])
  assert.deepEqual(snapshot, {input: null, turns, userInput: ['during', 'after', 'unread']})
  assert.throws(() => agent.fork!({exact: true, snapshot}, 1), /unfinished tool/)

  const content = {goal: 'read', decisions: [], open: [], rejected: [], next: 'reply'}
  const compact = (context: InstanceType<typeof Context>, source: string) => {
    const next = new Compaction(context, 'Inspect', null).resume({count: 1}, source,
      {status: 'completed', value: {content, calls: [], state: null, usage: null}})
    assert.ok(next instanceof Context)
    return next
  }
  const admission = compact(new Context(turns), 'admission')
  assert.deepEqual(admission.epoch?.ledger, [])
  const task = agent.snapshot!(new Content(null, 64), 'original', {position: 'generation',
    state: {turns: admission.turns, epoch: admission.epoch!, notifications: [], userInput: ['latest']}})
  const portable = agent.fork!({snapshot: task!, exact: false}).snapshot as GenerationInput
  assert.equal(portable.input, 'original')
  assert.equal(portable.turns[0]!.userInput, undefined)
  assert.deepEqual(portable.userInput, ['latest'])
  const done = compact(admission, 'notification')
  assert.deepEqual(done.epoch?.ledger, [{call: 'first-tool', binding: 'read', status: 'completed'}])
  const prefix = agent.snapshot!(new Content(null, 64), null, {position: 'generation',
    state: {turns: [], notifications: [], epoch: done.epoch!}})
  assert.ok(prefix)
  assert.equal(agent.forkResult!(agent.fork!({snapshot: prefix, exact: true}).snapshot, 'first-tool'), true)
})

test('projectResult enforces strict serialized byte limit and epoch Compaction enforces two-stage SOTA invariants', async () => {
  const {projectResult, contextPage} = await import('./context/page.ts')
  const {Compaction, effectiveWindow, measuredInputTokens} = await import('./context/compaction.ts')
  const {Context} = await import('./context/context.ts')
  const {compactionConfig, runtimeDefaults} = await import('./config.ts')
  const {epochEvidence} = await import('./models/epoch.ts')
  const {encode} = await import('./memory/value.ts')

  const big = {content: Array.from({length: 400}, (_, i) => `line-${i}: "quoted\\value"\n`).join('')}
  const limit = 4096
  const projected = projectResult('sha256:abcd/call/99', {status: 'completed', value: big}, limit)
  assert.equal(projected.partial, true)
  assert.ok(Buffer.byteLength(encode(projected.value)) <= limit, 'Serialized projected value must respect limit')

  const full = '🌍'.repeat(256 * 1024)
  const bytes = runtimeDefaults.compaction.resultBytes
  assert.equal(projectResult('call', {status: 'completed', value: full}, bytes).value, full)
  const original = full + '!'
  const partial = projectResult('call', {status: 'completed', value: original}, bytes)
  assert.equal(partial.partial, true)
  const {preview, next} = partial.value as {preview: string; next: number}
  assert.equal(preview + contextPage(original, {offset: next}).text, original)
  const page = contextPage(original, {})
  assert.equal(page.next, 1024 * 1024)
  const shown = projectResult('page', {status: 'completed', value: page}, bytes, 'page').value as typeof page
  assert.ok(Buffer.byteLength(encode(shown)) <= bytes)
  assert.ok(shown.next !== null && shown.next > bytes - 128, 'Page metadata must not cut a full window in half')
  assert.equal(shown.text + contextPage(original, {offset: shown.next}).text, original)

  // Config invariants: full model window by default (maxTokens: null), reject invalid ordering.
  assert.equal(runtimeDefaults.compaction.maxTokens, null)
  assert.equal(effectiveWindow(1_045_904, runtimeDefaults.compaction), 1_045_904)
  assert.equal(effectiveWindow(1_045_904, compactionConfig({maxTokens: 320_000})), 320_000)
  assert.equal(effectiveWindow(undefined, runtimeDefaults.compaction), 128_000)
  assert.throws(() => compactionConfig({pruneFraction: 0.9, compactFraction: 0.8}))
  assert.throws(() => compactionConfig({tailFraction: 0.85, compactFraction: 0.85}))

  // Ephemeral reasoning tokens in usage.totalTokens must NOT trigger false compaction on a 1M model.
  const reasoningTurn = {
    id: 'sha256:abcd/call/1',
    response: {content: 'answer', calls: [], state: null, inputCapacity: 1_045_904,
      usage: {inputTokens: 100_000, totalTokens: 960_000, cachedTokens: 90_000}},
    results: [],
    notifications: [],
  }
  const reasoningCtx = new Context([reasoningTurn])
  assert.ok((measuredInputTokens(reasoningCtx) ?? 0) < 110_000)
  assert.deepEqual(Compaction.plan(reasoningCtx, runtimeDefaults.compaction, undefined, true), {context: reasoningCtx})
  // Pure append-only and portable-only (no epoch) produce null wire evidence;
  // portable turns replay natively as structured conversation turns instead of JSON dumps.
  assert.equal(epochEvidence(reasoningCtx.epoch), null)
  const portableOnly = reasoningCtx.makePortable()
  assert.equal(portableOnly.epoch, undefined)
  assert.equal(portableOnly.portable, 1)
  assert.equal(epochEvidence(portableOnly.epoch), null)

  // Stage 1 (cache-aware batch prune): prunes bulky stale tool results outside tail when hysteresis passes (0 LLM calls).
  const bulkyPayload = 'x'.repeat(20_000)
  const makeTurn = (n: number, opts: {bulky?: boolean; userRule?: string; inputTokens?: number; capacity?: number} = {}) => ({
    id: `sha256:abcd/call/${n}`,
    response: {
      content: `step-${n}`,
      calls: [{id: `c${n}`, binding: 'workspace_read', input: {path: `src/file-${n}.ts`}}],
      state: null,
      ...(opts.capacity !== undefined && {inputCapacity: opts.capacity}),
      usage: {inputTokens: opts.inputTokens ?? 2000 * n, totalTokens: (opts.inputTokens ?? 2000 * n) + 500, cachedTokens: 0},
    },
    results: [{id: `sha256:abcd/tool/${n}`, outcome: {status: 'completed' as const, value: opts.bulky ? {text: bulkyPayload} : {ok: true}}}],
    notifications: [],
    ...(opts.userRule ? {userInput: [opts.userRule]} : {}),
  })

  const cfg20k = compactionConfig({pruneFraction: 0.65, compactFraction: 0.85, tailFraction: 0.25, maxTokens: 20_000})
  const smallHistoryCtx = new Context([
    makeTurn(1, {bulky: false, inputTokens: 4000, capacity: 20_000}),
    makeTurn(2, {bulky: false, inputTokens: 8000, capacity: 20_000}),
    makeTurn(3, {bulky: false, inputTokens: 12000, capacity: 20_000}),
    makeTurn(4, {bulky: false, inputTokens: 14000, capacity: 20_000}),
  ])
  // Above 65% (13K), but reclaimable volume < 20% (4K) -> hysteresis gate skips cache-breaking prune.
  assert.deepEqual(Compaction.plan(smallHistoryCtx, cfg20k, undefined, true), {context: smallHistoryCtx})

  // A local refusal can precede token pressure. Try Stage 1 even with one call left.
  const earlyOverflow = new Context([
    makeTurn(1), makeTurn(2, {bulky: true}), makeTurn(3), makeTurn(4, {inputTokens: 14000, capacity: 1_045_904}),
  ])
  for (const pressure of ['bytes', 'tokens'] as const) {
    const {context, cursor} = Compaction.plan(earlyOverflow, runtimeDefaults.compaction, pressure, false)
    assert.equal(cursor, undefined)
    assert.equal(context.portable, 4)
    assert.deepEqual(context.turns.slice(-2), earlyOverflow.turns.slice(-2))
    assert.equal(Compaction.plan(context, runtimeDefaults.compaction, pressure, true).cursor?.required, true)
  }

  const bulkyHistoryCtx = new Context([
    makeTurn(1, {bulky: true, userRule: 'Never delete migration files', inputTokens: 6000, capacity: 20_000}),
    makeTurn(2, {bulky: true, inputTokens: 11000, capacity: 20_000}),
    makeTurn(3, {bulky: false, inputTokens: 13000, capacity: 20_000}),
    makeTurn(4, {bulky: false, inputTokens: 14500, capacity: 20_000}),
  ])
  const pruned = Compaction.plan(bulkyHistoryCtx, cfg20k, undefined, true)
  assert.equal(pruned.cursor, undefined, 'Local pruning freed enough space to skip a model call')
  assert.equal(pruned.context.epoch, undefined)
  assert.equal(pruned.context.portable, 4)
  assert.equal((pruned.context.turns[0]!.results[0]!.outcome!.value as {pruned?: boolean}).pruned, true)
  assert.deepEqual(pruned.context.turns[0]!.userInput, ['Never delete migration files'], 'Prune must keep user directives intact')
  assert.deepEqual(pruned.context.turns[3]!.results[0]!.outcome!.value, {ok: true}, 'Prune must keep verbatim tail untouched')
  assert.equal((pruned.context.turns[1]!.results[0]!.outcome!.value as {pruned?: boolean}).pruned, true)

  // Stage 2 (anchored epoch transition): drops effort, caps max_output_tokens, preserves Layer 1 verbatim directives
  // and Layer 2a deterministic artifact ledger across cascading compactions with 0% constraint erosion.
  const directive = 'Preserve ' + '🌲'.repeat(8500) + ' and never delete files'
  const overflowCtx = new Context([
    makeTurn(1, {bulky: false, userRule: directive, inputTokens: 6000, capacity: 20_000}),
    makeTurn(2, {bulky: false, userRule: 'Always run unit tests before replying', inputTokens: 11000, capacity: 20_000}),
    makeTurn(3, {bulky: false, inputTokens: 15000, capacity: 20_000}),
    makeTurn(4, {bulky: false, inputTokens: 18500, capacity: 20_000}),
  ])
  const stage2 = new Compaction(overflowCtx, 'System prompt', 'Task input')
  const cursor1 = Compaction.plan(overflowCtx, cfg20k, undefined, true).cursor
  assert.ok(cursor1)
  const req1 = stage2.request(cursor1, {effort: 'xhigh', max_output_tokens: 16_384})
  assert.equal(req1.config.effort, undefined)
  assert.equal(req1.config.max_output_tokens, 4096)
  assert.equal(req1.output.type, 'object')

  const cutoff = {status: 'failed', value: {error: 'output_length_exceeded'}} as const
  assert.equal(stage2.resume(cursor1, 'optional', cutoff), overflowCtx)
  const mandatory = Compaction.plan(overflowCtx, cfg20k, 'tokens', true).cursor!
  const retry = stage2.resume(mandatory, 'truncated', cutoff)
  assert.ok('count' in retry)
  assert.equal(stage2.request(retry, {max_output_tokens: 512}).config.max_output_tokens, 512)
  assert.deepEqual(stage2.resume(retry, 'truncated-again', cutoff), cutoff)
  const invalid = {status: 'failed', value: {error: 'invalid_output_envelope', message: 'Return the result field.'}} as const
  const corrected = stage2.resume(mandatory, 'invalid', invalid)
  assert.deepEqual(corrected, {...mandatory, correction: invalid.value.message})
  assert.deepEqual(stage2.resume(corrected, 'invalid-again', invalid), invalid)
  const uncertain = {status: 'unknown', value: cutoff.value} as const
  assert.deepEqual(stage2.resume(mandatory, 'uncertain', uncertain), uncertain)

  const handoff1 = {
    goal: 'Refactor storage layer cleanly',
    decisions: [{decision: 'Use epoch projection', rationale: 'Preserves KV cache within an epoch'}],
    open: ['Run final verification'],
    rejected: ['Rolling observation masking'],
    next: 'Inspect test output',
  }
  const summary = (content: Value) => ({status: 'completed', value: {content, calls: [], state: null, usage: null}} as const)
  assert.equal(stage2.resume(cursor1, 'invalid', {status: 'completed', value: handoff1}), overflowCtx)
  assert.equal(stage2.resume(cursor1, 'invalid', summary(JSON.stringify(handoff1))), overflowCtx)
  const epoch1Ctx = stage2.resume(cursor1, 'sha256:abcd/compact/1', summary(handoff1))
  assert.ok(epoch1Ctx instanceof Context)
  assert.equal(epoch1Ctx.epoch?.epoch, 1)
  assert.deepEqual(epoch1Ctx.epoch?.directives, [directive])
  assert.deepEqual(epoch1Ctx.turns[0]?.userInput, ['Always run unit tests before replying'],
    'Directives inside the token-budgeted verbatim tail remain live until sliced into a later epoch')
  const first = {call: 'sha256:abcd/tool/1', binding: 'workspace_read', ref: 'path=src/file-1.ts', status: 'completed'}
  assert.deepEqual(epoch1Ctx.epoch?.ledger, [first])
  assert.deepEqual(epoch1Ctx.epoch?.handoff, handoff1)
  assert.ok(epoch1Ctx.turns.length >= 2, 'Verbatim tail keeps at least minTailTurns')
  assert.equal(epoch1Ctx.portable, epoch1Ctx.turns.length)
  assert.equal(Compaction.plan(epoch1Ctx, cfg20k, undefined, true).cursor, undefined,
    'Resuming before the first answer must not reuse the pre-compaction token count')
  assert.equal(Compaction.plan(epoch1Ctx, cfg20k, 'tokens', true).cursor?.required, true)

  // Cascading compaction (Epoch 2): Layer 1 directives and prior Layer 2a ledger entries survive verbatim.
  const epoch1Expanded = new Context([
    ...epoch1Ctx.turns,
    makeTurn(5, {bulky: false, userRule: 'Keep responses concise', inputTokens: 18500, capacity: 20_000}),
    makeTurn(6, {bulky: false, inputTokens: 19000, capacity: 20_000}),
  ], epoch1Ctx.epoch, epoch1Ctx.portable)
  const stage2b = new Compaction(epoch1Expanded, 'System prompt', 'Task input')
  const cursor2 = Compaction.plan(epoch1Expanded, cfg20k, undefined, true).cursor
  assert.ok(cursor2)
  const handoff2 = {...handoff1, next: 'Merge to main'}
  const epoch2Ctx = stage2b.resume(cursor2, 'sha256:abcd/compact/2', summary(handoff2))
  assert.ok(epoch2Ctx instanceof Context)

  // Multi-file freeform patches record crisp file trails in the artifact ledger.
  const {detectLoop} = await import('./models/turn.ts')
  const patchTurn = (n: number, status: 'completed' | 'failed', input: Value, value: Value) => ({
    id: `sha256:loop/gen/${n}`,
    notifications: [],
    response: {content: '', calls: [{id: `c${n}`, binding: 'files_edit', input}], state: null, usage: {inputTokens: 5000 * n, totalTokens: 5000 * n + 50}, inputCapacity: 20_000},
    results: [{id: `sha256:loop/tool/${n}`, outcome: {status, value}}],
  })
  const patchText = '*** Begin Patch\n*** Update File: src/a.ts sha256:' + '0'.repeat(64) + '\n@@\n-x\n+y\n*** Update File: src/b.ts sha256:' + '1'.repeat(64) + '\n@@\n-1\n+2\n*** End Patch'
  const patchCtx = new Context([
    patchTurn(1, 'completed', patchText, {files: [{path: 'src/a.ts'}, {path: 'src/b.ts'}]}),
    patchTurn(2, 'completed', 'other', {ok: true}),
    patchTurn(3, 'completed', 'other2', {ok: true}),
    patchTurn(4, 'completed', 'other3', {ok: true}),
  ])
  const patchEpoch = new Compaction(patchCtx, 'Sys', 'In').resume({count: 1, required: true}, 'sha256:loop/compact/1', summary(handoff1))
  assert.ok(patchEpoch instanceof Context)
  assert.deepEqual(patchEpoch.epoch?.ledger[0], {call: 'sha256:loop/tool/1', binding: 'files_edit', ref: 'files=src/a.ts, src/b.ts', status: 'completed'})

  // Loop guard triggers on >=2 consecutive identical failures or >=3 consecutive identical completed results, never on progress.
  assert.equal(detectLoop([patchTurn(1, 'failed', patchText, 'mismatch')]), undefined)
  assert.match(detectLoop([patchTurn(1, 'failed', patchText, 'mismatch'), patchTurn(2, 'failed', patchText, 'mismatch')])!, /failed with the same input in 2 consecutive turns/)
  assert.equal(detectLoop([patchTurn(1, 'failed', patchText, 'mismatch'), patchTurn(2, 'failed', 'fixed patch', 'mismatch')]), undefined)
  assert.equal(detectLoop([patchTurn(1, 'completed', {path: 'a.ts'}, {offset: 0}), patchTurn(2, 'completed', {path: 'a.ts'}, {offset: 0})]), undefined)
  assert.match(detectLoop([
    patchTurn(1, 'completed', {path: 'a.ts'}, {offset: 0}),
    patchTurn(2, 'completed', {path: 'a.ts'}, {offset: 0}),
    patchTurn(3, 'completed', {path: 'a.ts'}, {offset: 0}),
  ])!, /exact same result for identical inputs in 3 consecutive turns/)
  assert.equal(detectLoop([
    patchTurn(1, 'completed', {path: 'a.ts'}, {offset: 0}),
    patchTurn(2, 'completed', {path: 'a.ts'}, {offset: 100}),
    patchTurn(3, 'completed', {path: 'a.ts'}, {offset: 200}),
  ]), undefined)
  assert.equal(epoch2Ctx.epoch?.epoch, 2)
  assert.deepEqual(epoch2Ctx.epoch?.directives, [
    directive,
    'Always run unit tests before replying',
  ])
  assert.deepEqual(epoch2Ctx.epoch?.ledger, [first, {...first, call: 'sha256:abcd/tool/2', ref: 'path=src/file-2.ts'}])
  const wire = epochEvidence(epoch2Ctx.epoch) as Record<string, unknown>
  assert.deepEqual(wire.pinnedUserDirectives, epoch2Ctx.epoch?.directives)
  assert.deepEqual(wire.artifactLedger, epoch2Ctx.epoch?.ledger)
  assert.deepEqual(wire.handoff, handoff2)
  assert.equal('exchanges' in wire, false)
})

test('Executor.observation skips running barrier with definite failure, and call.batch(wait:all) joins atomically and wakes on input', async t => {
  const {mkdtempDisposable} = await import('node:fs/promises')
  const {tmpdir} = await import('node:os')
  const {join} = await import('node:path')
  const {SQLiteStore} = await import('../adapters/storage/sqlite.ts')
  const {History} = await import('./history/history.ts')
  await using dir = await mkdtempDisposable(join(tmpdir(), 'berry-obs-batch-'))
  const storeOpts = {entries: 128, valueBytes: 65536, pending: 16, timeoutMs: 5000} as const
  const store = await SQLiteStore.open(join(dir.path, 'history.sqlite'), storeOpts)
  t.after(() => store.close())
  const records: LogRecord[] = []
  const log = new Logger({level: 'debug', monotonic: () => performance.now(), timestamp: () => new Date().toISOString(),
    sink: {write(r) {records.push(r)}}})
  const history = new History('obs-batch', store, storeOpts, log)
  const releaseSlow = Promise.withResolvers<void>()
  const slowStarted = Promise.withResolvers<void>()
  const clock = manualClock()
  const runtime = assembleControl({
    id: 'obs-batch', identify: randomUUID, history, log, clock,
    limits: {sessions: 2, calls: 16, dispatches: 4, receipts: 16, cleanupMs: 1000, valueBytes: 8192, io: {messages: 4, bytes: 4096}},
    bindings: [
      {id: 'obs_ok', body: null, executor: {observation: true, async execute(ctx) {return {status: 'completed', value: {seen: ctx.input}}}}},
      {id: 'obs_fail', body: null, executor: {observation: true, async execute() {throw new Error('read boom')}}},
      {id: 'obs_effect', body: null, executor: {observation: true, async execute(ctx) {await ctx.timer.delay(1); return {status: 'completed', value: null}}}},
      {id: 'slow_bg', body: null, executor: {observation: true, async execute() {
        slowStarted.resolve()
        await releaseSlow.promise
        return {status: 'completed', value: 'done-bg'}
      }}},
      {id: 'runner', body: null, imports: {obs_ok: 'obs_ok', obs_fail: 'obs_fail', obs_effect: 'obs_effect', slow_bg: 'slow_bg'},
        executor: {proposalsOnly: true, async execute(ctx) {
          if (!ctx.continuation) {
            return {
              continuation: {position: 'joined', state: null},
              wait: {operation: 'call.batch', wait: 'all', interruptible: true, calls: [
                {binding: 'obs_ok', input: 1},
                {binding: 'obs_fail', input: 2},
                {binding: 'obs_effect', input: 3},
              ]},
            }
          }
          if (ctx.continuation.position === 'joined' && ctx.resumption?.operation === 'call.batch') {
            const outcomes = ctx.resumption.ids.map(id => ctx.completed(id, 'drained'))
            return {
              continuation: {position: 'interrupt-test', state: outcomes},
              wait: {operation: 'call.batch', wait: 'all', interruptible: true, calls: [{binding: 'slow_bg', input: null}]},
            }
          }
          if (ctx.continuation.position === 'interrupt-test' && ctx.resumption?.operation === 'call.batch') {
            const bgId = ctx.resumption.ids[0]!
            assert.equal(ctx.pendingInput, true, 'interruptible call.batch(wait:all) must wake when user input arrives')
            assert.equal(ctx.completed(bgId, 'settled'), null, 'background child keeps running after interruptible wakeup')
            return {continuation: {position: 'poll', state: {outcomes: ctx.continuation.state, bgId}}, wait: {operation: 'io.poll'}}
          }
          if (ctx.continuation.position === 'poll' && ctx.resumption?.operation === 'io.poll') {
            const {outcomes, bgId} = ctx.continuation.state as {outcomes: Value; bgId: string}
            releaseSlow.resolve()
            return {continuation: {position: 'finish', state: {outcomes, input: ctx.resumption.values}},
              wait: {operation: 'call.wait', calls: [{id: bgId}]}}
          }
          if (ctx.continuation.position === 'finish' && ctx.resumption?.operation === 'call.wait') {
            const {outcomes, input} = ctx.continuation.state as {outcomes: Value; input: Value}
            return {status: 'completed', value: {outcomes, input, bg: ctx.resumption.outcome}}
          }
          throw new Error('Unexpected state')
        }}},
    ],
  })
  t.after(() => runtime.close())
  const client = runtime.connect({scope: 'owner', entries: ['runner'], permissions: ['runner', 'obs_ok', 'obs_fail', 'obs_effect', 'slow_bg'], deadline: 5000})
  const started = await client.startSession({binding: 'runner', input: null, requestId: 'obs-batch-1', persist: true}, t.signal, {attach: true})
  await slowStarted.promise
  await client.writeSessionInput(started.sessionId, {value: 'wake up', requestId: 'req-wake'}, t.signal)
  const done = await started.attachment!.done
  const value = done.thread.call.outcome?.value as {outcomes: {status: string; value: Value}[]; input: Value[]; bg: {status: string; value: Value}}
  assert.equal(done.thread.call.outcome?.status, 'completed')
  assert.deepEqual(value.outcomes[0], {status: 'completed', value: {seen: 1}})
  assert.equal(value.outcomes[1]?.status, 'failed')
  assert.match(String((value.outcomes[1]?.value as {error: string}).error), /read boom/)
  assert.equal(value.outcomes[2]?.status, 'failed')
  assert.match(String((value.outcomes[2]?.value as {error: string}).error), /observation executor/)
  assert.deepEqual(value.input, ['wake up'])
  assert.deepEqual(value.bg, {status: 'completed', value: 'done-bg'})
  // Observation tools never commit phase:'running', and call.batch(wait:all) uses one suspension commit.
  const commits = records.filter(r => r.name === 'history.commit')
  assert.ok(commits.length <= 10, `Expected <= 10 commits with observation + coalescing + batch join, got ${commits.length}`)
})

test('background compaction overlaps active turns/tools, preserves delayed notifications and directives, joins on overflow, and isolates failures', {timeout: 15000}, async t => {
  const {createGenerationExecutor} = await import('./routines/generation.ts')
  const {compactionConfig} = await import('./config.ts')
  const {interrupted} = await import('../utils/promise.ts')
  const slowStarted = Promise.withResolvers<void>()
  const releaseSlow = Promise.withResolvers<void>()
  const bg1Started = Promise.withResolvers<void>()
  const releaseBg1 = Promise.withResolvers<void>()
  const bg1Done = Promise.withResolvers<void>()
  const bg2Started = Promise.withResolvers<void>()
  const releaseBg2 = Promise.withResolvers<void>()
  let workTurn = 0
  let compactAttempt = 0
  let overflowRetried = false
  const observedWork: {turn: number; epoch: number | undefined; turnCount: number; directives: readonly Value[]; notifications: number; lastTool: Value}[] = []
  const clock = manualClock()
  const runtime = assembleControl({
    id: 'bg-compact-work', identify: randomUUID, clock,
    limits: {
      sessions: 2, calls: 64, dispatches: 16, receipts: 16, cleanupMs: 1000, valueBytes: 65536,
      io: {messages: 8, bytes: 16384},
      compaction: compactionConfig({enabled: true, background: true, pruneFraction: 0.65, compactFraction: 0.8, tailFraction: 0, maxTokens: 10_000}),
    },
    bindings: [
      {id: 'agent', body: {tools: ['fast', 'slow']}, imports: {fast: 'fast', slow: 'slow', __model__: 'model'},
        executor: createGenerationExecutor({instructions: 'Work steadily', interactive: false, stream: false})},
      {id: 'fast', body: null, executor: {observation: true, async execute(ctx) {
        if (ctx.input === 7) {
          releaseBg1.resolve()
          await interrupted(bg1Done.promise, ctx.signal)
          // Allow the background Call to commit its outcome before Turn 8 drains it.
          await nextTurn(undefined, {signal: ctx.signal})
          await nextTurn(undefined, {signal: ctx.signal})
        }
        return {status: 'completed', value: {fast: ctx.input}}
      }}},
      {id: 'slow', body: null, executor: {observation: true, async execute(ctx) {
        slowStarted.resolve()
        await interrupted(releaseSlow.promise, ctx.signal)
        return {status: 'completed', value: 'slow-done'}
      }}},
      {id: 'model', body: null, ...generation, executor: {async execute(ctx) {
        const input = ctx.input as GenerationInput
        const base = {calls: [], state: null, inputCapacity: 10_000}
        if (!input.tools.length) {
          compactAttempt++
          const payload = input.input as {exchanges?: unknown[]}
          // Attempt 1: simulate input overflow on a 2-turn prefix so background halves count (2 -> 1) without blocking.
          if (compactAttempt === 1) {
            assert.equal(payload.exchanges?.length, 2)
            return {status: 'failed', value: {error: 'context_length_exceeded', message: 'prefix too big'}}
          }
          // Attempt 2: halved 1-turn Epoch 1 background compaction, gated by controlled promise so turns 5 & 6 run concurrently.
          if (compactAttempt === 2) {
            assert.equal(payload.exchanges?.length, 1)
            bg1Started.resolve()
            await interrupted(releaseBg1.promise, ctx.signal)
            bg1Done.resolve()
            return {status: 'completed', value: {...base, usage: {inputTokens: 1000, totalTokens: 1100},
              content: {goal: 'complete long work', decisions: [{decision: 'keep bg', rationale: 'zero stalls'}], open: ['finish'], rejected: [], next: 'continue'}}}
          }
          // Attempt 3: Epoch 2 background compaction, joined when a subsequent generation hits hard overflow.
          if (compactAttempt === 3) {
            bg2Started.resolve()
            await interrupted(releaseBg2.promise, ctx.signal)
            return {status: 'completed', value: {...base, usage: {inputTokens: 900, totalTokens: 1000},
              content: {goal: 'complete long work', decisions: [], open: [], rejected: [], next: 'after-overflow'}}}
          }
          // Attempt 4: provider failure — must never crash the running agent.
          if (compactAttempt === 4) {
            return {status: 'failed', value: {error: 'provider_error', message: 'transient 502'}}
          }
          // Attempt 5: malformed output — must never crash the running agent, and hits the 2-failure epoch cap.
          return {status: 'completed', value: {...base, usage: {inputTokens: 500, totalTokens: 550}, content: 'not-valid-handoff'}}
        }
        // Work turns
        workTurn++
        observedWork.push({
          turn: workTurn,
          epoch: input.epoch?.epoch,
          turnCount: input.turns.length,
          directives: input.epoch?.directives ?? [],
          notifications: input.notifications.length,
          lastTool: input.turns.at(-1)?.results[0]?.outcome?.value ?? null,
        })
        if (workTurn === 1) {
          // Open slow_tool so it stays pending across later turns and across the compaction cut.
          return {status: 'completed', value: {...base, content: '', calls: [{id: 's1', binding: 'slow', input: 'bg-op'}],
            usage: {inputTokens: 2000, totalTokens: 2100}}}
        }
        if (workTurn === 2) {
          return {status: 'completed', value: {...base, content: '', calls: [{id: 'f2', binding: 'fast', input: 2}],
            usage: {inputTokens: 4000, totalTokens: 4100}}}
        }
        if (workTurn === 3) {
          return {status: 'completed', value: {...base, content: '', calls: [{id: 'f3', binding: 'fast', input: 3}],
            usage: {inputTokens: 6000, totalTokens: 6100}}}
        }
        if (workTurn === 4) {
          // Crosses 80% of 10K with 4 turns -> cut = 2 -> attempt 1 overflows & halves to attempt 2 (cut = 1).
          return {status: 'completed', value: {...base, content: '', calls: [{id: 'f4', binding: 'fast', input: 4}],
            usage: {inputTokens: 8600, totalTokens: 8700}}}
        }
        if (workTurn === 5) {
          // Must run BEFORE releaseBg1 resolves (proving zero blocking while background compaction is in flight!).
          await interrupted(bg1Started.promise, ctx.signal)
          return {status: 'completed', value: {...base, content: '', calls: [{id: 'f5', binding: 'fast', input: 5}],
            usage: {inputTokens: 8800, totalTokens: 8900}}}
        }
        if (workTurn === 6) {
          // Complete the delayed slow_tool opened in Turn 1 while background compaction is STILL running!
          releaseSlow.resolve()
          return {status: 'completed', value: {...base, content: '', calls: [{id: 'f6', binding: 'fast', input: 6}],
            usage: {inputTokens: 9000, totalTokens: 9100}}}
        }
        if (workTurn === 7) {
          return {status: 'completed', value: {...base, content: '', calls: [{id: 'f7', binding: 'fast', input: 7}],
            usage: {inputTokens: 9100, totalTokens: 9200}}}
        }
        if (workTurn === 8) {
          // Observes Epoch 1! Now cross 80% again to start bg2 (attempt 3).
          return {status: 'completed', value: {...base, content: '', calls: [{id: 'f8', binding: 'fast', input: 8}],
            usage: {inputTokens: 8700, totalTokens: 8800}}}
        }
        if (workTurn === 9 && !overflowRetried) {
          // Wait until bg2 is in flight, then refuse with hard context_length_exceeded!
          await interrupted(bg2Started.promise, ctx.signal)
          overflowRetried = true
          queueMicrotask(() => releaseBg2.resolve())
          return {status: 'failed', value: {error: 'context_length_exceeded', message: 'window full'}}
        }
        if (workTurn === 10) {
          // Retried Turn 9 after joining bg2 (Epoch 2)! Cross 80% to exercise bg failure #1 (attempt 4).
          return {status: 'completed', value: {...base, content: '', calls: [{id: 'f10', binding: 'fast', input: 10}],
            usage: {inputTokens: 8600, totalTokens: 8700}}}
        }
        if (workTurn === 11) {
          // Still >80% -> exercises bg failure #2 (attempt 5, hits 2-failure cap).
          return {status: 'completed', value: {...base, content: '', calls: [{id: 'f11', binding: 'fast', input: 11}],
            usage: {inputTokens: 8700, totalTokens: 8800}}}
        }
        if (workTurn === 12) {
          // Past 2-failure cap -> must NOT fire a 6th speculative compaction call.
          return {status: 'completed', value: {...base, content: '', calls: [{id: 'f12', binding: 'fast', input: 12}],
            usage: {inputTokens: 8800, totalTokens: 8900}}}
        }
        return {status: 'completed', value: {...base, content: 'all-phases-ok', usage: {inputTokens: 8900, totalTokens: 9000}}}
      }}},
    ],
  })
  t.after(() => runtime.close())
  const client = runtime.connect({scope: 'op', entries: ['agent'], permissions: ['agent', 'fast', 'slow', 'model'], deadline: 100_000})
  const started = await client.startSession({binding: 'agent', input: 'start', requestId: 'bg-work-1'}, t.signal, {attach: true})
  await slowStarted.promise
  // Interrupt the slow tool wait with a steering directive so slow_tool remains pending across turns 2..6.
  await client.writeSessionInput(started.sessionId, {value: 'Keep constraint X', requestId: 'steer-1'}, t.signal)
  const done = await started.attachment!.done
  assert.equal(done.thread.call.outcome?.status, 'completed', JSON.stringify(done.thread.call.outcome))
  assert.equal(done.thread.call.outcome?.value, 'all-phases-ok')

  // Turns 5, 6, 7 ran while background compaction #1 was still pending (epoch undefined -> non-blocking).
  assert.equal(observedWork.find(w => w.turn === 5)?.epoch, undefined)
  assert.equal(observedWork.find(w => w.turn === 6)?.epoch, undefined)
  // Turn 8 observed Epoch 1 spliced without losing Turns 5..7 or the delayed slow_tool notification!
  const turn8 = observedWork.find(w => w.turn === 8)!
  assert.equal(turn8.epoch, 1)
  assert.ok(turn8.turnCount >= 4, 'Turns appended while background compaction ran must survive splice')
  assert.deepEqual(turn8.lastTool, {fast: 7})
  // Turn 10 (the retry of overflowed Turn 9) observed Epoch 2 by joining bg2 instead of starting a duplicate call!
  const turn10 = observedWork.find(w => w.turn === 10)!
  assert.equal(turn10.epoch, 2)
  assert.deepEqual(turn10.directives, ['Keep constraint X'], 'User steering directive must survive across epochs')
  // Exact compaction count: 1 (overflow halve 2->1) + 1 (Epoch 1) + 1 (Epoch 2 joined on overflow) + 2 (capped failures) = 5!
  assert.equal(compactAttempt, 5, 'Must join in-flight bg on overflow and bound speculative background failures to 2 per epoch')
})

test('background compaction runs while idle on interactive sessions and hands off across exact forked turns without blocking', {timeout: 15000}, async t => {
  const {createGenerationExecutor} = await import('./routines/generation.ts')
  const {compactionConfig} = await import('./config.ts')

  // Part 1: interactive: true idle compaction + WFI status + immediate user wakeup mid-compaction.
  const idleBg1Started = Promise.withResolvers<void>()
  const releaseIdleBg1 = Promise.withResolvers<void>()
  const idleBg2Started = Promise.withResolvers<void>()
  const releaseIdleBg2 = Promise.withResolvers<void>()
  let interactiveCompact = 0
  const interactiveEpochs: (number | undefined)[] = []
  const runtime1 = assembleControl({
    id: 'bg-compact-idle', identify: randomUUID, clock: manualClock(),
    limits: {
      sessions: 2, calls: 32, dispatches: 16, receipts: 16, cleanupMs: 1000, valueBytes: 65536,
      io: {messages: 8, bytes: 16384},
      compaction: compactionConfig({enabled: true, background: true, pruneFraction: 0.65, compactFraction: 0.8, tailFraction: 0.25, maxTokens: 10_000}),
    },
    bindings: [
      {id: 'chat', body: {tools: []}, imports: {__model__: 'model'},
        executor: createGenerationExecutor({instructions: 'Chat', interactive: true, stream: false})},
      {id: 'model', body: null, ...generation, executor: {async execute(ctx) {
        const input = ctx.input as GenerationInput
        const base = {calls: [], state: null, inputCapacity: 10_000}
        if (input.instructions.includes('Merge the supplied completed exchanges')) {
          interactiveCompact++
          if (interactiveCompact === 1) {
            idleBg1Started.resolve()
            await releaseIdleBg1.promise
          } else {
            idleBg2Started.resolve()
            await releaseIdleBg2.promise
          }
          return {status: 'completed', value: {...base, usage: {inputTokens: 500, totalTokens: 600},
            content: {goal: 'chat', decisions: [], open: [], rejected: [], next: 'listen'}}}
        }
        interactiveEpochs.push(input.epoch?.epoch)
        const n = interactiveEpochs.length
        const tokens = n === 1 ? 4000 : n === 2 ? 8600 : n === 3 ? 4000 : n === 4 ? 8700 : 4000
        return {status: 'completed', value: {...base, content: 'reply-' + n, usage: {inputTokens: tokens, totalTokens: tokens + 50}}}
      }}},
    ],
  })
  t.after(() => runtime1.close())
  const client1 = runtime1.connect({scope: 'op', entries: ['chat'], permissions: ['chat', 'model'], deadline: Date.now() + 60_000})
  const s1 = await client1.startSession({binding: 'chat', input: 'msg-1', requestId: 'i1'}, t.signal, {attach: true})
  assert.deepEqual(await s1.attachment!.read(t.signal), {done: false, value: 'reply-1'})
  await client1.writeSessionInput(s1.sessionId, {value: 'msg-2', requestId: 'i2'}, t.signal)
  assert.deepEqual(await s1.attachment!.read(t.signal), {done: false, value: 'reply-2'})
  await idleBg1Started.promise
  // Even while background compaction #1 is running during idle, the session is ready for user input (WFI)!
  await t.waitFor(async () => assert.equal((await runtime1.read(s1.sessionId)).status, 'waiting-for-input'))
  const settledNow = await runtime1.waitSession('op', s1.sessionId, undefined, t.signal, 'settled')
  assert.equal(settledNow.status, 'waiting-for-input')
  // Release compaction #1 while completely idle; wait until Epoch 1 is committed before sending msg-3.
  releaseIdleBg1.resolve()
  await t.waitFor(async () => {
    const view = s1.attachment!.readCall(s1.sessionId + '/call/1')
    assert.equal((view.suspension?.continuation.state as {epoch?: {epoch: number}} | undefined)?.epoch?.epoch, 1)
  })
  await client1.writeSessionInput(s1.sessionId, {value: 'msg-3', requestId: 'i3'}, t.signal)
  assert.deepEqual(await s1.attachment!.read(t.signal), {done: false, value: 'reply-3'})
  assert.equal(interactiveEpochs[2], 1, 'Turn 3 must immediately observe the idle-committed Epoch 1')
  assert.equal(interactiveCompact, 1)

  // Now cross 80% again on Turn 4 and send msg-5 BEFORE compaction #2 finishes -> must wake and reply immediately!
  await client1.writeSessionInput(s1.sessionId, {value: 'msg-4', requestId: 'i4'}, t.signal)
  assert.deepEqual(await s1.attachment!.read(t.signal), {done: false, value: 'reply-4'})
  await idleBg2Started.promise
  await client1.writeSessionInput(s1.sessionId, {value: 'msg-5', requestId: 'i5'}, t.signal)
  assert.deepEqual(await s1.attachment!.read(t.signal), {done: false, value: 'reply-5'})
  assert.equal(interactiveEpochs[4], 1, 'Turn 5 must execute without waiting for in-flight compaction #2')
  releaseIdleBg2.resolve()
  await t.waitFor(async () => {
    const view = s1.attachment!.readCall(s1.sessionId + '/call/1')
    assert.equal((view.suspension?.continuation.state as {epoch?: {epoch: number}} | undefined)?.epoch?.epoch, 2)
  })
  await client1.writeSessionInput(s1.sessionId, {value: 'msg-6', requestId: 'i6'}, t.signal)
  assert.deepEqual(await s1.attachment!.read(t.signal), {done: false, value: 'reply-6'})
  assert.equal(interactiveEpochs[5], 2)
  assert.equal(interactiveCompact, 2)
  await s1.attachment!.endInput()
  await s1.attachment!.done

  // Part 2: Cross-turn exact-fork handoff (agents/code pattern) — survives turn exit, Esc interrupt, and chained turns.
  const forkBgStarted = Promise.withResolvers<void>()
  const releaseForkBg = Promise.withResolvers<void>()
  let forkCompacts = 0
  const forkEpochs: (number | undefined)[] = []
  const runtime2 = assembleControl({
    id: 'bg-compact-fork', identify: randomUUID, clock: manualClock(),
    limits: {
      sessions: 2, calls: 32, dispatches: 16, receipts: 16, cleanupMs: 1000, valueBytes: 65536,
      io: {messages: 8, bytes: 16384},
      compaction: compactionConfig({enabled: true, background: true, pruneFraction: 0.65, compactFraction: 0.8, tailFraction: 0.25, maxTokens: 10_000}),
    },
    bindings: [
      {id: 'orch', body: null, imports: {assistant: 'assistant'}, executor: {async execute(ctx) {
        let last: string | undefined
        const replies: Value[] = []
        for (;;) {
          const msg = await ctx.io.read()
          if (msg.done) return {status: 'completed', value: replies}
          const child = await ctx.call('assistant', msg.value, last ? {fork: {call: last}} : {})
          const out = await child.wait()
          if (out.status !== 'completed') return out
          last = child.id
          replies.push(out.value)
          await ctx.io.write(out.value)
        }
      }}},
      {id: 'assistant', body: {tools: []}, imports: {__model__: 'model'},
        executor: createGenerationExecutor({instructions: 'Assist', interactive: false, stream: false})},
      {id: 'model', body: null, ...generation, executor: {async execute(ctx) {
        const input = ctx.input as GenerationInput
        const base = {calls: [], state: null, inputCapacity: 10_000}
        if (input.instructions.includes('Merge the supplied completed exchanges')) {
          forkCompacts++
          forkBgStarted.resolve()
          await releaseForkBg.promise
          return {status: 'completed', value: {...base, usage: {inputTokens: 400, totalTokens: 450},
            content: {goal: 'assist', decisions: [], open: [], rejected: [], next: 'continue'}}}
        }
        forkEpochs.push(input.epoch?.epoch)
        const n = forkEpochs.length
        return {status: 'completed', value: {...base, content: 'turn-' + n,
          usage: {inputTokens: n === 3 ? 3000 : 8600, totalTokens: n === 3 ? 3100 : 8800}}}
      }}},
    ],
  })
  t.after(() => runtime2.close())
  const client2 = runtime2.connect({scope: 'op', entries: ['orch'], permissions: ['orch', 'assistant', 'model'], deadline: Date.now() + 60_000})
  const s2 = await client2.startSession({binding: 'orch', input: null, requestId: 'f1'}, t.signal, {attach: true})
  // Turn 1 crosses 80% on its final reply -> starts bg compaction and completes immediately without blocking!
  await client2.writeSessionInput(s2.sessionId, {value: 'one', requestId: 'm1'}, t.signal)
  assert.deepEqual(await s2.attachment!.read(t.signal), {done: false, value: 'turn-1'})
  await forkBgStarted.promise
  await t.waitFor(async () => assert.equal((await runtime2.read(s2.sessionId)).status, 'waiting-for-input'))
  // Pressing Esc (interrupt) while idle must NOT cancel the silent background compaction.
  await s2.attachment!.interrupt()
  // Rapid Turn 2 (fork of Turn 1) runs AND completes while bg compaction is STILL in flight — zero duplicates!
  await client2.writeSessionInput(s2.sessionId, {value: 'two', requestId: 'm2'}, t.signal)
  assert.deepEqual(await s2.attachment!.read(t.signal), {done: false, value: 'turn-2'})
  assert.equal(forkEpochs[1], undefined)
  assert.equal(forkCompacts, 1)
  // Release bg compaction while idle, then Turn 3 (2nd-hop exact fork) splices Epoch 1 in 0ms!
  releaseForkBg.resolve()
  await t.waitFor(async () => assert.equal(s2.attachment!.readCall(s2.sessionId + '/call/4').outcome?.status, 'completed'))
  await client2.writeSessionInput(s2.sessionId, {value: 'three', requestId: 'm3'}, t.signal)
  assert.deepEqual(await s2.attachment!.read(t.signal), {done: false, value: 'turn-3'})
  assert.equal(forkEpochs[2], 1, 'Chained exact fork must inherit and splice the completed background compaction')
  assert.equal(forkCompacts, 1)
  await s2.attachment!.endInput()
  await s2.attachment!.done
})


