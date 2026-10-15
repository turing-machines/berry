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

// One assistant-shaped turn per input: the step consumes one message, calls a
// local Tool and answers from its result before the next message arrives. No
// model or IO. Every turn appends the input, both steps and the call's
// dispatch and completion to History.
// The turn count is execution input: one supplied binding serves every call.
export async function seedToolConversation(machine: Machine, turns: number, label: string): Promise<string> {
  const lookup: Binding = {id: 'history-workload-lookup', version: '1', tool: {
    definition: {name: 'history-workload-lookup', description: 'Controlled lookup for History scale profiling',
      input: {type: 'object', properties: {text: {type: 'string'}}, required: ['text'], additionalProperties: false}, output: {type: 'object'}},
    async execute(args) {
      const text = (args as {text: string}).text
      return {isError: false, content: {text, words: text.split(' ').length, note: 'Retained lookup result. '.repeat(8)}}
    }}}
  const chat: Binding = {id: 'history-workload', version: '1',
    definition: {name: 'history-workload', description: 'Controlled tool-using conversation for History scale profiling',
      input: {type: 'object', properties: {turns: {type: 'integer', minimum: 1}}, required: ['turns'], additionalProperties: false}, output: {type: 'object'}},
    port: {input: true, output: true, limits: {messages: 4096, bytes: 16777216, pending: 2048}},
    step: ({input, state, messages, results}) => {
      const {turns} = input as {turns: number}
      let answered = typeof state === 'number' ? state : 0
      const updates = results.map(result => {
        const found = result.outcome.content as {text: string; words: number}
        answered++
        // A completed answer, as the conversation protocol records a model response.
        return {kind: 'message' as const, content: {type: 'response.completed', response: {id: 'answer-' + answered,
          content: `Controlled answer ${answered} to "${found.text}" (${found.words} words). ` + 'The answer cites its retained lookup. '.repeat(10)}}}
      })
      const consume = results.map(result => result.id), message = messages[0]
      if (answered >= turns) return {state: answered, consume, calls: [], updates, result: {status: 'completed' as const, content: {turns}}}
      // A pending input starts the next turn; Control refuses to wait on it.
      if (!message) return {state: answered, consume, calls: [], updates, wait: true}
      return {state: answered, consume, calls: [{target: lookup.id, args: {text: String(message.content)}}], consumeMessages: [message.id], updates}
    },
  }
  machine.supply([lookup, chat])
  const id = await machine.start(chat.id, {turns}, [lookup.id], {calls: turns + 1, steps: turns * 2 + 4, concurrency: 1, deadline: Date.now() + 600000})
  const answered = () => machine.inspect(id).ports[id]!.records.filter(record => record.direction === 'output').length
  const running = machine.run(id)
  // As in a real exchange, each message follows the previous answer.
  for (let index = 0; index < turns; index++) {
    await machine.send(id, {id: 'message-' + index, content: `${label} user message ${index}`})
    while (answered() <= index && !machine.inspect(id).outcome) await new Promise<void>(resolve => {
      const stop = machine.watch(() => {stop(); resolve()})
      if (answered() > index || machine.inspect(id).outcome) {stop(); resolve()}
    })
  }
  assert.deepEqual(await running, {status: 'completed', content: {turns}})
  const records = machine.inspect(id).ports[id]!.records
  assert.equal(records.filter(record => record.direction === 'output').length, turns)
  return id
}

// About `records` History records: one long conversation, then fifty-turn ones.
export async function seedHistory(machine: Machine, records: number): Promise<Readonly<{long: string; conversations: readonly string[]}>> {
  const target = machine.revision + records, conversations: string[] = []
  const long = await seedToolConversation(machine, 500, 'Long')
  conversations.push(long)
  while (machine.revision < target) conversations.push(await seedToolConversation(machine, 50, 'Conversation ' + conversations.length))
  return {long, conversations}
}
