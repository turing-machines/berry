import { test } from 'node:test'
import assert from 'node:assert/strict'
import { History } from '../machine/history/history.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { Machine } from '../machine/machine.ts'
import { State } from '../machine/history/state.ts'
import { address } from '../machine/memory/value.ts'
import { Host } from '../composition/host.ts'
import type { StepHandler } from '../machine/control/step.ts'
import type { ToolResult } from '../machine/control/tool.ts'
import { FaultStore, TestClock, flush, limits, program, setup, tool } from './helpers.ts'

const once: StepHandler = ({ state, results }) => state === null
  ? { state: true, consume: [], calls: [{ target: 'echo', args: 'effect' }] }
  : { state, consume: results.map(result => result.id), calls: [], result: { status: 'completed', content: results.map(result => result.outcome.status) } }
const reason = 'Checked the external system; the previous worker is stopped and its operation is no longer running.'

test('owner reconciliation durably releases capacity without replacing unknown or repeating an effect', async t => {
  const store = new FaultStore()
  let effects = 0
  const bindings = [program(once), tool(async () => ({ isError: false, content: String(++effects) }))]
  const original = await setup(bindings, store, undefined, 1)
  const id = await original.control.start('main', undefined, ['echo'], limits)
  store.failAt = 3; store.after = true
  await assert.rejects(original.control.pump(), /lost acknowledgement/)
  await original.control.close()
  const restored = await setup(bindings, new MemoryStore(await Array.fromAsync(store.read())), undefined, 1)
  t.after(() => restored.control.close())
  const control = restored.control, call = control.view(id).calls[0]!
  assert.equal(effects, 0)
  assert.equal(control.unresolvedCalls[0]!.inFlight, false)
  // Reconcile before the first recovery pump: unknown and the owner's decision
  // must be admitted atomically, and the dependent step receives unknown once.
  await control.reconcile(call.id, reason)
  assert.equal(control.view(id).calls[0]!.outcome!.status, 'unknown')
  assert.deepEqual(control.view(id).inbox, [call.id])
  const revision = control.revision
  await control.reconcile(call.id, reason)
  assert.equal(control.revision, revision)
  await assert.rejects(control.reconcile(call.id, 'Different decision'), /different reason/)
  assert.deepEqual(await control.run(id), { status: 'completed', content: ['unknown'] })
  const accepted = control.view(id)
  const next = await control.start('main', undefined, ['echo'], limits)
  for (let i = 0; i < 8 && !control.view(next).outcome; i++) { await control.pump(); await flush() }
  assert.deepEqual(await control.outcome(control.view(next).outcome!), { status: 'completed', content: ['completed'] })
  assert.equal(effects, 1)
  const snapshot = (await control.export())
  const history = await History.open(new MemoryStore(), () => 'unused', { bundle: snapshot })
  const replay = (await Control.open(history, new Bindings(bindings), new TestClock(), 1))
  t.after(() => replay.close())
  assert.deepEqual(replay.view(id), accepted)
  assert.deepEqual(replay.unresolvedCalls, [])
  assert.deepEqual((await replay.export()), snapshot)
  await replay.reconcile(call.id, reason)
  assert.deepEqual((await replay.export()), snapshot)
  assert.equal(effects, 1)
})

test('reconciliation cannot release live work, unattempted calls, observed calls, or child executions', async t => {
  let finish!: (result: ToolResult) => void
  const bindings = [program(once), tool(() => new Promise(resolve => { finish = resolve }))]
  const { control } = await setup(bindings, undefined, undefined, 1)
  t.after(() => control.close())
  const id = await control.start('main', undefined, ['echo'], limits)
  await control.pump()
  const call = control.view(id).calls[0]!
  await assert.rejects(control.reconcile(call.id, ''), /reason/)
  await assert.rejects(control.reconcile(call.id, 'x'.repeat(4097)), /reason/)
  await assert.rejects(control.reconcile('missing', reason), /Unknown call/)
  await control.cancel(id)
  await assert.rejects(control.reconcile(call.id, reason), /still running/)
  const other = await control.start('main', undefined, ['echo'], limits)
  await control.pump()
  await assert.rejects(control.reconcile(control.view(other).calls[0]!.id, reason), /no unresolved attempt/)
  finish({ isError: false, content: 'late' })
  await flush()
  await assert.rejects(control.reconcile(call.id, reason), /no unresolved attempt/)
  assert.equal(control.view(id).outcome!.status, 'cancelled')
  const child = program(() => ({ state: null, consume: [], calls: [], result: { status: 'completed', content: [] } }), 'child')
  const nested = await setup([program(() => ({ state: null, consume: [], calls: [{ target: 'child', args: '' }] })), child])
  t.after(() => nested.control.close())
  const parent = await nested.control.start('main', undefined, ['child'], limits)
  await nested.control.pump()
  await assert.rejects(nested.control.reconcile(nested.control.view(parent).calls[0]!.id, reason), /no unresolved attempt/)
})

test('failed acknowledgement of owner reconciliation publishes nothing locally and replays exactly what was accepted', async t => {
  for (const after of [false, true]) {
    const store = new FaultStore(), bindings = [program(once), tool(() => new Promise(() => {}))]
    const first = await setup(bindings, store, undefined, 1)
    const id = await first.control.start('main', undefined, ['echo'], limits)
    await first.control.pump()
    await first.control.cancel(id)
    await first.control.close()
    const nextStore = new FaultStore()
    await nextStore.initialize((await Array.fromAsync(store.read())).map((record, sequence) => ({ sequence, record })))
    const next = await setup(bindings, nextStore, undefined, 1)
    const call = next.control.view(id).calls[0]!, before = next.control.view(id)
    nextStore.failAt = next.control.revision; nextStore.after = after
    await assert.rejects(next.control.reconcile(call.id, reason), /Injected/)
    assert.equal(next.control.available, false)
    assert.deepEqual(next.control.view(id), before)
    assert.equal(next.control.unresolvedCalls.length, 1)
    await next.control.close()
    const restored = await setup(bindings, new MemoryStore(await Array.fromAsync(nextStore.read())), undefined, 1)
    t.after(() => restored.control.close())
    assert.equal(restored.control.unresolvedCalls.length, after ? 0 : 1)
    assert.equal(restored.control.view(id).calls[0]!.reconciliation?.reason, after ? reason : undefined)
    assert.deepEqual(restored.control.view(id).outcome, before.outcome)
  }
})

test('authenticated owner HTTP can inspect and reconcile an unresolved attempt without exposing an agent tool', async t => {
  const store = new FaultStore(), bindings = [program(once), tool(() => new Promise(() => {}))]
  const first = await setup(bindings, store)
  const id = await first.control.start('main', undefined, ['echo'], limits)
  await first.control.pump()
  await first.control.cancel(id)
  await first.control.close()
  const restored = await setup(bindings, new MemoryStore(await Array.fromAsync(store.read())))
  const machine = new Machine(restored.control), token = 'owner-token-with-at-least-32-characters'
  const server = new Host(machine, { token, entry: { target: 'main', permissions: ['echo'] },
    limits: { calls: 20, steps: 20, concurrency: 1, timeout: 10000 } }, restored.clock)
  const url = await server.listen()
  t.after(() => server.close())
  const call = machine.unresolvedCalls[0]!.call
  const endpoint = `${url}/calls/${encodeURIComponent(call.id)}/reconcile`
  const denied = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason }) })
  assert.equal(denied.status, 401); await denied.text()
  assert.equal(machine.unresolvedCalls.length, 1)
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  assert.equal((await (await fetch(url + '/calls', { headers })).json()).length, 1)
  const accepted = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ reason }) })
  assert.equal(accepted.status, 200)
  assert.deepEqual(await accepted.json(), { unresolvedCalls: [] })
  assert.equal(machine.inspect(id).outcome!.status, 'cancelled')
  assert.deepEqual(machine.targets.map(target => target.id), ['main', 'echo'])
})

test('owner HTTP names the running machine work: idleness, unfinished executions, unresolved calls and costless Usage receipts with their calls', async t => {
  const store = new FaultStore(), bindings = [program(once), tool(() => new Promise(() => {}))]
  const first = await setup(bindings, store)
  const id = await first.control.start('main', undefined, ['echo'], limits)
  await first.control.pump()
  await first.control.cancel(id)
  await first.control.close()
  const restored = await setup(bindings, new MemoryStore(await Array.fromAsync(store.read())))
  const state = new State(restored.history), call = restored.control.view(id).calls[0]!
  await state.set('model-usage', 'total', 0, {usd: '0', completed: 0, unpriced: 0, outstanding: 1, since: 0})
  const receipt = await state.set('model-usage', address(call.id), 0, {connection: 'model', cost: null})
  const machine = new Machine(restored.control, undefined, state), token = 'owner-token-with-at-least-32-characters'
  const server = new Host(machine, { token, entry: { target: 'main', permissions: ['echo'] },
    limits: { calls: 20, steps: 20, concurrency: 1, timeout: 10000 } }, restored.clock)
  const url = await server.listen()
  t.after(() => server.close())
  const work = await (await fetch(url + '/machine/work', { headers: { authorization: `Bearer ${token}` } })).json()
  assert.equal(work.revision, machine.revision)
  assert.equal(work.idle, false, 'An unresolved call is work shutdown must not abandon')
  assert.equal(work.unresolvedCalls, 1)
  assert.deepEqual(work.executions, [], 'A cancelled execution is finished work')
  assert.equal(work.outstandingUsageReceipts.length, 1, 'Totals are not a receipt')
  assert.deepEqual({...work.outstandingUsageReceipts[0], call: {id: work.outstandingUsageReceipts[0].call.id, execution: work.outstandingUsageReceipts[0].call.execution}},
    {key: address(call.id), version: receipt.version, connection: 'model', call: {id: call.id, execution: id}})
  assert.equal((await fetch(url + '/machine/work')).status, 401)
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  assert.equal((await fetch(`${url}/calls/${encodeURIComponent(call.id)}/reconcile`, { method: 'POST', headers, body: JSON.stringify({ reason }) })).status, 200)
  const reconciled = await (await fetch(url + '/machine/work', { headers })).json()
  assert.deepEqual([reconciled.idle, reconciled.unresolvedCalls, reconciled.executions], [true, 0, []])
})

test('owner HTTP names the History identity through a revision, which later commits retain', async t => {
  const first = await setup([program(once), tool(() => new Promise(() => {}))])
  const state = new State(first.history), machine = new Machine(first.control, undefined, state), token = 'owner-token-with-at-least-32-characters'
  await state.set('user', 'document', 0, { text: 'Retain every word' })
  const server = new Host(machine, { token, entry: { target: 'main', permissions: ['echo'] },
    limits: { calls: 20, steps: 20, concurrency: 1, timeout: 10000 } }, first.clock)
  const url = await server.listen()
  t.after(() => server.close())
  const headers = { authorization: `Bearer ${token}` }, read = (path: string) => fetch(url + path, { headers })
  const revision = machine.revision, identity = await (await read(`/machine/history/${revision}`)).json()
  assert.deepEqual(identity, { machineId: 'test-machine', generation: 0, revision, head: address(first.history.at(revision - 1)) })
  await state.set('user', 'document', 1, { text: 'A later commit' })
  assert.deepEqual(await (await read(`/machine/history/${revision}`)).json(), identity, 'A later commit retains the earlier identity')
  assert.notEqual((await (await read(`/machine/history/${machine.revision}`)).json()).head, identity.head)
  for (const missing of ['0', String(machine.revision + 1)]) assert.equal((await read(`/machine/history/${missing}`)).status, 404)
  for (const invalid of ['-1', 'head', `${revision}?at=1`]) assert.equal((await read(`/machine/history/${invalid}`)).status, 400)
  assert.equal((await fetch(`${url}/machine/history/${revision}`)).status, 401)
})
