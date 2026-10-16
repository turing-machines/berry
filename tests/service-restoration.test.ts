import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Services, ServiceUncertain, type ServiceDriver} from '../machine/services.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {address} from '../machine/memory/value.ts'
import {SystemClock} from '../adapters/clock/system.ts'
const clock = new SystemClock()

test('orderly host restoration creates a new incarnation without reusing the old process receipt', async t => {
  const history = await History.open(new MemoryStore(), () => 'restoration')
  const starts: string[] = []
  const driver: ServiceDriver = {name: 'process', version: 'original', validate: async () => {},
    start: async id => {starts.push(id); return {read: () => null, close: async () => {}}}}
  const state = new State(history), first = new Services(state, [driver], clock)
  const original = await first.start('Website', 'process', {}, 'original-call')
  await first.close()
  const second = new Services(state, [driver], clock)
  t.after(async () => {await second.close(); await history.close()})
  await second.open()
  const restored = (await second.record(original.id))!
  assert.deepEqual(starts, [original.id, original.id + '/incarnation/1'])
  assert.equal(restored.id, original.id)
  assert.equal(restored.incarnation, 1)
  assert.equal(restored.status, 'running')
  assert.deepEqual(await second.start('Website', 'process', {}, 'original-call'), restored)
  assert.equal(starts.length, 2, 'A repeated original Tool receipt must not start another incarnation')
})

// A retained record from an earlier release may still carry restore:false.
// An application service is permanent whatever it says; a component's own use
// that declared it, a connection opened for one call, stays temporary.
for (const retired of [undefined, {restore: false}, {restore: false, component: {id: 'connector', version: 1}}]) test(`confirmed termination restarts retained intent: ${JSON.stringify(retired ?? {})}`, async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'recovery')
  const starts: string[] = [], recovered: string[] = []
  const driver: ServiceDriver = {name: 'process', version: 'original', validate: async () => {},
    start: async id => {starts.push(id); return {read: () => null, close: async () => {}}},
    recover: async id => {recovered.push(id); return {stopped: {reason: 'Original execution environment terminated', exitCode: null}}}}
  const first = new Services(new State(history), [driver], clock, () => true)
  const original = await first.start('Website', 'process', {}, 'original-call')
  const crashed = await Array.fromAsync(store.read())
  await first.close(); await history.close()
  // The crash image as an earlier release retained it.
  const restoredHistory = await History.open(new MemoryStore(crashed), () => 'unused'), state = new State(restoredHistory)
  const held = await state.get('machine.services', 'entries')
  await state.set('machine.services', 'entries', held.version, (held.value as object[]).map(service => ({...service, ...retired})) as never)
  const second = new Services(state, [driver], clock, () => true)
  t.after(async () => {await second.close(); await restoredHistory.close()})
  await second.open()
  const result = (await second.record(original.id))!
  const temporary = retired?.component !== undefined
  assert.deepEqual(recovered, [original.id])
  assert.equal(result.id, original.id)
  assert.equal('restore' in result, false, 'The retired field is not carried forward')
  assert.deepEqual([result.desired, result.status], temporary ? ['stopped', 'stopped'] : ['running', 'running'])
  assert.deepEqual(starts, temporary ? [original.id] : [original.id, original.id + '/incarnation/1'])
  if (temporary) assert.deepEqual(result.result, {reason: 'Original execution environment terminated', exitCode: null})
})

test('lost recovery evidence never authorizes a new incarnation', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'uncertain')
  let starts = 0
  const driver: ServiceDriver = {name: 'process', version: 'original', validate: async () => {},
    start: async () => {starts++; return {read: () => null, close: async () => {}}},
    recover: async () => {throw new ServiceUncertain('The original owner cannot be reached')}}
  const first = new Services(new State(history), [driver], clock)
  const original = await first.start('Website', 'process', {}, 'original-call')
  const crashed = await Array.fromAsync(store.read())
  await first.close(); await history.close()
  const restoredHistory = await History.open(new MemoryStore(crashed), () => 'unused')
  const second = new Services(new State(restoredHistory), [driver], clock)
  t.after(async () => {await second.close(); await restoredHistory.close()})
  await second.open()
  assert.equal((await second.record(original.id))?.status, 'unknown')
  await assert.rejects(second.restart(original.id), /termination is unavailable/)
  assert.equal(starts, 1)
})

test('operator reconciliation records termination without launch, preserves History and fences a later incarnation', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'operator-recovery')
  let starts = 0
  const driver: ServiceDriver = {name: 'process', version: 'original', validate: async () => {},
    start: async () => {starts++; return {read: () => null, close: async () => {}}},
    recover: async () => {throw new ServiceUncertain('The predecessor has no boot evidence')}}
  const first = new Services(new State(history), [driver], clock)
  const original = await first.start('Website', 'process', {}, 'original-call')
  await assert.rejects(first.reconcile(original.id, 0, 'Cannot override a live acquired owner'), /unacquired/)
  const crashed = await Array.fromAsync(store.read())
  await first.close(); await history.close()
  const restoredHistory = await History.open(new MemoryStore(crashed), () => 'unused')
  const state = new State(restoredHistory), second = new Services(state, [driver], clock)
  t.after(async () => {await second.close(); await restoredHistory.close()})
  await second.open()
  await second.record(original.id)
  const unknown = await state.get('machine.services', 'entries')
  await assert.rejects(second.reconcile(original.id, 1, 'Wrong incarnation'), /original incarnation/)
  await assert.rejects(second.reconcile(original.id, 0, ''), /explanation/)
  await assert.rejects(second.resume(original.id), /stopped/)
  const reason = 'Operator confirmed that the original local machine was rebooted'
  const receipt = await second.reconcile(original.id, 0, reason)
  assert.equal(receipt.desired, 'stopped'); assert.equal(receipt.status, 'stopped')
  assert.deepEqual(receipt.result, {reconciliation: {incarnation: 0, reason}})
  assert.equal(starts, 1, 'A termination assertion never launches anything')
  assert.deepEqual(await second.reconcile(original.id, 0, reason), receipt)
  assert.deepEqual(await restoredHistory.value(address(unknown.value)), unknown.value)
  const resumed = await second.resume(original.id)
  assert.equal(resumed.id, original.id); assert.equal(resumed.incarnation, 1)
  assert.equal(resumed.status, 'running'); assert.equal(starts, 2)
  await assert.rejects(second.reconcile(original.id, 0, reason), /original incarnation/)
  await assert.rejects(second.resume(original.id), /stopped/)
  assert.equal(starts, 2)
})
