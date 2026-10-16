import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {Services, type ServiceDriver} from '../machine/services.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {compose} from '../composition/compose.ts'
import {Host} from '../composition/host.ts'
import {Hosting} from '../composition/hosting.ts'
const clock = new SystemClock()

test('one pending restoration does not block retained inspection or another service', {timeout: 10000}, async t => {
  const history = await History.open(new MemoryStore(), () => 'independent-services')
  const state = new State(history)
  const driver: ServiceDriver = {name: 'process', version: 'original', validate: async () => {},
    start: async () => ({read: () => ({ready: true}), close: async () => {}})}
  const first = new Services(state, [driver], clock)
  const slow = await first.start('Slow', 'process', {slow: true}, 'slow')
  const fast = await first.start('Fast', 'process', {}, 'fast')
  await first.close()
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const second = new Services(state, [{...driver, start: async (_id, configuration, signal) => {
    if ((configuration as {slow?: boolean}).slow) {
      entered.resolve()
      await finish.promise
      signal.throwIfAborted()
    }
    return {read: () => ({ready: true}), close: async () => {}}
  }}], clock)
  const opening = second.open()
  const operations: Promise<unknown>[] = []
  t.after(async () => {
    finish.resolve(); await opening.catch(() => {}); await Promise.allSettled(operations)
    await second.close(); await history.close()
  })
  await entered.promise
  const inspected = second.record(fast.id), listed = second.list()
  const started = second.start('Independent', 'process', {}, 'independent')
  operations.push(inspected, listed, started)
  const result = await Promise.race([Promise.all([inspected, listed, started]), delay(1000, 'blocked' as const, {ref: false})])
  assert.notEqual(result, 'blocked', 'A held driver is not a dependency of another service or the retained list')
  if (result === 'blocked') return
  assert.equal(result[0]?.status, 'running')
  assert.ok(result[1].some(record => (record as {id: string}).id === slow.id))
  assert.equal(result[2].status, 'running')
  assert.deepEqual(await second.read(fast.id), {ready: true})
})

test('concurrent independent admission still reserves at most eight running services', async t => {
  const history = await History.open(new MemoryStore(), () => 'service-capacity')
  let starts = 0
  const services = new Services(new State(history), [{name: 'process', version: 'original',
    validate: async () => {await new Promise<void>(resolve => setImmediate(resolve))},
    start: async () => {starts++; return {read: () => null, close: async () => {}}}}], clock)
  t.after(async () => {await services.close(); await history.close()})
  const result = await Promise.allSettled(Array.from({length: 9}, (_, index) => services.start('Worker ' + index, 'process', {}, 'request-' + index)))
  assert.equal(result.filter(item => item.status === 'fulfilled').length, 8)
  assert.equal(starts, 8, 'Capacity must be reserved before any ninth external start')
  assert.equal(result.filter(item => item.status === 'rejected').length, 1)
})

for (const accepted of [false, true]) test(`a ${accepted ? 'lost' : 'refused'} write prevents queued independent starts`, async t => {
  const history = await History.open(new MemoryStore(), () => 'service-write-failure')
  const state = new State(history)
  let writes = 0, starts = 0
  const services = new Services({get: state.get.bind(state), set: async (...args) => {
    writes++
    if (accepted) await state.set(...args)
    throw new Error('Controlled write acknowledgement failure')
  }}, [{name: 'process', version: 'original', validate: async () => {},
    start: async () => {starts++; return {read: () => null, close: async () => {}}}}], clock)
  t.after(async () => {await services.close(); await history.close()})
  const result = await Promise.allSettled(['one', 'two'].map(id => services.start(id, 'process', {}, id)))
  assert.equal(result.filter(item => item.status === 'rejected').length, 2)
  assert.equal(writes, 1, 'An unconfirmed journal head cannot authorize another write')
  assert.equal(starts, 0, 'No resource is created before its intent is acknowledged')
})

test('cancelling an endpoint or IO waiter does not cancel the original restoration', {timeout: 10000}, async t => {
  const history = await History.open(new MemoryStore(), () => 'service-waiters')
  const state = new State(history), driver: ServiceDriver = {name: 'process', version: 'original', validate: async () => {},
    start: async () => ({read: () => null, close: async () => {}})}
  const first = new Services(state, [driver], clock), original = await first.start('Slow', 'process', {}, 'original')
  await first.close()
  const entered = Promise.withResolvers<AbortSignal>(), finish = Promise.withResolvers<void>()
  let closes = 0
  const second = new Services(state, [{...driver, start: async (_id, _configuration, signal) => {
    entered.resolve(signal); await finish.promise
    return {read: () => null, endpoint: {protocol: 'http', url: 'http://127.0.0.1:12345/'}, close: async () => {closes++}}
  }}], clock)
  t.after(async () => {finish.resolve(); await second.close(); await history.close()})
  await second.open()
  const source = await entered.promise, endpoint = new AbortController(), io = new AbortController()
  const cancelled = new Error('The individual consumer cancelled')
  const waiting = [second.endpoint(original.id, endpoint.signal), second.io(original.id, io.signal)]
    .map(operation => assert.rejects(operation, error => error === cancelled))
  endpoint.abort(cancelled); io.abort(cancelled)
  const result = await Promise.race([Promise.all(waiting).then(() => true), delay(1000, false, {ref: false})])
  assert.equal(result, true, 'Consumer cancellation must not wait for the shared driver')
  assert.equal(source.aborted, false)
  finish.resolve()
  const use = await second.endpoint(original.id, new AbortController().signal)
  assert.equal(use.endpoint.url, 'http://127.0.0.1:12345/')
  assert.equal(use.incarnation, 1)
  await second.close()
  assert.equal(closes, 1)
})

test('shutdown withdraws and joins every independent admitted opening exactly once', {timeout: 10000}, async t => {
  const history = await History.open(new MemoryStore(), () => 'parallel-shutdown')
  const finish = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>()
  const signals: AbortSignal[] = [], released: string[] = []
  const services = new Services(new State(history), [{name: 'process', version: 'original', validate: async () => {},
    start: async (id, _configuration, signal) => {
      signals.push(signal); if (signals.length === 2) entered.resolve()
      await finish.promise
      return {read: () => null, close: async () => {released.push(id)}}
    }}], clock)
  const pending = ['one', 'two'].map(id => services.start(id, 'process', {}, id))
  t.after(async () => {finish.resolve(); await Promise.allSettled(pending); await services.close(); await history.close()})
  await entered.promise
  const closing = services.close()
  assert.ok(signals.every(signal => signal.aborted))
  finish.resolve()
  const records = await Promise.all(pending)
  await closing
  assert.deepEqual(records.map(record => record.status), ['stopped', 'stopped'])
  assert.equal(new Set(released).size, 2)
  assert.equal(released.length, 2)
})

test('the real services HTTP channel stays readable during retained driver restoration', {timeout: 10000}, async t => {
  const machine = await compose(new MemoryStore(), [], 1), clock = new SystemClock()
  const driver: ServiceDriver = {name: 'process', version: 'original', validate: async () => {},
    start: async () => ({read: () => ({ready: true}), close: async () => {}})}
  const original = new Services(machine.state!, [driver], clock)
  const receipt = await original.start('Retained slow service', 'process', {}, 'original')
  await original.close()
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const hosting = new Hosting(machine, clock, [{...driver, start: async () => {
    entered.resolve(); await finish.promise
    return {read: () => ({ready: true}), close: async () => {}}
  }}])
  const token = 's'.repeat(32), host = new Host(machine, {token, limits: {calls: 4, steps: 12, concurrency: 1, timeout: 10000}}, clock, [hosting.resource])
  const listening = host.listen(0)
  t.after(async () => {finish.resolve(); await listening.catch(() => {}); await host.close()})
  const url = await listening
  await entered.promise
  const response = await fetch(url + '/resources/services', {headers: {authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(1000)})
  assert.equal(response.status, 200)
  const document = await response.json() as {items: {id: string; status: string; observation?: unknown}[]}
  const pending = document.items.find(item => item.id === receipt.id)
  assert.equal(pending?.status, 'starting')
  assert.equal(pending?.observation, undefined, 'A pending acquisition cannot manufacture a live observation')
})

test('listing pending restoration does not begin another driver inspection', {timeout: 10000}, async t => {
  const history = await History.open(new MemoryStore(), () => 'pending-observation'), state = new State(history)
  const driver: ServiceDriver = {name: 'process', version: 'original', validate: async () => {},
    start: async () => ({read: () => null, close: async () => {}})}
  const first = new Services(state, [driver], clock)
  await first.start('Service', 'process', {}, 'one'); await first.close()
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let inspections = 0
  const second = new Services({get: state.get.bind(state), set: async (...args) => {
    entered.resolve(); await finish.promise; return state.set(...args)
  }}, [{...driver, inspect: async () => {inspections++; await finish.promise; return null}}], clock)
  t.after(async () => {finish.resolve(); await second.close(); await history.close()})
  await second.open(); await entered.promise
  const result = await Promise.race([second.list(), delay(1000, 'blocked' as const, {ref: false})])
  assert.notEqual(result, 'blocked', 'Read access must not create another wait behind pending acquisition')
  assert.equal(inspections, 0)
})

test('a component withdrawn after intent admission cannot dispatch its pending service', {timeout: 10000}, async t => {
  const history = await History.open(new MemoryStore(), () => 'withdrawn-service')
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let selected = true, starts = 0, services: Services
  services = new Services(new State(history), [{name: 'process', version: 'original', validate: async () => {
    if (services.observe('original')) {entered.resolve(); await finish.promise}
  }, start: async () => {starts++; return {read: () => null, close: async () => {}}}}], clock, () => selected)
  const pending = services.start('Component service', 'process', {}, 'original', undefined, undefined, {id: 'component', version: 1})
  t.after(async () => {finish.resolve(); await pending; await services.close(); await history.close()})
  await entered.promise
  selected = false; finish.resolve()
  const result = await pending
  assert.equal(result.status, 'failed')
  assert.match(result.reason!, /Component selection is unavailable/)
  assert.equal(starts, 0)
})
