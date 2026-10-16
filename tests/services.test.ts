import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Services, type ServiceDriver } from '../machine/services.ts'
import { State } from '../machine/history/state.ts'
import { History } from '../machine/history/history.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { FaultStore, flush } from './helpers.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {isObject} from '../utils/object.ts'
const clock = new SystemClock()

test('a reconstructed service driver cannot substitute a different admitted implementation', async t => {
  const history = await History.open(new MemoryStore(), () => 'resolved-driver'), starts: string[] = []
  const driver = (version: string): ServiceDriver => ({name: 'process', version, recover: async () => ({stopped: {reason: 'Original fixture runtime ended'}}), validate: async () => {},
    start: async () => {starts.push(version); return {read: () => ({version}), close: async () => {}}}})
  const first = new Services(new State(history), [driver('original')], clock)
  const original = await first.start('Retained', 'process', {}, 'accepted')
  await first.close()
  const before = history.revision
  const services = new Services(new State(history), [driver('current')], clock, undefined, undefined, async (name, version) => {
    assert.equal(name, 'process'); assert.equal(version, 'original')
    return driver('another')
  })
  t.after(async () => {await services.close(); await history.close()})
  await services.open()
  const refused = (await services.record(original.id))!
  assert.equal(refused.status, 'failed')
  assert.match(refused.reason!, /differs from its original admission/)
  assert.equal(refused.binding, original.binding)
  assert.deepEqual(refused.configuration, original.configuration)
  assert.deepEqual(starts, ['original'])
  assert.equal(history.revision, before + 1, 'Only the local refusal is recorded; other services remain usable')
  const independent = await services.start('Independent', 'process', {}, 'independent')
  assert.equal(independent.status, 'running')
  assert.deepEqual(starts, ['original', 'current'])
})

test('retained driver versions resolve exactly without changing the current driver or replaying an old start', async t => {
  const history = await History.open(new MemoryStore(), () => 'retained-driver'), starts: string[] = []
  const driver = (version: string): ServiceDriver => ({name: 'process', version, recover: async () => ({stopped: {reason: 'Original fixture runtime ended'}}), validate: async () => {},
    start: async () => {starts.push(version); return {read: () => ({version}), close: async () => {}}}})
  const first = new Services(new State(history), [driver('old')], clock)
  await first.start('Old', 'process', {}, 'accepted')
  await first.close()
  const services = new Services(new State(history), [driver('current')], clock)
  services.retain(driver('old'))
  t.after(async () => {await services.close(); await history.close()})
  await services.open()
  // The orderly stopped service runs again, on its exact retained driver.
  const resumed = await services.start('Old', 'process', {}, 'accepted', undefined, undefined, undefined, undefined, 'old')
  assert.deepEqual([resumed.status, resumed.incarnation, resumed.binding], ['running', 1, 'old'])
  assert.deepEqual(starts, ['old', 'old'])
  await services.start('New', 'process', {}, 'new')
  await services.start('Exact', 'process', {}, 'exact', undefined, undefined, undefined, undefined, 'old')
  assert.deepEqual(starts, ['old', 'old', 'current', 'old'])
  await assert.rejects(services.start('Missing', 'process', {}, 'missing', undefined, undefined, undefined, undefined, 'missing'), /Unknown service driver/)
  assert.throws(() => services.retain({...driver('late'), name: 'unknown'}), /Cannot retain/)
  assert.deepEqual(starts, ['old', 'old', 'current', 'old'])
})

test('a driver retained after opening converges the services that waited for it', async t => {
  const history = await History.open(new MemoryStore(), () => 'late-driver'), starts: string[] = []
  const driver = (version: string): ServiceDriver => ({name: 'process', version, recover: async () => ({stopped: {reason: 'Original fixture runtime ended'}}), validate: async () => {},
    start: async () => {starts.push(version); return {read: () => ({version}), close: async () => {}}}})
  const first = new Services(new State(history), [driver('old')], clock)
  await first.start('Old', 'process', {}, 'accepted')
  await first.close()
  // An agent's delegated bindings retain the old driver only after Services opened.
  const services = new Services(new State(history), [driver('current')], clock)
  t.after(async () => {await services.close(); await history.close()})
  await services.open()
  services.retain(driver('old'))
  for (let i = 0; i < 300 && starts.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(starts, ['old', 'old'])
  const record = (await services.list()).find(item => isObject(item) && item.name === 'Old') as {status?: string; binding?: string} | undefined
  assert.deepEqual([record?.status, record?.binding], ['running', 'old'])
})

test('exact replacement joins the old owner, leaves copies alone and refuses competing replacements', async () => {
  const history = await History.open(new MemoryStore(), () => 'replacement'), events: string[] = []
  const driver: ServiceDriver = {name: 'http', version: '1', recover: async () => ({stopped: {reason: 'Original fixture runtime ended'}}), validate: async configuration => {
    if (configuration === 'invalid') throw new Error('Invalid configuration')
  }, start: async id => {events.push('start:' + id); return {read: () => null, close: async () => {events.push('stop:' + id)}}}}
  const services = new Services(new State(history), [driver], clock)
  try {
    assert.equal(services.resident, false)
    const old = await services.start('Same program', 'http', {}, 'old')
    assert.equal(services.resident, true)
    const copy = await services.start('Same program', 'http', {}, 'copy')
    await assert.rejects(services.start('New', 'http', 'invalid', 'bad', undefined, undefined, undefined, old.id), /Invalid configuration/)
    assert.equal((services.observe('old') as any).status, 'running')
    const results = await Promise.allSettled(['next', 'competing'].map(id => services.start('New', 'http', {}, id, undefined, undefined, undefined, old.id)))
    assert.equal(results[0]!.status, 'fulfilled'); assert.equal(results[1]!.status, 'rejected')
    const next = (results[0] as PromiseFulfilledResult<Awaited<ReturnType<Services['start']>>>).value
    assert.equal(next.replaces, old.id)
    assert.deepEqual(events, ['start:' + old.id, 'start:' + copy.id, 'stop:' + old.id, 'start:' + next.id])
    assert.equal((services.observe('copy') as any).status, 'running')
    assert.deepEqual(await services.start('New', 'http', {}, 'next', undefined, undefined, undefined, old.id), next)
    await assert.rejects(services.start('New', 'http', {}, 'next', undefined, undefined, undefined, copy.id), /another definition/)
    assert.equal(events.length, 4, 'Lost-acknowledgement retries never restart or stop another copy')
    await services.stop(copy.id)
    assert.equal(services.resident, true)
    await services.stop(next.id)
    assert.equal(services.resident, false)
  } finally {await services.close(); await history.close()}
})

test('unconfirmed replacement cleanup blocks launch and a failed successor never revives the old run', async () => {
  for (const stopFails of [true, false]) {
    const store = new MemoryStore(), history = await History.open(store, () => 'failure'), starts: string[] = []
    const driver: ServiceDriver = {name: 'process', version: '1', validate: async () => {},
      start: async id => {starts.push(id); if (starts.length > 1) throw new Error('New program failed'); return {read: () => null,
        close: async () => {if (stopFails) throw new Error('Stop acknowledgement lost')}}}}
    const services = new Services(new State(history), [driver], clock)
    try {
      const old = await services.start('Old', 'process', {}, 'old')
      const replace = () => services.start('Next', 'process', {}, 'next', undefined, undefined, undefined, old.id)
      if (stopFails) {
        await assert.rejects(replace(), /Stop acknowledgement lost/)
        assert.equal(starts.length, 1)
        assert.equal((services.observe('old') as any).status, 'unknown')
        await assert.rejects(replace(), /not confirmed/)
      } else {
        assert.equal((await replace()).status, 'failed')
        assert.equal((services.observe('old') as any).status, 'stopped')
        assert.equal(starts.length, 2)
      }
      const retained = await Array.fromAsync(store.read())
      const reopened = await History.open(new MemoryStore(retained), () => 'unused')
      const recovered = new Services(new State(reopened), [driver], clock)
      await recovered.open()
      assert.equal(starts.length, stopFails ? 1 : 2, 'Recovery never restarts the stopped predecessor or a failed replacement')
      await recovered.close(); await reopened.close()
    } finally {
      if (stopFails) await assert.rejects(services.close(), /cleanup is unconfirmed/)
      else await services.close()
      await history.close()
    }
  }
})

test('component removal with a missing driver revokes intent without claiming the original process stopped', async () => {
  const store = new MemoryStore(), history = await History.open(store, () => 'component-removal')
  let starts = 0
  const driver: ServiceDriver = {name: 'owned', version: '1', validate: async () => {},
    start: async () => {starts++; return {read: () => null, close: async () => {}}}}
  const first = new Services(new State(history), [driver], clock, () => true)
  const original = await first.start('Component service', 'owned', {}, 'one', undefined, undefined, {id: 'device', version: 1})
  const crash = await Array.fromAsync(store.read())
  await first.close(); await history.close()
  const reopened = await History.open(new MemoryStore(crash), () => 'unused'), state = new State(reopened)
  const removed = new Services(state, [], clock, () => false)
  try {
    await removed.open()
    await removed.record(original.id)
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
  const services = new Services(new State(history), [{name: 'process', version: '1', validate: async () => {},
    start: async () => ({read: () => {probes++; return {status: 'running'}}, close: async () => {}, done: done.promise})}], clock)
  try {
    await services.start('Worker', 'process', {secret: 'configuration'}, 'call')
    assert.equal((services.observe('call') as {status: string}).status, 'running')
    done.reject(new Error('Process exited with code 2'))
    for (let n = 0; n < 30 && (services.observe('call') as {status: string}).status === 'running'; n++) await flush()
    const ended = services.observe('call') as {status: string; reason: string}
    assert.equal(ended.status, 'failed')
    assert.equal(ended.reason, 'Process exited with code 2. Services restarts it in 1 s')
    assert.equal(services.observe('other'), undefined)
    assert.equal(JSON.stringify(ended).includes('configuration'), false)
    assert.equal(probes, 0)
  } finally {await services.close(); await history.close()}
})

test('durable service intent survives restart without blindly repeating an uncertain process', async () => {
  let starts = 0, stops = 0
  const driver: ServiceDriver = {name: 'process', version: '1', validate: async () => {},
    start: async () => { starts++; return {read: () => ({alive: true}), close: async () => { stops++ }} }}
  const store = new MemoryStore(), history = await History.open(store, () => 'services')
  const first = new Services(new State(history), [driver], clock)
  const record = await first.start('Worker', 'process', {}, 'one')
  assert.equal((await first.start('Worker', 'process', {}, 'one')).id, record.id)
  assert.equal(starts, 1)
  await assert.rejects(first.start('Changed', 'process', {}, 'one'), /another definition/)
  // Snapshot while running models abrupt loss of the owning host.
  const crash = await Array.fromAsync(store.read())
  await first.close(); assert.equal(stops, 1)
  const h2 = await History.open(new MemoryStore(crash), () => 'unused'), second = new Services(new State(h2), [driver], clock)
  await second.open(); await second.record(record.id); assert.equal(starts, 1)
  assert.equal((await second.list() as any[])[0].status, 'unknown')
  assert.equal((await second.stop(record.id)).status, 'unknown')
  await second.close(); await h2.close()
  // Orderly shutdown is different: physical cleanup was acknowledged.
  const h3 = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused')
  const third = new Services(new State(h3), [driver], clock)
  await third.open(); await third.record(record.id); assert.equal(starts, 2)
  await third.stop(record.id); await third.close(); await h3.close(); await history.close()
})

test('storage failure never precedes an external start, and driver changes do not hide uncertainty', async () => {
  for (const after of [false, true]) {
    let starts = 0
    const driver: ServiceDriver = {name: 'process', version: '1', validate: async () => {},
      start: async () => { starts++; return {read: () => null, close: async () => {}} }}
    const store = new FaultStore(), history = await History.open(store, () => 'services'), services = new Services(new State(history), [driver], clock)
    await services.open(); store.failAt = history.revision; store.after = after
    await assert.rejects(services.start('Worker', 'process', {}, 'one'), /Injected|unavailable/)
    assert.equal(starts, 0)
    await services.close()
    const restored = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused')
    const reopened = new Services(new State(restored), [{...driver, version: 'changed'}], clock)
    await reopened.open()
    const original = reopened.observe('one') as {id: string} | undefined
    if (original) await reopened.record(original.id)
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
  const driver: ServiceDriver = {name: 'owned', version: '1', validate: async () => {},
    start: async () => {starts++; return {read: () => null, close: async () => {throw new Error('Lost stop acknowledgement')}}},
    recover: async (_id, _configuration, _signal, desired) => {
      recovered = desired
      return {read: () => null, close: async () => {closed++}}
    }}
  const first = new Services(state, [driver], clock), receipt = await first.start('Owned', 'owned', {}, 'one')
  await assert.rejects(first.stop(receipt.id), /Lost stop acknowledgement/)
  const records = await Array.fromAsync(store.read())
  await first.close().catch(() => {}); await history.close()
  const reopened = await History.open(new MemoryStore(records), () => 'unused'), services = new Services(new State(reopened), [driver], clock)
  try {
    await services.open()
    await services.record(receipt.id)
    assert.equal(recovered, 'stopped')
    assert.equal(starts, 1)
    assert.equal(closed, 1)
    assert.equal((await services.list() as any[])[0].status, 'stopped')
  } finally {await services.close(); await reopened.close()}
})
