import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Services, type ServiceDriver} from '../machine/services.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
const clock = new SystemClock()

test('endpoint access is independent of views and optional ingress; route detachment never stops a service', async t => {
  const history = await History.open(new MemoryStore(), () => 'endpoint')
  let stops = 0, starts = 0, end!: () => void
  const source = {protocol: 'http' as const, url: 'http://127.0.0.1:4187/'}
  const driver: ServiceDriver = {name: 'process', version: 'original', validate: async () => {},
    start: async () => {starts++; return {endpoint: source, read: () => ({state: 'running'}),
      done: new Promise<void>(resolve => {end = resolve}), close: async () => {stops++; end()}}}}
  const services = new Services(new State(history), [driver], clock)
  t.after(async () => {await services.close(); await history.close()})
  const record = await services.start('Private API', 'process', {}, 'start')
  assert.deepEqual(await services.read(record.id), {state: 'running'}, 'An HTTP API needs no graphical publication')
  const route = new AbortController(), first = await services.endpoint(record.id, route.signal)
  source.url = 'http://127.0.0.1:9000/'
  assert.equal(first.endpoint.url, 'http://127.0.0.1:4187/', 'A supplier cannot redirect an already acquired endpoint')
  route.abort()
  assert.equal(first.signal.aborted, true)
  assert.equal(stops, 0); assert.equal((await services.record(record.id))?.status, 'running')
  const second = await services.endpoint(record.id, t.signal)
  assert.equal(second.signal.aborted, false)
  await services.restart(record.id)
  assert.equal(second.signal.aborted, true, 'An old route cannot cross process incarnations')
  const replacement = await services.endpoint(record.id, t.signal)
  assert.equal(replacement.incarnation, 1); assert.equal(replacement.endpoint.url, source.url)
  assert.equal(starts, 2); assert.equal(stops, 1)
  end(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(replacement.signal.aborted, true, 'Natural completion withdraws the original endpoint too')
  await assert.rejects(services.endpoint(record.id, t.signal), /unavailable/)
})

test('retained URLs and malformed supplier endpoints do not become routing authority', async t => {
  const history = await History.open(new MemoryStore(), () => 'endpoint-validation')
  let released = 0
  const driver: ServiceDriver = {name: 'process', version: 'original', validate: async () => {},
    start: async (_id, configuration) => ({...(configuration as object), read: () => ({url: 'http://127.0.0.1:4187/'}), close: async () => {released++}})}
  const services = new Services(new State(history), [driver], clock)
  t.after(async () => {await services.close(); await history.close()})
  const ordinary = await services.start('Observation only', 'process', {}, 'observation')
  await assert.rejects(services.endpoint(ordinary.id, t.signal), /unavailable/)
  const invalid = await services.start('Invalid', 'process', {endpoint: {protocol: 'http', url: 'http://owner:credential@localhost/'}}, 'invalid')
  assert.equal(invalid.status, 'failed'); assert.equal(released, 1, 'Malformed acquired resources still join cleanup')
  await assert.rejects(services.endpoint(invalid.id, t.signal), /unavailable/)
})
