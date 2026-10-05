import {ControlledGeneration} from './fixtures/model-resource.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
import type { Generation, GenerationInput, GenerationResult } from '../machine/models/generation.ts'
import type { Json } from '../machine/memory/value.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import { models } from '../composition/models.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { setup, limits, tool, flush, FaultStore, modelRequest } from './helpers.ts'

const port = 'port: {input: true, output: false, limits: {messages: 8, bytes: 4096, pending: 4}}\n'
const source = (name: string, extra = '') => parseRoutine(`---\nname: ${name}\ndescription: Native input witness\nmodel: {provider: test, id: test}\n${extra}---\n${name}\n`)
const answer = (text: string): GenerationResult => ({ status: 'completed', text, calls: [], continuation: null, usage: { total_tokens: 100 }, metadata: null })
const ask = (): GenerationResult => ({ ...answer(''), status: 'tool_calls', calls: [{ id: 'a', name: 'echo', args: 'evidence' }] })
const descriptor: GenerationDescriptor = {
  connection: 'model', version: '1', provider: 'test', id: 'test', operation: 'generation',
  input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', tools: true, structured_output: true,
  context_length: 1000, max_output_tokens: 100, settings: { type: 'object',
    properties: { max_output_tokens: { type: 'integer' } }, additionalProperties: false }, defaults: { max_output_tokens: 80 },
  pricing: null, source: 'test fixture', observed_at: '2026-09-25',
}
class Model implements Generation {
  definition = { name: 'generate', description: 'Controlled generation', input: { type: 'object' as const }, output: { type: 'object' as const } }
  inputs: GenerationInput[] = []
  respond: (input: GenerationInput) => GenerationResult | Promise<GenerationResult> = () => answer('done')
  prepare(input: GenerationInput): Json { return input }
  async execute(args: unknown) {
    const input = args as GenerationInput
    this.inputs.push(input)
    return { isError: false, content: await this.respond(input) }
  }
}
function fixture(extra = '', echo = tool(async () => ({ isError: false, content: 'evidence' }))) {
  const model = new Model(), catalog = new ModelCatalog([new ControlledGeneration(descriptor, model, {identity: 'controlled-model'})])
  const definitions = [source('main', port + 'tools: [echo: async]\n' + extra), source('compaction')]
  const routines = composeRoutines(definitions, catalog, [echo], ['model', 'echo', 'compaction']).routines
  const main = routines.find(routine => routine.binding.id === 'main')!
  return { model, catalog, definitions, echo, main, bindings: [...catalog.bindings, echo, ...routines.map(routine => routine.binding)] }
}
async function until(control: Awaited<ReturnType<typeof setup>>['control'], condition: () => boolean) {
  for (let i = 0; i < 60; i++) {
    if (condition()) return
    await control.pump()
    await flush()
  }
  throw new Error('Native input witness did not reach its boundary')
}
async function consumed(store: MemoryStore | FaultStore): Promise<string[]> {
  return (await Array.fromAsync(store.read())).flatMap(record => JSON.parse(record).commit.events)
    .flatMap(event => event.type === 'execution.stepped' ? event.consumeMessages ?? [] : [])
}

test('budget context cannot collide with external message identities or consume an extra port receipt', async () => {
  const f = fixture(), store = new MemoryStore(), { control } = await setup(f.bindings, store)
  try {
    const id = await control.start('main', undefined, f.main.permissions, limits)
    const message = { id: 'budget:0:1', content: 'Literal user input' }
    await control.send(id, message)
    assert.equal((await control.run(id)).status, 'completed')
    const messages = f.model.inputs[0]!.messages!
    assert.deepEqual(messages[0], message)
    assert.equal(messages.length, 1)
    assert.deepEqual(f.model.inputs[0]!.budget, { calls: 20, steps: 20, time_ms: 9000 })
    assert.deepEqual(await consumed(store), [message.id])
    assert.equal(control.view(id).ports[id]!.records.length, 1)
  } finally { await control.close() }
})

test('native input is consumed in order before the tool batch completes', async () => {
  const finish: ((result: { isError: boolean; content: string }) => void)[] = []
  const f = fixture('', tool(async () => new Promise(resolve => { finish.push(resolve) })))
  f.model.respond = input => input.turns.length ? answer('done')
    : { ...ask(), calls: [{ id: 'a', name: 'echo' }, { id: 'b', name: 'echo' }] }
  const store = new MemoryStore(), { control } = await setup(f.bindings, store)
  const id = await control.start('main', 'Original invocation', f.main.permissions, limits)
  const first = { id: 'm1', content: 'Keep the public interface.' }
  const second = { id: 'm2', content: { constraint: 'Do not edit tests.' } }
  try {
    await until(control, () => finish.length === 2)
    const receipt = await control.send(id, first), revision = control.revision
    assert.equal(await control.send(id, first), receipt)
    assert.equal(control.revision, revision)
    await control.send(id, second)
    await until(control, () => f.model.inputs.length === 2)
    assert.equal(f.model.inputs.length, 2)
    assert.deepEqual(await consumed(store), ['m1', 'm2'])
    finish[1]!({ isError: false, content: 'second result' })
    await flush()
    await control.pump()
    assert.deepEqual(await consumed(store), ['m1', 'm2'])
    assert.ok(f.model.inputs.length >= 2)
    finish[0]!({ isError: false, content: 'first result' })
    assert.equal((await control.run(id)).status, 'completed')
    assert.deepEqual(f.model.inputs[1]!.messages, [first, second])
    assert.equal(f.model.inputs[1]!.input, 'Original invocation')
    assert.equal(f.model.inputs[1]!.instructions.trim(), 'main')
    assert.ok(f.model.inputs[1]!.turns[0]!.results.every(result => result.outcome.status === 'accepted'))
    assert.deepEqual(f.model.inputs.flatMap(input => input.notifications ?? []).map(item => item.outcome.content), ['second result', 'first result'])
    assert.deepEqual(await consumed(store), ['m1', 'm2'])
    assert.deepEqual(control.view(id).permissions, f.main.permissions)
    await assert.rejects(async () => await control.send(id, { id: 'late', content: 'Too late' }))
  } finally { await control.close() }
})

test('input arriving during a final generation continues with its answer and preserves prior message positions', async () => {
  const f = fixture()
  const finish: ((value: GenerationResult) => void)[] = []
  f.model.respond = async () => new Promise(resolve => { finish.push(resolve) })
  const store = new MemoryStore(), { control } = await setup(f.bindings, store)
  const id = await control.start('main', undefined, f.main.permissions, limits)
  const messages = [0, 1, 2].map(i => ({ id: `m${i}`, content: `Revision ${i}` }))
  try {
    await control.send(id, messages[0]!)
    await until(control, () => finish.length === 1)
    await control.send(id, messages[1]!)
    finish[0]!(answer('obsolete answer'))
    await until(control, () => finish.length === 2)
    assert.equal(control.view(id).outcome, null)
    await control.send(id, messages[2]!)
    finish[1]!(answer('second answer'))
    await until(control, () => finish.length === 3)
    assert.deepEqual(f.model.inputs[2]!.turns.map(turn => turn.messages), [[messages[0]], [messages[1]]])
    assert.deepEqual(f.model.inputs[2]!.messages, [messages[2]])
    assert.deepEqual(f.model.inputs[2]!.turns.map(turn => turn.response.text), ['obsolete answer', 'second answer'])
    finish[2]!(answer('current answer'))
    assert.deepEqual(await control.run(id), { status: 'completed', content: 'current answer' })
    assert.deepEqual(await consumed(store), ['m0', 'm1', 'm2'])
  } finally { await control.close() }
})

test('queued input and committed input requests recover with one consumption and unchanged prepared bytes', async () => {
  for (const prepared of [false, true]) {
    const f = fixture(), store = new FaultStore(), first = await setup(f.bindings, store)
    f.model.respond = input => answer(input.messages?.some(message => message.id === 'correction') ? 'updated' : 'old')
    const id = await first.control.start('main', 'Original', f.main.permissions, limits)
    await until(first.control, () => first.control.view(id).calls[0]?.outcome?.status === 'completed')
    const message = { id: 'correction', content: 'Updated request' }
    const receipt = await first.control.send(id, message)
    let request: Json | undefined
    if (prepared) {
      store.failAt = first.control.revision + 1
      await assert.rejects(() => until(first.control, () => first.control.view(id).outcome !== null), /Injected/)
      const call = first.control.view(id).calls.at(-1)!
      assert.equal(call.dispatched, false)
      request = (await modelRequest(first.control, call.args!))
      assert.deepEqual(await consumed(store), ['correction'])
    }
    await first.control.close()
    const restoredStore = new MemoryStore((await Array.fromAsync(store.read()))), restored = await setup(f.bindings, restoredStore)
    try {
      assert.equal(await restored.control.send(id, message), receipt)
      assert.deepEqual(await restored.control.run(id), { status: 'completed', content: 'updated' })
      assert.deepEqual(await consumed(restoredStore), ['correction'])
      assert.equal(f.model.inputs.length, 2)
      if (request) assert.deepEqual(f.model.inputs[1], request)
    } finally { await restored.control.close() }
  }
})

test('compaction includes earlier input while new messages wait outside the summary and survive reopening', async () => {
  const f = fixture('compaction: {max_tokens: 100, keep_turns: 0, summary: compaction}\n')
  let finish!: (value: GenerationResult) => void
  f.model.respond = input => input.instructions.trim() === 'compaction' ? new Promise(resolve => { finish = resolve })
    : input.summary ? answer('done') : ask()
  const store = new MemoryStore(), first = await setup(f.bindings, store)
  const id = await first.control.start('main', 'Task', f.main.permissions, limits)
  const early = { id: 'early', content: 'Keep this constraint.' }, later = { id: 'later', content: 'New constraint.' }
  try {
    await first.control.send(id, early)
    await until(first.control, () => !!finish)
    await first.control.send(id, later)
    const summaryInput = JSON.parse(String(f.model.inputs[1]!.input))
    assert.deepEqual(summaryInput.exchanges[0].messages, [early])
    assert.deepEqual(f.model.inputs[1]!.budget, { calls: 17, steps: 17, time_ms: 9000 })
    assert.equal(JSON.stringify(summaryInput).includes('New constraint.'), false)
    assert.deepEqual(await consumed(store), ['early'])
    finish(answer('Prior task and constraint.'))
    await until(first.control, () => first.control.view(id).calls.some(call => call.target?.id === 'compaction' && call.outcome?.status === 'completed'))
  } finally { await first.control.close() }
  const restored = await setup(f.bindings, new MemoryStore((await Array.fromAsync(store.read()))))
  try {
    assert.equal((await restored.control.run(id)).status, 'completed')
    assert.deepEqual(f.model.inputs[2]!.messages, [later])
    assert.deepEqual(f.model.inputs[2]!.budget, { calls: 16, steps: 15, time_ms: 9000 })
    assert.equal(f.model.inputs[2]!.summary, 'Prior task and constraint.')
    assert.equal(f.model.inputs[2]!.turns.length, 0)
  } finally { await restored.control.close() }
})

test('native ports are explicit and pinned; unsupported ports and interactive summaries are rejected', () => {
  const f = fixture()
  assert.equal(source('finite').port, undefined)
  assert.equal(f.main.binding.port?.input, true)
  for (const invalid of [port.replace('input: true', 'input: false'),
    port.replace('pending: 4', 'pending: 0')]) assert.throws(() => source('invalid', invalid))
  assert.throws(() => composeRoutines([source('main', port + 'compaction: {max_tokens: 100, keep_turns: 0, summary: compaction}\n'),
    source('compaction', port)], f.catalog, [], ['model', 'compaction']).routines, /Summary must/)
  const changed = composeRoutines([source('main', port.replace('pending: 4', 'pending: 3'))], f.catalog, [], ['model']).routines[0]!
  const original = composeRoutines([source('main', port)], f.catalog, [], ['model']).routines[0]!
  assert.notEqual(changed.binding.version, original.binding.version)
})

test('an attached routine receives input on its own execution without forwarding it to its parent', async () => {
  const f = fixture()
  const routines = composeRoutines([source('parent', 'tools: [main: async]\n'), source('main', port)], f.catalog, [], ['model', 'main']).routines
  const parent = routines.find(routine => routine.binding.id === 'parent')!
  let finish!: (value: GenerationResult) => void
  f.model.respond = input => input.instructions.trim() === 'parent'
    ? input.turns.length ? answer('parent done') : { ...ask(), calls: [{ id: 'child', name: 'main', args: 'Child task' }] }
    : input.messages?.some(message => message.id === 'update') ? answer('child updated') : new Promise(resolve => { finish = resolve })
  const { control } = await setup([...f.catalog.bindings, ...routines.map(routine => routine.binding)])
  const id = await control.start('parent', 'Parent task', parent.permissions, limits)
  try {
    await until(control, () => !!finish)
    const child = control.executions.find(execution => execution.parentCallId)!
    assert.deepEqual(child.permissions, ['model'])
    await assert.rejects(async () => await control.send(id, { id: 'update', content: 'Not an input endpoint' }))
    await control.send(child.id, { id: 'update', content: 'Only for child' })
    finish(answer('old child answer'))
    assert.equal((await control.run(id)).status, 'completed')
    const updated = f.model.inputs.find(input => input.messages?.some(message => message.id === 'update'))!
    assert.equal(updated.input, 'Child task')
    assert.deepEqual(updated.messages, [{id:'update',content:'Only for child'}])
    assert.ok(f.model.inputs.filter(input => input.instructions.trim() === 'parent').every(input => !input.messages?.length))
    assert.equal(f.model.inputs.at(-1)!.notifications![0]!.outcome.content, 'child updated')
  } finally { await control.close() }
})

test('pending input cannot turn generation failure or cancellation into another model call', async () => {
  for (const cancel of [false, true]) {
    const f = fixture()
    let finish!: (value: GenerationResult) => void
    f.model.respond = () => new Promise(resolve => { finish = resolve })
    const store = new MemoryStore(), { control } = await setup(f.bindings, store)
    const id = await control.start('main', undefined, f.main.permissions, limits)
    try {
      await until(control, () => !!finish)
      await control.send(id, { id: 'unread', content: 'More work' })
      if (cancel) await control.cancel(id)
      finish({ ...answer('incomplete'), status: 'incomplete' })
      assert.equal((await control.run(id)).status, cancel ? 'cancelled' : 'failed')
      assert.equal(f.model.inputs.length, 1)
      assert.deepEqual(await consumed(store), [])
    } finally { await control.close() }
  }
})

test('provider compilation keeps user input separate and ordered around complete assistant and tool exchanges', () => {
  const declarations = [new OpenRouterComponent(), new AnthropicComponent()]
  const catalog = models(declarations, { anthropic: 'fixture', openrouter: 'fixture' }, async () => { throw new Error('Preparation cannot send') })
  for (const provider of ['anthropic', 'openrouter']) {
    const connection = catalog.resolve({ provider, id: provider === 'anthropic' ? 'claude-haiku-4-5-20251001' : 'anthropic/claude-haiku-4.5' },
      { operation: 'generation', tools: true, structured_output: false })
    const complete = provider === 'anthropic' ? [{ type: 'text', text: 'old answer' }]
      : { role: 'assistant', content: 'old answer' }
    const toolUse = provider === 'anthropic' ? [{ type: 'tool_use', id: 'a', name: 'echo', input: {} }]
      : { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'echo', arguments: '{}' } }] }
    const request = connection.generation.prepare({ instructions: 'System instruction', input: 'Original', tools: [],
      messages: [{ id: 'latest', content: { instruction: 'Newest' } }], turns: [
        { messages: [{ id: 'first', content: 'First' }], response: { ...answer('old answer'), continuation: complete }, results: [] },
        { messages: [{ id: 'second', content: 'Second' }], response: { ...ask(), continuation: toolUse },
          results: [{ id: 'a', outcome: { status: 'completed', content: 'tool evidence' } }] },
      ] }, connection.settings) as { body: { messages: { role: string; content: Json }[] } }
    const messages = request.body.messages.filter(message => message.role !== 'system')
    assert.deepEqual(messages.map(message => message.role), ['user', 'user', 'assistant', 'user', 'assistant', provider === 'anthropic' ? 'user' : 'tool', 'user'])
    assert.deepEqual([messages[0]!.content, messages[1]!.content, messages[3]!.content, messages[6]!.content],
      ['Original', 'First', 'Second', '{"instruction":"Newest"}'])
  }
})
