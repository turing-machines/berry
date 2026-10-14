import {test} from 'node:test'
import assert from 'node:assert/strict'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Machine} from '../machine/machine.ts'
import {State} from '../machine/history/state.ts'
import {Host} from '../composition/host.ts'
import {AdmissionClosed} from '../machine/control/control.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ToolResult} from '../machine/control/tool.ts'
import {flush, limits, program, setup, tool} from './helpers.ts'

const conversation: Binding = {id: 'conversation', version: '1', definition: {name: 'conversation', description: 'Retained input'},
  port: {input: true, output: true, limits: {messages: 16, bytes: 8192, pending: 4}},
  step: ({state, messages}) => ({state: state ?? 'retained', calls: [], consume: [], wait: true,
    consumeMessages: messages.map(message => message.id)})}

test('idle shutdown preserves the same conversation and refuses late input until reopen', async t => {
  const f = await setup([conversation]), id = await f.control.start('conversation', undefined, [], limits)
  t.after(() => f.control.close())
  await f.control.pump()
  const before = await Array.fromAsync(f.store.read()), view = f.control.view(id)
  assert.equal(await f.control.quiesce(f.control.generation), true)
  assert.equal(await f.control.quiesce(f.control.generation), true)
  assert.equal(f.control.available, false)
  await assert.rejects(f.control.send(id, {id: 'late', content: 'not accepted'}), AdmissionClosed)
  await assert.rejects(f.control.start('conversation', undefined, [], limits), AdmissionClosed)
  assert.deepEqual(f.control.view(id), view)
  assert.deepEqual(await Array.fromAsync(f.store.read()), before)
  await f.control.close()
  const next = await setup([conversation], new MemoryStore(before))
  t.after(() => next.control.close())
  assert.equal(next.control.quiescing, false, 'Admission exclusion belongs to the old process, not a durable lock')
  assert.deepEqual(next.control.view(id), view)
  await next.control.send(id, {id: 'next', content: 'original conversation'})
  await next.control.pump()
  assert.equal(next.control.executions.length, 1)
  assert.equal(next.control.view(id).ports[id]!.records[0]!.id, 'next')
})

for (const before of [true, false]) test(`queued input ${before ? 'before' : 'after'} shutdown admission has one ordered outcome`, async t => {
  const f = await setup([conversation]), id = await f.control.start('conversation', undefined, [], limits)
  t.after(() => f.control.close())
  await f.control.pump()
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const held = f.history.transaction(async () => {entered.resolve(); await release.promise})
  await entered.promise
  const send = () => f.control.send(id, {id: 'racing-input', content: 'preserve accepted work'})
  const stop = () => f.control.quiesce(f.control.generation)
  const operations = before ? [send(), stop()] : [stop(), send()]
  const completed = Promise.allSettled(operations)
  release.resolve(); await held
  const result = await completed
  if (before) {
    assert.deepEqual(result[1], {status: 'fulfilled', value: false})
    assert.equal(result[0]!.status, 'fulfilled')
    assert.equal(f.control.available, true)
    assert.equal(f.control.view(id).ports[id]!.pending.length, 1)
  } else {
    assert.deepEqual(result[0], {status: 'fulfilled', value: true})
    assert.equal(result[1]!.status, 'rejected')
    assert.equal(f.control.view(id).ports[id]!.pending.length, 0)
  }
})

test('accepted provider work prevents shutdown without cancellation or replay', async t => {
  const held = Promise.withResolvers<ToolResult>()
  let signal: AbortSignal | undefined, effects = 0
  const f = await setup([program(({state, results}) => state === null
    ? {state: 'pending', calls: [{target: 'echo'}], consume: []}
    : {state: 'done', calls: [], consume: results.map(result => result.id), result: {status: 'completed', content: []}}),
    tool(async (_input, call) => {effects++; signal = call.signal; return held.promise})])
  t.after(async () => {held.resolve({isError: false, content: 'done'}); await f.control.close()})
  const id = await f.control.start('main', undefined, ['echo'], limits)
  await f.control.pump(); await flush()
  assert.ok(signal)
  assert.equal(await f.control.quiesce(f.control.generation), false)
  assert.equal(signal.aborted, false)
  held.resolve({isError: false, content: 'done'})
  assert.equal((await f.control.run(id)).status, 'completed')
  assert.equal(await f.control.quiesce(f.control.generation), true)
  assert.equal(effects, 1)
})

test('an unknown provider result remains a shutdown refusal after the execution ends', async t => {
  const held = Promise.withResolvers<ToolResult>()
  const bindings = [program(({state, results}) => state === null
    ? {state: 'pending', calls: [{target: 'echo'}], consume: []}
    : {state: 'done', calls: [], consume: results.map(result => result.id), result: {status: 'completed', content: []}}),
    tool(async () => held.promise)]
  const original = await setup(bindings)
  t.after(async () => {held.resolve({isError: false, content: 'late'}); await original.control.close()})
  const id = await original.control.start('main', undefined, ['echo'], limits)
  await original.control.pump(); await flush()
  const retained = await Array.fromAsync(original.store.read())
  await original.control.close()
  const f = await setup(bindings, new MemoryStore(retained))
  t.after(() => f.control.close())
  await f.control.run(id)
  assert.equal(f.control.unresolvedCalls.length, 1)
  assert.equal(await f.control.quiesce(f.control.generation), false)
  assert.equal(f.control.available, true)
})

test('shutdown refuses stale generation without closing ordinary admission', async t => {
  const f = await setup([])
  t.after(() => f.control.close())
  await assert.rejects(f.control.quiesce(f.control.generation + 1), /generation changed/)
  assert.equal(f.control.available, true)
})

test('resource eligibility is checked inside the original admission fence and a refusal keeps the machine usable', async t => {
  const f = await setup([conversation]), id = await f.control.start('conversation', undefined, [], limits)
  t.after(() => f.control.close())
  await f.control.pump()
  let resident = false
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const writing = f.history.transaction(async () => {entered.resolve(); await release.promise})
  await entered.promise
  const stopped = f.control.quiesce(f.control.generation, () => !resident)
  resident = true
  release.resolve(); await writing
  assert.equal(await stopped, false)
  assert.equal(f.control.available, true)
  await f.control.send(id, {id: 'after-refusal', content: 'still admitted'})
  await f.control.pump()
  resident = false
  assert.equal(await f.control.quiesce(f.control.generation, () => !resident), true)
})

test('authenticated host stop acknowledges admission and joins ordinary channel cleanup', async t => {
  const f = await setup([conversation]), state = new State(f.history), machine = new Machine(f.control, undefined, state)
  const instance = await machine.start('conversation', undefined, [], limits)
  await f.control.pump()
  const original = machine.inspect(instance)
  const cleanupEntered = Promise.withResolvers<void>(), releaseCleanup = Promise.withResolvers<void>()
  const host = new Host(machine, {token: 'a'.repeat(32), limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}, f.clock,
    [{name: 'retained', read: async () => null, send: async () => null, subscribe: async function* () {},
      close: async () => {cleanupEntered.resolve(); await releaseCleanup.promise; await state.set('cleanup', 'receipt', 0, 'closed')}}])
  t.after(async () => {releaseCleanup.resolve(); await host.close()})
  const url = await host.listen()
  const stop = (token: string, generation = machine.generation, machineId = machine.id) => fetch(url + '/machine/stop', {
    method: 'POST', headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'},
    body: JSON.stringify({machineId, generation})})
  assert.equal((await stop('b'.repeat(32))).status, 401)
  assert.equal((await stop('a'.repeat(32), machine.generation + 1)).status, 409)
  assert.equal((await stop('a'.repeat(32), machine.generation, 'another-machine')).status, 409)
  assert.equal(machine.available, true)
  const response = await stop('a'.repeat(32))
  assert.equal(response.status, 202)
  assert.deepEqual(await response.json(), {machineId: machine.id, generation: machine.generation, accepted: true})
  await cleanupEntered.promise
  let closed = false
  void host.closed.then(() => {closed = true})
  await flush()
  assert.equal(closed, false, 'Accepted shutdown is not a released writer')
  releaseCleanup.resolve(); await host.closed
  const reopened = await setup([conversation], new MemoryStore(await Array.fromAsync(f.store.read())))
  t.after(() => reopened.control.close())
  assert.equal((await new State(reopened.history).get('cleanup', 'receipt')).value, 'closed')
  assert.deepEqual(reopened.control.view(instance), f.control.view(instance))
  assert.equal(reopened.control.view(instance).state, original.state)
})

test('a busy host refuses shutdown and remains open for observation', async t => {
  const held = Promise.withResolvers<ToolResult>()
  let signal: AbortSignal | undefined
  const f = await setup([program(({state, results}) => state === null
    ? {state: 'pending', calls: [{target: 'echo'}], consume: []}
    : {state: 'done', calls: [], consume: results.map(result => result.id), result: {status: 'completed', content: []}}),
    tool(async (_input, call) => {signal = call.signal; return held.promise})])
  const machine = new Machine(f.control), id = await machine.start('main', undefined, ['echo'], limits)
  await f.control.pump(); await flush()
  const host = new Host(machine, {token: 'a'.repeat(32), limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}, f.clock)
  t.after(async () => {held.resolve({isError: false, content: 'done'}); await host.close()})
  const url = await host.listen(), headers = {authorization: 'Bearer ' + 'a'.repeat(32), 'content-type': 'application/json'}
  const response = await fetch(url + '/machine/stop', {method: 'POST', headers,
    body: JSON.stringify({machineId: machine.id, generation: machine.generation})})
  assert.equal(response.status, 409)
  assert.equal((await response.json()).accepted, false)
  assert.equal(signal!.aborted, false)
  assert.equal((await fetch(url + '/machine', {headers})).status, 200)
  held.resolve({isError: false, content: 'done'})
  assert.equal((await machine.run(id)).status, 'completed')
})
