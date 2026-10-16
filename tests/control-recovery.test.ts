import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {MemoryStore} from '../adapters/stores/memory.ts'
import type {Tool, ToolResult} from '../machine/control/tool.ts'
import {setup, program, tool, limits, FaultStore} from './helpers.ts'
import {Host} from '../composition/host.ts'
import {Machine} from '../machine/machine.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import {executionStatus} from '../machine/control/execution.ts'

const relay = (name: string, targets: string[]) => program(({state, results}) => {
  if (state === null) return {state: 0, consume: [], calls: targets.map(target => ({target, args: {task: 'retained'}}))}
  const count = Number(state) + results.length
  return {state: count, consume: results.map(r => r.id), calls: [],
    ...(count === targets.length ? {result: {status: 'completed' as const, content: ['READY']}} : {})}
}, name)

for (const resolution of ['original', 'changed', 'withdrawn'] as const) test(`an accepted Tool contract plans without an implementation: ${resolution}`, async t => {
  let effects = 0
  const operation = {id: 'effect', version: 'original', tool: {definition: {name: 'effect', description: 'Exact retained operation'},
    execute: async () => {effects++; return {isError: false, content: 'Original result'}}}}
  const target = targetOf(operation)
  const parent = program(({state, results}) => state === null
    ? {state: [], consume: [], calls: [{target, args: {task: 'accepted'}}]}
    : {state: [], consume: results.map(result => result.id), calls: [], result: {status: 'completed', content: ['Settled']}})
  const peer = program(() => ({state: null, consume: [], calls: [], result: {status: 'completed', content: ['Independent']}}), 'peer')
  const f = await setup([parent, peer])
  t.after(() => f.control.close())
  const release = f.bindings.defer([target])
  const id = await f.control.start('main', undefined, ['effect'], limits)
  await f.control.pump()
  const call = f.control.view(id).calls[0]!
  assert.deepEqual(call.target, target)
  assert.equal(call.dispatched, false)
  assert.equal(call.outcome, null)
  assert.equal(f.bindings.get(target), undefined, 'No refusal implementation or fake callable is installed')
  const independent = await f.control.start('peer', undefined, [], limits)
  assert.deepEqual(await f.control.run(independent), {status: 'completed', content: ['Independent']})
  if (resolution !== 'withdrawn') f.bindings.prepare([{...operation, version: resolution === 'original' ? 'original' : 'replacement'}])()
  release()
  await f.control.run(id)
  const settled = f.control.view(id).calls[0]!
  assert.equal(effects, resolution === 'original' ? 1 : 0)
  assert.equal(settled.dispatched, resolution === 'original')
  assert.equal(settled.outcome?.status, resolution === 'original' ? 'completed' : 'failed')
  assert.deepEqual(settled.target, target, 'Current name selection never rewrites the accepted call')
})

for (const resolution of ['original', 'changed', 'withdrawn'] as const) test(`retained effect waits for its own binding restoration: ${resolution}`, async t => {
  let effects = 0, recoveries = 0
  const operation = {id: 'effect', version: '1', tool: {definition: {name: 'effect', description: 'Original external receipt'},
    execute: async (): Promise<ToolResult> => {effects++; return new Promise(() => {})},
    recover: async (): Promise<ToolResult> => {recoveries++; return {isError: false, content: 'Original receipt'}}}}
  const parent = relay('main', ['effect']), peer = program(() => ({state: null, consume: [], calls: [],
    result: {status: 'completed', content: ['Independent result']}}), 'peer')
  const first = await setup([parent, peer, operation]), id = await first.control.start('main', undefined, ['effect'], limits)
  await first.control.pump()
  const retained = first.control.view(id).calls[0]!
  assert.equal(retained.dispatched, true)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const next = await setup([parent, peer], new MemoryStore(records))
  t.after(() => next.control.close())
  const release = next.bindings.defer([retained.target!])
  await next.control.pump()
  assert.equal(next.control.view(id).calls[0]!.outcome, null, 'Readiness delay is not an unknown external result')
  const independent = await next.control.start('peer', undefined, [], limits)
  assert.deepEqual(await next.control.run(independent), {status: 'completed', content: ['Independent result']})
  assert.equal(effects, 1); assert.equal(recoveries, 0)
  if (resolution !== 'withdrawn') next.bindings.prepare([{...operation, version: resolution === 'original' ? '1' : '2'}])()
  release()
  await next.control.run(id)
  assert.equal(effects, 1, 'Restoration never repeats the accepted external effect')
  assert.equal(recoveries, resolution === 'original' ? 1 : 0)
  assert.equal(next.control.view(id).calls[0]!.outcome?.status, resolution === 'original' ? 'completed' : 'unknown')
})

const port = {input: true, output: true, limits: {messages: 32, bytes: 4096, pending: 8}}
const answering: Binding = {...program(({state, messages}) => ({state: [...(state ?? []) as string[], ...messages.map(item => String(item.content))],
  consume: [], consumeMessages: messages.map(item => item.id), calls: [], wait: true,
  updates: messages.map(item => ({kind: 'message' as const, content: 'Answered ' + String(item.content)}))})), port}

// Incident 2026-10-16: on a start whose preparation failed to activate, Control
// finished an open conversation as failed once loading ended without its
// program. That absence describes the host start, not the work: the execution
// waits with its input until its exact program returns or an explicit end.
for (const end of ['restored', 'cancelled', 'interrupted', 'deadline'] as const) test(`open work waits for its exact program across a start without it: ${end}`, async t => {
  const first = await setup([answering])
  const id = await first.control.start('main', undefined, [], limits)
  await first.control.pump()
  const target = first.control.view(id).target
  assert.equal(executionStatus(first.control.view(id)), 'idle')
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const absent = await setup([], new MemoryStore(records), first.clock)
  t.after(() => absent.control.close())
  absent.bindings.defer([target])()
  await absent.control.pump()
  assert.equal(absent.control.view(id).outcome, null, 'Loading ended without the program; the work is not ended by it')
  assert.equal(executionStatus(absent.control.view(id)), 'idle')
  await absent.control.send(id, {id: 'meanwhile', content: 'kept'})
  await absent.control.pump()
  assert.deepEqual(absent.control.view(id).ports[id]!.pending, ['meanwhile'], 'Input admitted while waiting is retained')
  assert.equal(absent.control.view(id).outcome, null)
  if (end === 'cancelled' || end === 'interrupted') {
    await absent.control[end === 'cancelled' ? 'cancel' : 'interrupt'](id)
    assert.equal(absent.control.view(id).outcome?.status, 'cancelled', 'The person can still stop waiting work')
    return
  }
  if (end === 'deadline') {
    absent.clock.time = limits.deadline
    await absent.control.pump()
    assert.equal(absent.control.view(id).outcome?.status, 'deadline', 'The execution keeps its own deadline')
    return
  }
  const waited = await Array.fromAsync(absent.store.read())
  await absent.control.close()
  const restored = await setup([answering], new MemoryStore(waited), first.clock)
  t.after(() => restored.control.close())
  await restored.control.pump()
  const view = restored.control.view(id)
  assert.equal(view.outcome, null)
  assert.equal(executionStatus(view), 'idle')
  assert.deepEqual(await restored.control.value(view.state!), ['kept'])
  assert.deepEqual((await restored.control.read(id)).records.filter(record => record.direction === 'output').map(record => record.content),
    ['Answered kept'], 'Input retained while waiting is answered once its program returns')
})

test('a waiting execution keeps its planned and dispatched calls for its own program', async t => {
  let effects = 0, recoveries = 0
  const operation = {id: 'effect', version: '1', tool: {definition: {name: 'effect', description: 'Exact retained operation'},
    execute: async (): Promise<ToolResult> => {effects++; return new Promise(() => {})},
    recover: async (): Promise<ToolResult> => {recoveries++; return {isError: false, content: 'Recovered'}}}}
  const later = {id: 'later', version: '1', tool: {definition: {name: 'later', description: 'Exact planned operation'},
    execute: async (): Promise<ToolResult> => {effects++; return {isError: false, content: 'Later'}}}}
  const parent = relay('main', ['effect', 'later'])
  const first = await setup([parent, operation])
  const hold = first.bindings.defer([targetOf(later)])
  const id = await first.control.start('main', undefined, ['effect', 'later'], limits)
  await first.control.pump()
  assert.deepEqual(first.control.view(id).calls.map(call => [call.dispatched, call.outcome]), [[true, null], [false, null]])
  const records = await Array.fromAsync(first.store.read())
  hold()
  await first.control.close()
  // Neither the program nor its operations are supplied on this start.
  const absent = await setup([], new MemoryStore(records), first.clock)
  t.after(() => absent.control.close())
  await absent.control.pump()
  assert.deepEqual(absent.control.view(id).calls.map(call => [call.dispatched, call.outcome]), [[true, null], [false, null]],
    'No refusal or unknown result is recorded on account of this host start')
  assert.equal(absent.control.view(id).outcome, null)
  const waited = await Array.fromAsync(absent.store.read())
  await absent.control.close()
  const restored = await setup([parent, operation, later], new MemoryStore(waited), first.clock)
  t.after(() => restored.control.close())
  assert.deepEqual(await restored.control.run(id), {status: 'completed', content: ['READY']})
  assert.equal(effects, 2, 'The dispatched effect is recovered, not repeated')
  assert.equal(recoveries, 1)
})

test('automatic host recovery waits until retained resources are ready', async t => {
  const entered = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>()
  let open = false, effects = 0
  const bindings = [relay('main', ['effect']), tool(async () => {
    assert.equal(open, true, 'Execution cannot race resource restoration')
    effects++
    return {isError: false, content: 'READY'}
  }, 'effect')]
  const f = await setup(bindings), machine = new Machine(f.control)
  const id = await machine.start('main', undefined, ['effect'], limits)
  const host = new Host(machine, {entry: {target: 'main', permissions: ['effect']}, token: 'h'.repeat(32),
    limits: {calls: 20, steps: 20, concurrency: 4, timeout: 10000}}, f.clock, [{name: 'restored',
      open: async () => {entered.resolve(); await ready.promise; open = true}, read: async () => null,
      send: async () => null, async *subscribe() {yield null}}])
  t.after(async () => {ready.resolve(); await host.close()})
  const listening = host.listen()
  await entered.promise
  await delay(10)
  assert.equal(effects, 0)
  assert.equal(machine.inspect(id).steps, 0)
  ready.resolve(); await listening
  for (let n = 0; n < 100 && !machine.inspect(id).outcome; n++) await delay(5)
  assert.equal(machine.inspect(id).outcome?.status, 'completed')
  assert.equal(effects, 1)
})

test('restart reconciles nested calls by their original identities without repeating accepted work', async () => {
  const receipts = new Map<string, ToolResult>(), recovered: string[] = []
  let writes = 0, finished = 0
  const operation: Tool = {definition: {name: 'operation', description: 'External idempotent operation'},
    async execute(args, call) {
      writes++
      receipts.set(call.id, {isError: false, content: args as {task: string}})
      return new Promise(() => {})
    },
    async recover(args, call) {
      assert.deepEqual(args, {task: 'retained'})
      recovered.push(call.id)
      return receipts.get(call.id)
    }}
  const bindings = [relay('main', ['finished', 'child']), relay('child', ['operation', 'operation']),
    tool(async () => {finished++; return {isError: false, content: 'DONE'}}, 'finished'),
    {id: 'operation', version: '1', tool: operation}]
  const first = await setup(bindings)
  const id = await first.control.start('main', undefined, bindings.map(b => b.id), limits)
  while (receipts.size < 2) {await first.control.pump(); await delay(1)}
  const calls = first.control.executions.flatMap(e => e.calls.map(c => c.id))
  const children = first.control.executions.map(e => e.id)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const next = await setup(bindings, new MemoryStore(records))
  assert.equal((await next.control.run(id)).status, 'completed')
  assert.equal(writes, 2)
  assert.equal(finished, 1)
  assert.deepEqual(recovered.sort(), [...receipts.keys()].sort())
  assert.deepEqual(next.control.executions.map(e => e.id), children)
  assert.deepEqual(next.control.executions.flatMap(e => e.calls.map(c => c.id)), calls)
  assert.ok(next.control.executions.flatMap(e => e.calls).filter(c => receipts.has(c.id)).every(c => c.recoveries === 1))
  assert.equal(next.control.unresolvedCalls.length, 0)
  const againRecords = await Array.fromAsync(next.store.read())
  await next.control.close()
  const again = await setup(bindings, new MemoryStore(againRecords))
  await again.control.run(id)
  assert.equal(recovered.length, 2, 'A committed recovery result is never reconciled again')
  await again.control.close()
})

test('recovery cannot invent a result or release an uncertain effect', async () => {
  for (const mode of ['absent', 'undefined', 'throw', 'invalid'] as const) {
    let executions = 0, recoveries = 0
    const operation: Tool = {definition: {name: 'effect', description: 'Effect'},
      async execute() {executions++; return new Promise(() => {})},
      ...(mode === 'absent' ? {} : {async recover() {
        recoveries++
        if (mode === 'throw') throw new Error('Recovery lookup failed')
        if (mode === 'invalid') return {} as ToolResult
        return undefined
      }})}
    const bindings = [relay('main', ['effect']), {id: 'effect', version: '1', tool: operation}]
    const first = await setup(bindings)
    const id = await first.control.start('main', undefined, ['effect'], limits)
    await first.control.pump()
    const records = await Array.fromAsync(first.store.read())
    await first.control.close()
    const next = await setup(bindings, new MemoryStore(records))
    await next.control.run(id)
    const call = next.control.view(id).calls[0]!
    assert.equal(call.outcome?.status, 'unknown', mode)
    assert.equal(next.control.unresolvedCalls.length, 1, mode)
    assert.equal(executions, 1, mode)
    assert.equal(recoveries, mode === 'absent' ? 0 : 1, mode)
    if (mode === 'throw') assert.match(JSON.stringify(await next.control.outcome(call.outcome!)), /Recovery lookup failed/)
    await next.control.close()
  }
})

test('recovery obeys cancellation, deadlines, exact binding and durable call allowance', async () => {
  for (const mode of ['cancel', 'deadline', 'binding', 'budget'] as const) {
    let recoveries = 0
    const operation = {id: 'effect', version: '1', tool: {definition: {name: 'effect', description: 'Effect'},
      async execute(): Promise<ToolResult> {return new Promise(() => {})},
      async recover() {recoveries++; return {isError: false, content: 'DONE'}}}}
    const bindings = [relay('main', ['effect']), operation]
    const first = await setup(bindings)
    const id = await first.control.start('main', undefined, ['effect'], {...limits, ...(mode === 'budget' ? {calls: 1} : {})})
    await first.control.pump()
    if (mode === 'cancel') await first.control.cancel(id)
    const records = await Array.fromAsync(first.store.read())
    await first.control.close()
    if (mode === 'binding') operation.version = '2'
    const next = await setup(bindings, new MemoryStore(records))
    if (mode === 'deadline') next.clock.time = limits.deadline
    await next.control.run(id)
    assert.equal(recoveries, 0, mode)
    assert.equal(next.control.unresolvedCalls.length, 1, mode)
    await next.control.close()
  }
})

test('a recovery marker must be durable before adapter IO and survives a lost acknowledgement', async () => {
  for (const after of [false, true]) {
    let recoveries = 0
    const bindings = [relay('main', ['effect']), {id: 'effect', version: '1', tool: {
      definition: {name: 'effect', description: 'Effect'},
      async execute(): Promise<ToolResult> {return new Promise(() => {})},
      async recover() {recoveries++; return {isError: false, content: 'RECOVERED'}}}}]
    const first = await setup(bindings)
    const id = await first.control.start('main', undefined, ['effect'], limits)
    await first.control.pump()
    const store = new FaultStore()
    for (const record of await Array.fromAsync(first.store.read())) {
      await store.inner.append(JSON.parse(record).commit.sequence, record)
    }
    await first.control.close()
    const second = await setup(bindings, store)
    store.failAt = second.history.revision; store.after = after
    await assert.rejects(second.control.pump(), /persistence|acknowledgement/)
    assert.equal(recoveries, 0)
    const records = await Array.fromAsync(store.read())
    await second.control.close()
    const third = await setup(bindings, new MemoryStore(records))
    assert.equal((await third.control.run(id)).status, 'completed')
    assert.equal(recoveries, 1)
    assert.equal(third.control.view(id).calls[0]!.recoveries, after ? 2 : 1)
    await third.control.close()
  }
})
