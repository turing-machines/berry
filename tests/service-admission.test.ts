import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Services, type ServiceDriver} from '../machine/services.ts'
import {State} from '../machine/history/state.ts'
import {History} from '../machine/history/history.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import type {Json} from '../machine/memory/value.ts'
import {compose} from '../composition/compose.ts'
import {Hosting} from '../composition/hosting.ts'
import type {HostedServiceDriver} from '../machine/service-driver.ts'
import {TestClock} from './helpers.ts'
import {SystemClock} from '../adapters/clock/system.ts'
const clock = new SystemClock()

test('service admission captures caller configuration before opening or queueing', async t => {
  const history = await History.open(new MemoryStore(), () => 'service-input')
  const observed: Json[] = []
  const services = new Services(new State(history), [{name: 'process', version: '1',
    validate: async () => {}, start: async (_id, configuration) => {
      observed.push(configuration)
      return {read: () => null, close: async () => {}}
    }}], clock, owner => owner.id === 'original')
  t.after(async () => {await services.close(); await history.close()})
  const configuration = {command: 'original'}, component = {id: 'original', version: 1}
  const pending = services.start('Worker', 'process', configuration, 'one', undefined, undefined, component)
  configuration.command = 'replacement'
  component.id = 'replacement'
  const accepted = await pending
  assert.deepEqual(accepted.configuration, {command: 'original'})
  assert.deepEqual(accepted.component, {id: 'original', version: 1})
  assert.deepEqual(observed, [{command: 'original'}])
})

test('service implementations pin their executable surface for current and retained versions', async t => {
  const history = await History.open(new MemoryStore(), () => 'service-implementation')
  const events: string[] = []
  const driver = (version: string) => ({name: 'process', version, validate: async () => {},
    start: async () => {events.push(version); return {read: () => null, close: async () => {}}}} satisfies ServiceDriver)
  const current = driver('current'), prior = driver('prior')
  const services = new Services(new State(history), [current], clock)
  services.retain(prior)
  t.after(async () => {await services.close(); await history.close()})
  current.start = prior.start = async () => {events.push('replacement'); return {read: () => null, close: async () => {}}}
  await services.start('Current', 'process', {}, 'one')
  await services.start('Prior', 'process', {}, 'two', undefined, undefined, undefined, undefined, 'prior')
  assert.deepEqual(events, ['current', 'prior'])
})

test('hosted self-delegation pins its owner without activating a parallel predecessor implementation', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  const connected: string[] = [], prepared: string[] = []
  const driver = (version: string): HostedServiceDriver => ({name: 'fixture', version,
    definition: {name: 'start_fixture', description: 'Original schema', input: {type: 'object'}},
    connect() {assert.ok(!connected.includes(version)); connected.push(version)},
    delegated() {return {driver: this, configuration: {version}}},
    prepare: async input => {prepared.push(version); return input},
    validate: async () => {}, start: async () => ({read: () => null, close: async () => {}})})
  const previous = driver('prior'), current = {...driver('current'), predecessors: [previous]}
  const hosting = new Hosting(machine, new TestClock(), [current])
  t.after(async () => {await hosting.close(); await machine.close()})
  assert.deepEqual(connected, ['current'])
  current.prepare = async () => assert.fail('An admitted authoring method cannot be replaced')
  Object.assign(current.definition!, {description: 'Changed schema'})
  const initial = (await hosting.delegated([])).bindings.find(binding => binding.id === 'start_fixture')!
  for (const captured of [undefined, {implementation: 'hosting-v1', driver: 'prior', definition: {name: 'start_fixture'}}]) {
    const selected = await hosting.delegated([], captured)
    selected.activate!()
    const binding = selected.bindings.find(binding => binding.id === 'start_fixture')!
    assert.ok('tool' in binding)
    assert.equal(binding.tool.definition.description, 'Original schema')
    assert.equal(binding.version, initial.version, 'Unknown captured drivers do not select another implementation')
  }
  assert.ok('tool' in initial)
  const result = await initial.tool.execute({name: 'Worker'}, {id: 'current', signal: new AbortController().signal})
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.deepEqual(connected, ['current'])
  assert.deepEqual(prepared, ['current'])
})
