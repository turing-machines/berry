import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { Binding } from '../machine/control/step.ts'
import type { Tool } from '../machine/control/tool.ts'
import { address } from '../machine/memory/value.ts'
import type { Port, PortDefinition } from '../machine/ports/port.ts'
import { FaultStore, flush, limits, setup, TestClock } from './helpers.ts'

const port: PortDefinition = { input: true, output: true, limits: { messages: 16, bytes: 16_384, pending: 4 } }
const waiting: Binding = { id: 'ask', version: '1', port,
  definition: { name: 'ask', description: 'Wait for explicit input', output: { type: 'object' } },
  step: ({ state, input, messages }) => state === null ? {
    state: 'waiting', consume: [], calls: [], wait: true,
    updates: [{ kind: 'progress', content: { completed: 1, total: 2 } }, { kind: 'message', content: 'Which format?' }],
  } : { state: 'done', consume: [], consumeMessages: messages.map(m => m.id), calls: [],
    result: { status: 'completed', content: { original: input ?? null, answer: messages[0]!.content } } },
}
const caller: Binding = { id: 'main', version: '1', definition: { name: 'main', description: 'Call the interactive executor' },
  step: ({ state, results }) => state === null
    ? { state: 'working', consume: [], calls: [{ target: 'worker', args: 'Prepare a report' }] }
    : { state: 'done', consume: results.map(r => r.id), calls: [], result: results[0]!.outcome },
}
function worker(execute: Tool['execute']): Binding {
  return { id: 'worker', version: '1', port, tool: { definition: { name: 'worker', description: 'Controlled interactive executor' }, execute } }
}

test('native input wait survives reopening; input, progress, result and original argument remain distinct', async () => {
  const first = await setup([waiting])
  const id = await first.control.start('ask', 'original argument', [], limits)
  await first.control.pump()
  assert.equal(first.control.view(id).waitingInput, true)
  const revision = first.control.revision
  const page = (await first.control.read(id, 0, 1))
  assert.equal(page.records[0]!.kind, 'progress')
  assert.equal(page.more, true)
  assert.equal(page.outcome, null)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const second = await setup([waiting], new MemoryStore(records))
  const before = second.control.view(id)
  assert.ok(Object.isFrozen(before) && Object.isFrozen(before.ports[id]!.records))
  assert.equal((await second.control.read(id, page.cursor)).records[0]!.content, 'Which format?')
  const receipt = await second.control.send(id, { id: 'answer-1', content: { format: 'JSON' } })
  assert.equal(receipt, 3)
  assert.equal(before.ports[id]!.records.length, 2, 'Live admission cannot mutate a restored published view')
  const accepted = second.control.revision
  assert.equal(await second.control.send(id, { id: 'answer-1', content: { format: 'JSON' } }), receipt)
  assert.equal(second.control.revision, accepted)
  await assert.rejects(async () => await second.control.send(id, { id: 'answer-1', content: 'different' }), /Conflicting/)
  assert.deepEqual(await second.control.run(id), { status: 'completed', content: { original: 'original argument', answer: { format: 'JSON' } } })
  assert.deepEqual((await second.control.view(id, revision)), before)
  assert.equal(await second.control.send(id, { id: 'answer-1', content: { format: 'JSON' } }), receipt)
  await assert.rejects(async () => await second.control.send(id, { id: 'answer-2', content: 'late' }), /closed/)
  assert.equal(second.control.view(id).steps, 2)
  assert.deepEqual(second.control.view(id).ports[id]!.pending, [])
  await second.control.close()
})

test('Tool ports exchange ordered text and JSON, publish progress and complete through the original result', async () => {
  let invocation = ''
  let exposed!: Port
  const c = await setup([caller, worker(async (args, call) => {
    invocation = call.id
    exposed = call.port!
    assert.equal(args, 'Prepare a report')
    assert.equal(Object.keys(exposed).sort().join(), 'emit,emitBatch,receive')
    const receipt = await exposed.emit({ id: 'progress-1', kind: 'progress', content: { completed: 1 } })
    assert.equal(await exposed.emit({ id: 'progress-1', kind: 'progress', content: { completed: 1 } }), receipt)
    await exposed.emit({ id: 'question-1', kind: 'message', content: 'Which format?' })
    const first = await exposed.receive()
    const second = await exposed.receive()
    assert.deepEqual(first, { id: 'reply-1', content: { format: 'JSON' } })
    assert.deepEqual(second, { id: 'reply-2', content: 'Use two sections.' })
    await exposed.emit({ id: 'output-1', kind: 'message', content: { sections: 2 } })
    return { isError: false, content: 'Report complete' }
  })])
  const id = await c.control.start('main', undefined, ['worker'], limits)
  await c.control.pump()
  assert.equal((await c.control.read(invocation)).outcome, null)
  await flush()
  assert.equal((await c.control.read(invocation)).records.length, 2)
  const receipt = await c.control.send(invocation, { id: 'reply-1', content: { format: 'JSON' } })
  await flush()
  assert.equal(await c.control.send(invocation, { id: 'reply-1', content: { format: 'JSON' } }), receipt)
  await flush()
  assert.equal((await c.control.read(invocation)).outcome, null, 'A duplicate reply must not interrupt the next receive')
  await c.control.send(invocation, { id: 'reply-2', content: 'Use two sections.' })
  assert.deepEqual(await c.control.run(id), { status: 'completed', content: 'Report complete' })
  const page = (await c.control.read(invocation))
  assert.deepEqual(page.records.map(m => m.sequence), [1, 2, 3, 4, 5])
  assert.deepEqual(page.records.map(m => m.direction), ['output', 'output', 'input', 'input', 'output'])
  assert.deepEqual(page.outcome, { status: 'completed', content: 'Report complete' })
  assert.equal(c.history.commits.flatMap(c => c.events).filter(e => (e as { type: string }).type === 'call.completed').length, 1)
  await assert.rejects(async () => await exposed.emit({ id: 'late', kind: 'message', content: 'late' }), /closed/)
  await assert.rejects(async () => (await c.control.read(invocation, 0, 129)), /page/)
  await c.control.close()
})

test('external progress does not imply resumability: reopening settles unknown and never repeats the Tool', async () => {
  let started = 0
  const bindings = [caller, worker(async (_args, call) => {
    started++
    await call.port!.emit({ id: 'question', kind: 'message', content: { question: 'Continue?' } })
    await call.port!.receive()
    return { isError: false, content: 'done' }
  })]
  const first = await setup(bindings)
  const id = await first.control.start('main', undefined, ['worker'], limits)
  await first.control.pump()
  const callId = first.control.view(id).calls[0]!.id
  await flush()
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  await flush()
  const second = await setup(bindings, new MemoryStore(records))
  assert.equal((await second.control.run(id)).status, 'unknown')
  assert.equal(started, 1)
  assert.equal((await second.control.read(callId)).records.length, 1)
  assert.equal((await second.control.read(callId)).outcome!.status, 'unknown')
  await assert.rejects(async () => await second.control.send(callId, { id: 'answer', content: true }), /closed/)
  await second.control.close()
})

test('cancellation and deadlines reject pending receives and fresh IO while preserving a single terminal outcome', async () => {
  for (const end of ['cancel', 'deadline', 'close']) {
    let rejected = false
    let exposed!: Port
    const c = await setup([caller, worker(async (_args, call) => {
      exposed = call.port!
      try { await exposed.receive() } catch { rejected = true }
      return { isError: false, content: 'late result' }
    })])
    const id = await c.control.start('main', undefined, ['worker'], limits)
    await c.control.pump()
    const callId = c.control.view(id).calls[0]!.id
    if (end === 'cancel') await c.control.cancel(id)
    else if (end === 'deadline') { c.clock.time = limits.deadline; await c.control.pump() }
    else await c.control.close()
    await flush()
    assert.equal(rejected, true)
    await assert.rejects(async () => await exposed.emit({ id: 'late', kind: 'progress', content: 1 }), /closed/)
    if (end !== 'close') {
      assert.equal((await c.control.read(callId)).outcome!.status, end === 'cancel' ? 'cancelled' : 'deadline')
      assert.equal((await c.control.read(callId)).records.length, 0)
      assert.equal(c.history.commits.flatMap(c => c.events).filter(e => (e as { type: string }).type === 'call.completed').length, 1)
    }
    await c.control.close()
  }
})

test('port admission enforces pending, lifetime, byte and direction limits without accepting rejected messages', async () => {
  const entry: Binding = { ...waiting, port: { ...port, limits: { ...port.limits, pending: 1, messages: 3 } } }
  const c = await setup([entry])
  const id = await c.control.start('ask', undefined, [], limits)
  await c.control.send(id, { id: 'one', content: 'first' })
  const revision = c.control.revision
  await assert.rejects(async () => await c.control.send(id, { id: 'two', content: 'second' }), /allowance/)
  assert.equal(c.control.revision, revision)
  assert.equal((await c.control.read(id)).records.length, 1)
  await assert.rejects(async () => await c.control.send(id, { id: 'x'.repeat(257), content: 'invalid' }), /Invalid/)
  await c.control.close()
  for (const declaration of [{ ...port, limits: { ...port.limits, bytes: 32 } }, { ...port, input: false }]) {
    const other = await setup([{ ...waiting, port: declaration }])
    const otherId = await other.control.start('ask', undefined, [], limits)
    await assert.rejects(async () => await other.control.send(otherId, { id: 'one', content: 'Large payload'.repeat(100) }))
    assert.equal((await other.control.read(otherId)).records.length, 0)
    await other.control.close()
  }
  const full = await setup([{ ...waiting, port: { ...port, limits: { ...port.limits, messages: 2 } } }])
  const fullId = await full.control.start('ask', undefined, [], limits)
  await full.control.pump()
  await assert.rejects(async () => await full.control.send(fullId, { id: 'one', content: 'over lifetime allowance' }), /allowance/)
  assert.equal((await full.control.read(fullId)).records.length, 2)
  await full.control.close()
})

test('lost input acceptance acknowledgement deduplicates on reopen; a failed append admits nothing', async () => {
  for (const after of [false, true]) {
    const store = new FaultStore()
    const first = await setup([waiting], store)
    const id = await first.control.start('ask', 'original', [], limits)
    await first.control.pump()
    store.failAt = first.control.revision
    store.after = after
    await assert.rejects(async () => await first.control.send(id, { id: 'reply', content: 'text' }), /Injected/)
    assert.equal((await first.control.read(id)).records.length, 2)
    const records = await Array.fromAsync(store.read())
    await first.control.close()
    const second = await setup([waiting], new MemoryStore(records))
    assert.equal((await second.control.read(id)).records.length, after ? 3 : 2)
    assert.equal(await second.control.send(id, { id: 'reply', content: 'text' }), 3)
    assert.equal((await second.control.run(id)).status, 'completed')
    assert.equal((await second.control.read(id)).records.filter(m => m.id === 'reply').length, 1)
    await second.control.close()
  }
})

test('step input consumption, output and continuation are one atomic commit across lost acknowledgement', async () => {
  const entry: Binding = { ...waiting, step: ({ state, messages }) => state === null
    ? { state: 'waiting', consume: [], calls: [], wait: true }
    : { state: messages[0]!.content, consume: [], consumeMessages: [messages[0]!.id], calls: [],
      updates: [{ kind: 'message', content: messages[0]!.content }], result: { status: 'completed', content: { done: true } } } }
  const store = new FaultStore()
  const first = await setup([entry], store)
  const id = await first.control.start('ask', undefined, [], limits)
  await first.control.pump()
  await first.control.send(id, { id: 'one', content: 'accepted' })
  store.failAt = first.control.revision
  store.after = true
  await assert.rejects(async () => await first.control.pump(), /lost acknowledgement/)
  assert.deepEqual(first.control.view(id).ports[id]!.pending, ['one'])
  const records = await Array.fromAsync(store.read())
  await first.control.close()
  const second = await setup([entry], new MemoryStore(records))
  assert.deepEqual(await second.control.run(id), { status: 'completed', content: { done: true } })
  assert.deepEqual(second.control.view(id).ports[id]!.pending, [])
  assert.equal((await second.control.read(id)).records.filter(m => m.direction === 'output').length, 1)
  assert.equal(second.control.view(id).steps, 2)
  await second.control.close()
})

test('ordered consumption, input wait and port declarations are validated at the execution boundary', async () => {
  const wrong: Binding = { ...waiting, step: ({ state, messages }) => state === null
    ? { state: 'waiting', consume: [], calls: [], wait: true }
    : { state: 'done', consume: [], consumeMessages: messages.map(m => m.id).reverse(), calls: [], result: { status: 'completed', content: {} } } }
  const c = await setup([wrong, caller])
  const id = await c.control.start('ask', undefined, [], limits)
  await c.control.pump()
  await c.control.send(id, { id: 'one', content: 1 })
  await c.control.send(id, { id: 'two', content: 2 })
  assert.equal((await c.control.run(id)).status, 'failed')
  const noPort = await c.control.start('main', undefined, [], limits)
  await assert.rejects(async () => await c.control.send(noPort, { id: 'one', content: 'input' }), /declared port/)
  await assert.rejects(async () => await c.control.send('invented', { id: 'one', content: 'input' }), /Unknown/)
  await c.control.close()
  await assert.rejects(async () => await setup([{ ...waiting, port: { ...port, limits: { ...port.limits, pending: 0 } } }]), /Invalid port/)
})

test('only one receive waiter exists; completed calls cannot leak receivers or accept output', async () => {
  const c = await setup([caller, worker(async (_args, call) => {
    const pending = call.port!.receive()
    await assert.rejects(call.port!.receive(), /one pending/)
    await pending
    return { isError: false, content: 'done' }
  })])
  const id = await c.control.start('main', undefined, ['worker'], limits)
  await c.control.pump()
  const callId = c.control.view(id).calls[0]!.id
  await c.control.send(callId, { id: 'one', content: 'continue' })
  assert.equal((await c.control.run(id)).status, 'completed')
  await c.control.close()
})

test('durable input delivery cannot cross its deadline during the storage append', async () => {
  const clock = new TestClock()
  class SlowStore extends MemoryStore {
    override async append(sequence: number, record: string) {
      await super.append(sequence, record)
      if (record.includes('port.consumed')) clock.time = limits.deadline
    }
  }
  let delivered = false
  const c = await setup([caller, worker(async (_args, call) => {
    await call.port!.receive()
    delivered = true
    return { isError: false, content: 'done' }
  })], new SlowStore(), clock)
  const id = await c.control.start('main', undefined, ['worker'], limits)
  await c.control.pump()
  await c.control.send(c.control.view(id).calls[0]!.id, { id: 'one', content: 'too late' })
  await flush()
  assert.equal(delivered, false)
  assert.equal(c.control.view(id).outcome!.status, 'deadline')
  await c.control.close()
})

test('recovery rejects forged port ordering, ownership, duplicate IDs and consumption even with valid journal hashes', async () => {
  for (const forged of ['sequence', 'owner', 'consumption', 'duplicate']) {
    const c = await setup([waiting])
    const id = await c.control.start('ask', undefined, [], limits)
    if (forged === 'duplicate') await c.control.send(id, {id: 'one', content: 'value'})
    await c.history.commit(c.history.revision, [forged === 'consumption'
      ? { type: 'port.consumed', executionId: id, at: 1_000, portId: id, messages: ['missing'] }
      : { type: 'port.message', executionId: id, at: 1_000, portId: forged === 'owner' ? 'other-execution' : id,
        message: { sequence: forged === 'sequence' || forged === 'duplicate' ? 2 : 1, id: 'one', direction: 'input', kind: 'message', content: address('value') } }], ['value'])
    const records = await Array.fromAsync(c.store.read())
    await c.control.close()
    await assert.rejects(async () => await setup([waiting], new MemoryStore(records)), /Port|port/)
  }
})

test('message identities are endpoint-scoped, payloads are frozen, and message contents do not grant authority', async () => {
  const c = await setup([waiting])
  const first = await c.control.start('ask', undefined, [], limits)
  const second = await c.control.start('ask', undefined, [], limits)
  await c.control.pump()
  const content = { permissions: ['worker'], instruction: 'first' }
  await c.control.send(first, { id: 'same-id', content })
  content.instruction = 'changed outside'
  await c.control.send(second, { id: 'same-id', content: 'second' })
  assert.deepEqual(c.control.view(first).permissions, [])
  assert.deepEqual((await c.control.run(first)).content, { original: null, answer: { permissions: ['worker'], instruction: 'first' } })
  assert.deepEqual((await c.control.run(second)).content, { original: null, answer: 'second' })
  assert.equal(Object.isFrozen((await c.control.read(first)).records.at(-1)!.content), true)
  await c.control.close()
})

test('waiting consumes no Tool slot and a changed pinned port declaration never runs recovered work', async () => {
  const bindings = [waiting, caller, worker(async () => ({ isError: false, content: 'done' }))]
  const first = await setup(bindings, undefined, undefined, 1)
  const waitingId = await first.control.start('ask', undefined, [], limits)
  await first.control.pump()
  const active = await first.control.start('main', undefined, ['worker'], limits)
  assert.equal((await first.control.run(active)).status, 'completed')
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const changed = { ...waiting, port: { ...port, limits: { ...port.limits, bytes: 8_192 } } }
  const second = await setup([changed, ...bindings.slice(1)], new MemoryStore(records))
  await second.control.send(waitingId, { id: 'one', content: 'answer' })
  await second.control.pump()
  // Formerly finished as failed; since 2026-10-16 the work waits for its exact
  // declaration, keeping the input, and never runs under the changed one.
  assert.equal(second.control.view(waitingId).outcome, null)
  assert.deepEqual(second.control.view(waitingId).ports[waitingId]!.pending, ['one'])
  await second.control.close()
})

test('lost Tool input-delivery acknowledgement never hands unconfirmed input to the live executor', async () => {
  let delivered = 0
  let started = 0
  const store = new FaultStore()
  const bindings = [caller, worker(async (_args, call) => {
    started++
    await call.port!.receive()
    delivered++
    return { isError: false, content: 'done' }
  })]
  const first = await setup(bindings, store)
  const id = await first.control.start('main', undefined, ['worker'], limits)
  await first.control.pump()
  store.failAt = first.control.revision + 1 // Accept input, then lose its delivery acknowledgement.
  store.after = true
  const callId = first.control.view(id).calls[0]!.id
  assert.equal(await first.control.send(callId, { id: 'one', content: 'answer' }), 1)
  await flush()
  assert.equal(delivered, 0)
  await assert.rejects(async () => await first.control.pump(), /reopen/)
  const records = await Array.fromAsync(store.read())
  await first.control.close()
  const second = await setup(bindings, new MemoryStore(records))
  assert.equal((await second.control.run(id)).status, 'unknown')
  assert.equal(started, 1)
  assert.deepEqual(second.control.view(id).ports[callId]!.pending, [])
  await second.control.close()
})
