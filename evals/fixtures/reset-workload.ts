import assert from 'node:assert/strict'
import type {Binding} from '../../machine/control/step.ts'
import type {Machine} from '../../machine/machine.ts'

// Fifty user inputs and fifty original assistant Port messages; no model or IO.
// Consume admitted inputs even when a Host drives Control concurrently with the
// fixture's delivery; an unconsumed input must not create a repeated ready turn.
export async function seedResetConversation(machine: Machine): Promise<string> {
  const chat: Binding = {id: 'reset-workload', version: '1',
    definition: {name: 'reset-workload', description: 'Controlled conversation for Reset profiling', input: {type: 'object'}, output: {type: 'object'}},
    port: {input: true, output: true, limits: {messages: 256, bytes: 1048576, pending: 128}},
    step: ({state, messages}) => {
      const count = (typeof state === 'number' ? state : 0) + messages.length
      return {state: count, calls: [], consume: [], consumeMessages: messages.map(message => message.id),
        updates: messages.map(message => ({kind: 'message' as const, content: `Controlled answer: ${JSON.stringify(message.content)}`})),
        ...(count >= 50 ? {result: {status: 'completed' as const, content: {messages: 100}}} : {wait: true})}
    },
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
