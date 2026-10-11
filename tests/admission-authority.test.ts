import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import {setup, limits} from './helpers.ts'
import {History} from '../machine/history/history.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {Installations} from '../machine/installations.ts'
import {State} from '../machine/history/state.ts'
import {Machine} from '../machine/machine.ts'

test('initial host grants retain their submitted default while reading saved configuration', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const permissions = new MachinePermissions(machine.state!), defaults = ['original']
  const pending = permissions.initialize(defaults)
  defaults.push('later')
  assert.deepEqual((await pending).permissions, ['original'])
})

test('installation review keeps the submitted deferred preparation grants and connections', async t => {
  const history = await History.open(new MemoryStore(), () => 'review'), installations = await Installations.open(history, new Bindings([]))
  t.after(() => history.close())
  const memory = new Memory(), bytes = packageBundle(exportBundle(memory, memory.put({fixture: true})),
    {name: 'test/admission', version: '1'}, {worker: {entry: 'worker', title: 'Worker', description: 'Controlled entry'}})
  const root = await history.admit(bytes), permissions = ['original'], connections = {resource: 'original'}
  const pending = installations.check('review', 0, root, permissions, connections)
  permissions.push('later'); connections.resource = 'later'
  const result = await pending
  assert.deepEqual(result.permissions, ['original'])
  assert.deepEqual(result.connections, {resource: 'original'})
})

test('continuation admission retains its original version check callback', async t => {
  const fixture = await setup([{id: 'worker', version: '1', definition: {name: 'worker', description: 'Controlled continuation'},
    port: {input: true, output: false, limits: {messages: 8, bytes: 1024, pending: 2}},
    step: () => ({state: null, calls: [], consume: [], result: {status: 'completed', content: null}}), resume: ({state}) => state}])
  t.after(() => fixture.control.close())
  const id = await fixture.control.start('worker', null, [], limits)
  await fixture.control.run(id)
  const replacement = {target: fixture.control.view(id).target, origin: {fixture: true}, check: (): void => {throw new Error('Original review is stale')}}
  const pending = fixture.control.resume(id, limits, [], replacement)
  replacement.check = () => {}
  await assert.rejects(pending, /Original review is stale/)
  assert.equal(fixture.control.executions.length, 1)
})

test('machine continuation retains the reviewed State conditions before queued admission', async t => {
  const fixture = await setup([{id: 'worker', version: '1', definition: {name: 'worker', description: 'Controlled continuation'},
    port: {input: true, output: false, limits: {messages: 8, bytes: 1024, pending: 2}},
    step: () => ({state: null, calls: [], consume: [], result: {status: 'completed', content: null}}), resume: ({state}) => state}])
  t.after(() => fixture.control.close())
  const state = new State(fixture.history), machine = new Machine(fixture.control, undefined, state)
  const id = await machine.start('worker', null, [], limits)
  await machine.run(id)
  await state.set('selection', 'worker', 0, {selected: 'changed'})
  const conditions = [{namespace: 'selection', key: 'worker', version: 0}]
  const pending = machine.updateContinuation(id, machine.inspect(id).target, [], {review: 'original'}, limits, conditions)
  conditions.length = 0
  await assert.rejects(pending, /State version conflict/)
  assert.equal(machine.executions.length, 1)
})
