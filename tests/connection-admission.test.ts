import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Services} from '../machine/services.ts'
import {ServiceConnections} from '../composition/service-connections.ts'
import {TestClock, limits} from './helpers.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'

test('service connection keeps its submitted recipient through asynchronous authority inspection', async t => {
  const clock = new TestClock()
  let services!: Services, connections!: ServiceConnections, service = '', original = '', replacement = ''
  const machine = await compose(new MemoryStore(), machine => {
    services = new Services(machine.state!, [{name: 'fixture', version: '1', recoverable: false, validate: async () => {},
      start: async () => ({read: () => null, close: async () => {}, io: {bytes: 1024,
        read: async () => ({cursor: 0, content: '', closed: true}), acknowledge: () => {}, write: async () => {}}})}])
    connections = new ServiceConnections(machine, services, 'connect', clock)
    return [
      {id: 'worker', version: '1', definition: {name: 'worker', description: 'Wait for input'},
        port: {input: true, output: false, limits: {messages: 8, bytes: 1024, pending: 2}},
        step: ({state, messages}) => ({state, consume: [], calls: [], wait: true, consumeMessages: messages.map(item => item.id)})},
      {id: 'caller', version: '1', definition: {name: 'caller', description: 'Admit one connection'},
        step: ({calls, results}) => calls.length ? {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}
          : {state: null, consume: [], calls: [{target: 'connect'}]}},
      {id: 'connect', version: '1', tool: {definition: {name: 'connect', description: 'Connect the captured recipient'}, delegation: {permissions: ['worker'], defaults: []}, execute: async (_input, call) => {
        const recipient = {execution: original}
        const pending = connections.connect(service, call.id, call.signal, recipient, 'delegation')
        recipient.execution = replacement
        return {isError: false, content: await pending}
      }}},
    ]
  }, 1, {clock, load: (_read, _root, _permissions, resources) => ({bindings: resources.filter(binding => binding.id === 'worker'),
    exports: [{name: 'worker', target: 'worker', permissions: []}]})})
  t.after(async () => {await connections.close(); await services.close(); await machine.close()})
  service = (await services.start('Source', 'fixture', {}, false, 'source')).id
  const memory = new Memory()
  await machine.prepare(exportBundle(memory, memory.put({fixture: true})), [])
  original = await machine.start('worker', null, [], limits)
  replacement = await machine.start('worker', null, [], limits)
  const caller = await machine.start('caller', null, ['connect'], limits)
  await machine.run(caller)
  const result = (await machine.details(caller)).calls[0]!.outcome!
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.deepEqual((result.content as {recipient: unknown}).recipient, {execution: original})
})
