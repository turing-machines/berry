import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Services, type ServiceDriver } from '../machine/services.ts'
import { State } from '../machine/history/state.ts'
import { History } from '../machine/history/history.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { FaultStore, flush } from './helpers.ts'

test('component removal with a missing driver revokes intent without claiming the original process stopped', async () => {
  const store = new MemoryStore(), history = await History.open(store, () => 'component-removal')
  let starts = 0
  const driver: ServiceDriver = {name: 'owned', version: '1', recoverable: false, validate: async () => {},
    start: async () => {starts++; return {read: () => null, close: async () => {}}}}
  const first = new Services(new State(history), [driver], () => true)
  await first.start('Component service', 'owned', {}, true, 'one', undefined, undefined, {id: 'device', version: 1})
  const crash = await Array.fromAsync(store.read())
  await first.close(); await history.close()
  const reopened = await History.open(new MemoryStore(crash), () => 'unused'), state = new State(reopened)
  const removed = new Services(state, [], () => false)
  try {
    await removed.open()
    const record = (await removed.list() as {desired: string; status: string; reason: string}[])[0]!
    assert.equal(record.desired, 'stopped')
    assert.equal(record.status, 'unknown')
    assert.match(record.reason, /termination is unconfirmed/)
    assert.equal(starts, 1)
  } finally {await removed.close(); await reopened.close()}
})

test('resource observations report confirmed asynchronous exits from the owner without probing handles', async () => {
  const history = await History.open(new MemoryStore(), () => 'observations')
  const done = Promise.withResolvers<void>()
  let probes = 0
  const services = new Services(new State(history), [{name: 'process', version: '1', recoverable: false, validate: async () => {},
    start: async () => ({read: () => {probes++; return {status: 'running'}}, close: async () => {}, done: done.promise})}])
  try {
    await services.start('Worker', 'process', {secret: 'configuration'}, false, 'call')
    assert.equal((services.observe('call') as {status: string}).status, 'running')
    done.reject(new Error('Process exited with code 2'))
    for (let n = 0; n < 30 && (services.observe('call') as {status: string}).status === 'running'; n++) await flush()
    const ended = services.observe('call') as {status: string; reason: string}
    assert.equal(ended.status, 'failed')
    assert.equal(ended.reason, 'Process exited with code 2')
    assert.equal(services.observe('other'), undefined)
    assert.equal(JSON.stringify(ended).includes('configuration'), false)
    assert.equal(probes, 0)
  } finally {await services.close(); await history.close()}
})

test('durable service intent survives restart without blindly repeating an uncertain process', async () => {
  let starts = 0, stops = 0
  const driver: ServiceDriver = {name: 'process', version: '1', recoverable: false, validate: async () => {},
    start: async () => { starts++; return {read: () => ({alive: true}), close: async () => { stops++ }} }}
  const store = new MemoryStore(), history = await History.open(store, () => 'services')
  const first = new Services(new State(history), [driver])
  const record = await first.start('Worker', 'process', {}, true, 'one')
  assert.equal((await first.start('Worker', 'process', {}, true, 'one')).id, record.id)
  assert.equal(starts, 1)
  await assert.rejects(first.start('Changed', 'process', {}, true, 'one'), /another definition/)
  // Snapshot while running models abrupt loss of the owning host.
  const crash = await Array.fromAsync(store.read())
  await first.close(); assert.equal(stops, 1)
  const h2 = await History.open(new MemoryStore(crash), () => 'unused'), second = new Services(new State(h2), [driver])
  await second.open(); assert.equal(starts, 1)
  assert.equal((await second.list() as any[])[0].status, 'unknown')
  assert.equal((await second.stop(record.id)).status, 'unknown')
  await second.close(); await h2.close()
  // Orderly shutdown is different: physical cleanup was acknowledged.
  const h3 = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused')
  const third = new Services(new State(h3), [driver])
  await third.open(); assert.equal(starts, 2)
  await third.stop(record.id); await third.close(); await h3.close(); await history.close()
})

test('storage failure never precedes an external start, and driver changes do not hide uncertainty', async () => {
  for (const after of [false, true]) {
    let starts = 0
    const driver: ServiceDriver = {name: 'process', version: '1', recoverable: false, validate: async () => {},
      start: async () => { starts++; return {read: () => null, close: async () => {}} }}
    const store = new FaultStore(), history = await History.open(store, () => 'services'), services = new Services(new State(history), [driver])
    await services.open(); store.failAt = history.revision; store.after = after
    await assert.rejects(services.start('Worker', 'process', {}, true, 'one'), /Injected|unavailable/)
    assert.equal(starts, 0)
    await services.close()
    const restored = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused')
    const reopened = new Services(new State(restored), [{...driver, version: 'changed'}])
    await reopened.open()
    const rows = await reopened.list() as any[]
    assert.equal(rows.length, after ? 1 : 0)
    if (after) assert.equal(rows[0].status, 'unknown')
    assert.equal(starts, 0)
    await reopened.close(); await restored.close(); await history.close()
  }
})

test('recovery of a retained revocation closes only the authenticated original resource without accepting input', async () => {
  const store = new MemoryStore(), history = await History.open(store, () => 'revocation'), state = new State(history)
  let starts = 0, closed = 0, recovered: string | undefined
  const driver: ServiceDriver = {name: 'owned', version: '1', recoverable: false, validate: async () => {},
    start: async () => {starts++; return {read: () => null, close: async () => {throw new Error('Lost stop acknowledgement')}}},
    recover: async (_id, _configuration, _signal, desired) => {
      recovered = desired
      return {read: () => null, close: async () => {closed++}}
    }}
  const first = new Services(state, [driver]), receipt = await first.start('Owned', 'owned', {}, true, 'one')
  await assert.rejects(first.stop(receipt.id), /Lost stop acknowledgement/)
  const records = await Array.fromAsync(store.read())
  await first.close().catch(() => {}); await history.close()
  const reopened = await History.open(new MemoryStore(records), () => 'unused'), services = new Services(new State(reopened), [driver])
  try {
    await services.open()
    assert.equal(recovered, 'stopped')
    assert.equal(starts, 1)
    assert.equal(closed, 1)
    assert.equal((await services.list() as any[])[0].status, 'stopped')
  } finally {await services.close(); await reopened.close()}
})
