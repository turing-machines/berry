import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { Binding } from '../machine/control/step.ts'
import type { Port, PortDefinition } from '../machine/ports/port.ts'
import { Subscription } from '../machine/ports/subscription.ts'
import { Machine } from '../machine/machine.ts'
import { FaultStore, flush, limits, setup, TestClock } from './helpers.ts'

const port: PortDefinition = { input: true, output: true, limits: { messages: 32, bytes: 32_768, pending: 4 } }
const waiting: Binding = { id: 'wait', version: '1', port,
  definition: { name: 'wait', description: 'Receive recorded text fragments', output: { type: 'array', items: { type: 'string' } } },
  step: ({ state, messages }) => state === null
    ? { state: 'waiting', consume: [], calls: [], wait: true }
    : { state: 'done', consume: [], calls: [], consumeMessages: messages.map(m => m.id),
      updates: [{ kind: 'message', content: 'Answer accepted' }],
      result: { status: 'completed', content: messages.map(m => m.content) } },
}
const input = (id: string, content = id) => ({ id, content })

test('live subscription bridges snapshot, batched input and atomic final output without a second terminal event', async t => {
  const c = await setup([waiting])
  t.after(async () => await c.control.close())
  const machine = new Machine(c.control)
  const id = await machine.start('wait', undefined, [], limits)
  await c.control.pump()
  const signal = new AbortController().signal
  const stream = machine.subscribe(id, { signal, limit: 1 })
  assert.equal(getEventListeners(signal, 'abort').length, 1)
  const reader = stream.getReader()
  assert.deepEqual((await reader.read()).value, { records: [], cursor: 0, more: false, outcome: null })
  const pending = reader.read()
  const before = machine.revision
  assert.deepEqual(await machine.sendBatch(id, [input('a', 'Hello'), input('b', ' world')]), [1, 2])
  assert.equal(machine.revision, before + 1, 'One transaction for the whole input batch')
  assert.deepEqual((await pending).value!.records.map(m => m.content), ['Hello'])
  assert.equal((await reader.read()).value!.cursor, 2)
  const finishing = reader.read()
  const result = await machine.run(id)
  const last = (await finishing).value!
  assert.deepEqual(last.records.map(m => m.content), ['Answer accepted'])
  assert.deepEqual(last.outcome, result)
  assert.equal(last.cursor, 3)
  assert.equal((await reader.read()).done, true)
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  assert.equal(c.history.commits.flatMap(c => c.events).filter(e => (e as { type: string }).type === 'execution.completed').length, 1)
})

test('slow subscribers pull bounded pages independently and resume from an explicit cursor', async t => {
  const c = await setup([waiting])
  t.after(async () => await c.control.close())
  const id = await c.control.start('wait', undefined, [], limits)
  await c.control.pump()
  const slow = c.control.subscribe(id, { signal: new AbortController().signal, limit: 1 }).getReader()
  const fast = c.control.subscribe(id, { signal: new AbortController().signal, limit: 2 }).getReader()
  await c.control.sendBatch(id, [input('a'), input('b'), input('c'), input('d')])
  assert.deepEqual((await fast.read()).value!.records.map(m => m.sequence), [1, 2])
  await c.control.run(id)
  const fastTail = (await fast.read()).value!
  assert.deepEqual(fastTail.records.map(m => m.sequence), [3, 4])
  assert.equal(fastTail.more, true)
  assert.ok(fastTail.outcome)
  assert.equal((await fast.read()).value!.cursor, 5)
  assert.equal((await fast.read()).done, true)
  const first = (await slow.read()).value!
  assert.equal(first.records.length, 1)
  await slow.cancel()
  const resumed = c.control.subscribe(id, { after: first.cursor, limit: 2, signal: new AbortController().signal })
  const sequences: number[] = []
  for await (const page of resumed) sequences.push(...page.records.map(m => m.sequence))
  assert.deepEqual(sequences, [2, 3, 4, 5])
})

test('stream backpressure retains notifications, not payload queues, and disposes its wait on completion', async () => {
  let reads = 0, unsubscribe = 0
  let notify!: (error?: Error) => void
  let deadlineSignal!: AbortSignal
  let current = { records: [] as number[], cursor: 0, more: false, outcome: null as string | null }
  const lifetime = new AbortController()
  const subscription = new Subscription(async () => { reads++; return current }, callback => {
    notify = callback
    return () => { unsubscribe++ }
  }, signal => { deadlineSignal = signal; return new Promise(resolve => signal.addEventListener('abort', () => resolve(), { once: true })) },
  lifetime.signal, 0)
  for (let i = 0; i < 10_000; i++) notify()
  assert.equal(reads, 0, 'No serialization or delivery queue until the consumer asks')
  const reader = subscription.stream.getReader()
  assert.equal((await reader.read()).value!.cursor, 0)
  for (let i = 0; i < 10_000; i++) notify()
  await flush()
  assert.equal(reads, 1, 'A stalled reader must not prefetch')
  current = { records: [1], cursor: 1, more: false, outcome: 'done' }
  assert.equal((await reader.read()).value!.cursor, 1)
  assert.equal((await reader.read()).done, true)
  assert.equal(unsubscribe, 1)
  assert.equal(deadlineSignal.aborted, true)
})

test('reader cancellation and signal abortion release pending reads without cancelling work', async t => {
  const c = await setup([waiting])
  t.after(async () => await c.control.close())
  const id = await c.control.start('wait', undefined, [], limits)
  await c.control.pump()
  const abort = new AbortController()
  const first = c.control.subscribe(id, { signal: abort.signal }).getReader()
  await first.read()
  const pending = first.read()
  await first.cancel()
  assert.equal((await pending).done, true)
  assert.equal(getEventListeners(abort.signal, 'abort').length, 0)
  assert.equal(c.control.view(id).outcome, null)
  const second = c.control.subscribe(id, { signal: abort.signal }).getReader()
  await second.read()
  const cancelled = assert.rejects(second.read(), /aborted/)
  abort.abort()
  await cancelled
  assert.equal(c.control.view(id).outcome, null)
  assert.equal(getEventListeners(abort.signal, 'abort').length, 0)
  const preAborted = c.control.subscribe(id, { signal: abort.signal }).getReader()
  await assert.rejects(preAborted.read(), /aborted/)
  await c.control.send(id, input('answer'))
  assert.equal((await c.control.run(id)).status, 'completed')
})

test('execution cancellation closes subscriptions with the recorded outcome; machine close is a transport error', async t => {
  const c = await setup([waiting])
  t.after(async () => await c.control.close())
  const a = await c.control.start('wait', undefined, [], limits)
  const b = await c.control.start('wait', undefined, [], limits)
  await c.control.pump()
  const first = c.control.subscribe(a, { signal: new AbortController().signal }).getReader()
  const second = c.control.subscribe(b, { signal: new AbortController().signal }).getReader()
  await first.read()
  await second.read()
  const terminal = first.read()
  await c.control.cancel(a)
  assert.equal((await terminal).value!.outcome!.status, 'cancelled')
  assert.equal((await first.read()).done, true)
  const interrupted = assert.rejects(second.read(), /Machine closed/)
  await c.control.close()
  await interrupted
  assert.equal(c.control.view(b).outcome, null)
})

test('subscription waiting enforces the execution deadline without a running scheduler loop', async t => {
  class RealClock extends TestClock {
    override now(): number { return Date.now() }
  }
  const c = await setup([waiting], new MemoryStore(), new RealClock())
  t.after(async () => await c.control.close())
  const id = await c.control.start('wait', undefined, [], { ...limits, deadline: Date.now() + 80 })
  await c.control.pump()
  const reader = c.control.subscribe(id, { signal: AbortSignal.timeout(2_000) }).getReader()
  await reader.read()
  const terminal = (await reader.read()).value!
  assert.equal(terminal.outcome!.status, 'deadline')
  assert.equal((await reader.read()).done, true)
  assert.equal((await c.control.read(id)).outcome!.status, 'deadline')
})

test('batch admission is atomic across queue/byte limits, identity conflicts and malformed fragments', async t => {
  const c = await setup([waiting])
  t.after(async () => await c.control.close())
  const id = await c.control.start('wait', undefined, [], limits)
  await c.control.pump()
  const revision = c.control.revision
  for (const batch of [[], Array.from({ length: 129 }, (_, i) => input(String(i))),
    [input('a'), input('a', 'conflict')], [input('a'), input('b', 'x'.repeat(32_768))],
    Array.from({ length: 5 }, (_, i) => input(String(i))), [input('a'), { id: '', content: 'invalid' }]]) {
    await assert.rejects(async () => await c.control.sendBatch(id, batch))
    assert.equal(c.control.revision, revision)
    assert.equal((await c.control.read(id)).records.length, 0)
  }
  assert.deepEqual(await c.control.sendBatch(id, [input('a'), input('a'), input('b')]), [1, 1, 2])
  assert.equal(c.control.revision, revision + 1)
  assert.deepEqual(await c.control.sendBatch(id, [input('b'), input('c'), input('a')]), [2, 3, 1])
  assert.equal(c.control.revision, revision + 2)
  await c.control.cancel(id)
  const terminalRevision = c.control.revision
  assert.deepEqual(await c.control.sendBatch(id, [input('a'), input('b')]), [1, 2])
  await assert.rejects(async () => await c.control.sendBatch(id, [input('a'), input('new')]), /closed/)
  assert.equal(c.control.revision, terminalRevision)
})

test('failed or uncertain batch commit errors the live subscription before publication; reopen reconciles the whole batch', async t => {
  for (const after of [false, true]) {
    const store = new FaultStore()
    const c = await setup([waiting], store)
    t.after(async () => await c.control.close())
    const id = await c.control.start('wait', undefined, [], limits)
    await c.control.pump()
    const reader = c.control.subscribe(id, { signal: new AbortController().signal }).getReader()
    await reader.read()
    const failure = assert.rejects(reader.read(), /storage failure/)
    store.after = after
    store.failAt = c.control.revision
    await assert.rejects(async () => await c.control.sendBatch(id, [input('a'), input('b')]), /Injected/)
    await failure
    assert.equal((await c.control.read(id)).records.length, 0, 'No proposed fragment was published locally')
    const second = await setup([waiting], new MemoryStore((await Array.fromAsync(store.read()))))
    t.after(async () => await second.control.close())
    assert.equal((await second.control.read(id)).records.length, after ? 2 : 0)
    assert.deepEqual(await second.control.sendBatch(id, [input('a'), input('b')]), [1, 2])
    const resumed = second.control.subscribe(id, { after: 1, signal: new AbortController().signal }).getReader()
    assert.equal((await resumed.read()).value!.records[0]!.id, 'b')
    await resumed.cancel()
    assert.deepEqual((await second.control.run(id)).content, ['a', 'b'])
  }
})

test('Tool output batches stream before the final result and input pressure releases only on recorded delivery', async t => {
  let exposed!: Port
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  const worker: Binding = { id: 'worker', version: '1', port: { ...port, limits: { ...port.limits, pending: 1 } },
    tool: { definition: { name: 'worker', description: 'Duplex text fragment witness' },
      async execute(_args, call) {
        exposed = call.port!
        await done
        return { isError: false, content: 'finished' }
      } },
  }
  const caller: Binding = { id: 'main', version: '1', definition: { name: 'main', description: 'Call stream witness' },
    step: ({ state, results }) => state === null ? { state: true, consume: [], calls: [{ target: 'worker' }] }
      : { state: false, consume: results.map(r => r.id), calls: [], result: results[0]!.outcome },
  }
  const c = await setup([caller, worker])
  t.after(async () => { finish(); await c.control.close() })
  const id = await c.control.start('main', undefined, ['worker'], limits)
  await c.control.pump()
  const callId = c.control.view(id).calls[0]!.id
  const reader = c.control.subscribe(callId, { signal: new AbortController().signal }).getReader()
  await reader.read()
  const next = reader.read(), revision = c.control.revision
  assert.deepEqual(await exposed.emitBatch([{ ...input('a', 'Hel'), kind: 'message' }, { ...input('b', 'lo'), kind: 'message' }]), [1, 2])
  assert.equal(c.control.revision, revision + 1)
  const output = (await next).value!
  assert.equal(output.outcome, null)
  assert.equal(output.records.map(m => m.content).join(''), 'Hello')
  await c.control.send(callId, input('first'))
  const full = c.control.revision
  await assert.rejects(async () => await c.control.send(callId, input('second')), /allowance/)
  assert.equal(c.control.revision, full)
  assert.equal((await exposed.receive()).id, 'first')
  await c.control.send(callId, input('second'))
  assert.equal((await exposed.receive()).id, 'second')
  finish()
  await c.control.run(id)
  assert.equal((await reader.read()).value!.outcome!.status, 'completed')
  assert.equal((await reader.read()).done, true)
  await assert.rejects(async () => await exposed.emitBatch([{ ...input('late'), kind: 'message' }]), /closed/)
})

test('completed endpoints stream one terminal snapshot, invalid cursors fail, and subscriptions cannot expose another endpoint', async t => {
  const c = await setup([waiting])
  t.after(async () => await c.control.close())
  const a = await c.control.start('wait', undefined, [], limits)
  const b = await c.control.start('wait', undefined, [], limits)
  await c.control.pump()
  for (const options of [{ after: -1 }, { after: 1 }, { limit: 0 }, { limit: 129 }]) {
    assert.throws(() => c.control.subscribe(a, { ...options, signal: new AbortController().signal }), /page/)
  }
  assert.throws(() => c.control.subscribe('unknown', { signal: new AbortController().signal }), /Unknown/)
  const reader = c.control.subscribe(a, { signal: new AbortController().signal }).getReader()
  await reader.read()
  await c.control.send(b, input('secret'))
  await c.control.send(a, input('public'))
  const page = (await reader.read()).value!
  assert.deepEqual(page.records.map(m => m.content), ['public'])
  await reader.cancel()
  await c.control.run(a)
  const final = c.control.subscribe(a, { after: (await c.control.read(a)).cursor, signal: new AbortController().signal }).getReader()
  const terminal = (await final.read()).value!
  assert.equal(terminal.records.length, 0)
  assert.equal(terminal.outcome!.status, 'completed')
  assert.equal((await final.read()).done, true)
})
