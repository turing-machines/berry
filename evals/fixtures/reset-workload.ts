import assert from 'node:assert/strict'
import type {Binding} from '../../machine/control/step.ts'
import type {Machine} from '../../machine/machine.ts'

// Fifty user inputs and fifty original assistant Port messages; no model or IO.
// Retain all inputs until the complete batch is admitted, including when a Host
// drives Control concurrently with the fixture's input delivery.
export async function seedResetConversation(machine: Machine): Promise<string> {
  const chat: Binding = {id: 'reset-workload', version: '1',
    definition: {name: 'reset-workload', description: 'Controlled conversation for Reset profiling', input: {type: 'object'}, output: {type: 'object'}},
    port: {input: true, output: true, limits: {messages: 256, bytes: 1048576, pending: 128}},
    step: ({messages}) => messages.length < 50 ? {state: 'waiting', calls: [], consume: [], updates: [], wait: true}
      : {state: 'complete', calls: [], consume: [], consumeMessages: messages.map(message => message.id),
        updates: messages.map((message, index) => ({kind: 'message', content: `Controlled answer ${index}: ${JSON.stringify(message.content)}`})),
        result: {status: 'completed', content: {messages: 100}}},
  }
  machine.supply([chat])
  const id = await machine.start(chat.id, {}, [], {calls: 1, steps: 256, concurrency: 1, deadline: Date.now() + 60000})
  for (let index = 0; index < 50; index++) await machine.send(id, {id: 'message-' + index, content: `Original user message ${index}`})
  assert.deepEqual(await machine.run(id), {status: 'completed', content: {messages: 100}})
  const records = machine.inspect(id).ports[id]!.records
  assert.equal(records.filter(record => record.direction === 'input').length, 50)
  assert.equal(records.filter(record => record.direction === 'output').length, 50)
  return id
}
