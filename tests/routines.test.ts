import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ModelCatalog, type GenerationDescriptor } from '../machine/models/catalog.ts'
import type { Generation, GenerationInput, GenerationResult } from '../machine/models/generation.ts'
import type { ToolDefinition } from '../machine/control/tool-definition.ts'
import { address, immutable, type Json } from '../machine/history/value.ts'
import { Routine } from '../routines/routine.ts'
import { parseRoutine } from '../routines/parse.ts'
import { setup, limits, flush, tool } from './helpers.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'

const descriptor: GenerationDescriptor = {
  connection: 'test-model', version: '1', provider: 'test', id: 'text-model', operation: 'generation',
  input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', tools: true, structured_output: true,
  context_length: 1000, max_output_tokens: 100,
  settings: { type: 'object', properties: { max_output_tokens: { type: 'integer' }, effort: { type: 'string', enum: ['low', 'high'] } },
    required: ['max_output_tokens'], additionalProperties: false }, defaults: { max_output_tokens: 80 },
  pricing: null, source: 'test fixture', observed_at: '2026-09-25',
}

class ScriptedGeneration implements Generation {
  definition: ToolDefinition = { name: 'generate', description: 'Test model', input: { type: 'object' }, output: { type: 'object' } }
  requests: GenerationInput[] = []
  respond: (input: GenerationInput) => GenerationResult = () => answer('done')
  prepare(input: GenerationInput, settings: Readonly<Record<string, Json>>): Json { return { input, settings } }
  async execute(args: unknown) {
    const input = (args as { input: GenerationInput }).input
    this.requests.push(input)
    return { isError: false, content: this.respond(input) }
  }
}

const answer = (text: string): GenerationResult => ({ status: 'completed', text, calls: [], continuation: null, usage: { output_tokens: 1 }, metadata: null })
const source = (extra = '', body = 'Perform the task.', name = 'native') => `---\nname: ${name}\ndescription: Test native routine\nmodel:\n  provider: test\n  id: text-model\n${extra}---\n${body}\n`
function catalog(generation: Generation, d = descriptor) { return new ModelCatalog([{ descriptor: d, generation }]) }

test('frontmatter has one callable projection and rejects ambiguous or executable YAML', () => {
  const definition = parseRoutine(source('tools: [echo]\n'))
  assert.equal(definition.definition.input, undefined)
  assert.equal(definition.definition.output, undefined)
  assert.equal(definition.instructions, 'Perform the task.\n')
  assert.deepEqual(definition.tools, ['echo'])
  for (const bad of [source('name: duplicate\n'), source('parameters: {}\n'), source('tools: [echo, echo]\n'),
    source('input: &schema {type: string}\noutput: *schema\n'), source('model: {}\n'), source('output: !unknown value\n')]) {
    assert.throws(() => parseRoutine(bad))
  }
  const structured = parseRoutine(source('output:\n  type: integer\n'))
  assert.equal(structured.definition.input, undefined)
  assert.deepEqual(structured.definition.output, { type: 'integer' })
})

test('catalog enforces combined requirements, settings, explicit identity and deliberate preferences', () => {
  const generation = new ScriptedGeneration()
  const current = catalog(generation)
  const needs = { operation: 'generation' as const, tools: true, structured_output: false }
  assert.equal(current.resolve({ provider: 'test', id: 'text-model', effort: 'high' }, needs).settings.effort, 'high')
  for (const selection of [
    { provider: 'other', id: 'text-model' }, { provider: 'test', id: 'text-model', effort: 'extreme' },
    { provider: 'test', id: 'text-model', max_output_tokens: 0 }, { provider: 'test', id: 'text-model', max_output_tokens: 101 },
    { select: { operation: 'generation' as const, input_modalities: ['image'] } },
    { select: { operation: 'generation' as const, supported_parameters: ['temperature'] } },
    { select: { operation: 'generation' as const, context_length: { minimum: 1001 } } },
  ]) assert.throws(() => current.resolve(selection, needs), /No configured model/)
  const second = { ...descriptor, connection: 'second' }
  const both = [{ descriptor, generation }, { descriptor: second, generation }]
  assert.throws(() => new ModelCatalog(both).resolve({ provider: 'test', id: 'text-model' }, needs), /ambiguous/)
  assert.equal(new ModelCatalog(both, ['second']).resolve({ provider: 'test', id: 'text-model' }, needs).descriptor.connection, 'second')
  assert.equal(current.resolve({ provider: 'test', id: 'text-model' }, needs).descriptor.pricing, null)
  assert.throws(() => catalog(generation, { ...descriptor, tools: false }).resolve({ provider: 'test', id: 'text-model' }, needs))
})

test('native continuation survives restart after generation without repeating it; historical views stay fixed', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = input => input.turns.length ? answer('Two calls completed') : {
    ...answer(''), status: 'tool_calls', calls: [{ id: 'a', name: 'echo', args: 'same' }, { id: 'b', name: 'echo', args: 'same' }],
    continuation: { opaque: 'keep this exact value' },
  }
  const model = catalog(generation)
  let count = 0
  const echo = tool(async args => { count++; return { isError: false, content: args as string } })
  const routine = new Routine(parseRoutine(source('tools: [echo]\n')), model, [echo])
  const bindings = [...model.bindings, echo, routine.binding]
  const first = setup(bindings)
  const id = first.control.start('native', 'original', routine.permissions, limits)
  first.control.pump()
  await flush()
  assert.equal(generation.requests.length, 1)
  const revision = first.control.revision
  const before = first.control.view(id)
  const prepared = first.history.value(before.calls[0]!.args!)
  assert.equal((prepared as { input: GenerationInput }).input.input, 'original')
  first.control.close()

  const restored = setup(bindings, new MemoryStore([...first.store.read()]), first.clock)
  assert.deepEqual(await restored.control.run(id), { status: 'completed', content: 'Two calls completed' })
  assert.equal(count, 2)
  assert.equal(generation.requests.length, 2)
  assert.deepEqual(generation.requests[1]!.turns[0]!.response.continuation, { opaque: 'keep this exact value' })
  assert.deepEqual(generation.requests[1]!.turns[0]!.results.map(r => r.id), ['a', 'b'])
  assert.deepEqual(restored.control.view(id, revision), before)
  assert.equal(new Set(restored.control.view(id).calls.map(c => c.id)).size, 4)
  assert.throws(() => restored.control.view(id, 1), /did not exist/)
  restored.control.close()
})

test('recorded model selection cannot change during recovery', async () => {
  const generation = new ScriptedGeneration()
  const firstCatalog = catalog(generation)
  const parsed = parseRoutine(source())
  const firstRoutine = new Routine(parsed, firstCatalog, [])
  const first = setup([...firstCatalog.bindings, firstRoutine.binding])
  const id = first.control.start('native', 'original', firstRoutine.permissions, limits)
  first.control.pump()
  await flush()
  first.control.close()
  const changed = catalog(generation, { ...descriptor, version: 'changed-account' })
  const newRoutine = new Routine(parsed, changed, [])
  assert.notEqual(newRoutine.binding.version, firstRoutine.binding.version)
  const next = setup([...changed.bindings, newRoutine.binding], new MemoryStore([...first.store.read()]))
  assert.equal((await next.control.run(id)).status, 'failed')
  assert.equal(generation.requests.length, 1)
  next.control.close()
})

test('native routine calls another routine as an attached execution', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = input => input.instructions.startsWith('Child') ? answer('child result')
    : input.turns.length ? answer('parent result')
      : { ...answer(''), status: 'tool_calls', calls: [{ id: 'child-call', name: 'child', args: 'child input' }] }
  const model = catalog(generation)
  const child = new Routine(parseRoutine(source('', 'Child task.', 'child')), model, [])
  const parent = new Routine(parseRoutine(source('tools: [child]\n')), model, [child.binding])
  const { control } = setup([...model.bindings, child.binding, parent.binding])
  const id = control.start('native', undefined, parent.permissions, limits)
  assert.deepEqual(await control.run(id), { status: 'completed', content: 'parent result' })
  assert.equal(control.executions.length, 2)
  assert.equal(control.executions.find(e => e.parentCallId !== null)?.outcome?.content, 'child result')
  assert.equal(Object.hasOwn(generation.requests[0]!, 'input'), false)
  control.close()
})

test('truncation, refusal, invented tools, duplicate provider IDs and invalid structured output never complete successfully', async () => {
  for (const response of [
    { ...answer('partial'), status: 'incomplete' as const }, { ...answer('no'), status: 'refused' as const },
    { ...answer(''), status: 'tool_calls' as const, calls: [{ id: 'x', name: 'not-offered', args: 'text' }] },
    { ...answer(''), status: 'tool_calls' as const, calls: [{ id: 'x', name: 'echo' }, { id: 'x', name: 'echo' }] },
    answer('not an integer'),
  ]) {
    const generation = new ScriptedGeneration()
    generation.respond = () => response
    const model = catalog(generation)
    const routine = new Routine(parseRoutine(source('output:\n  type: integer\n')), model, [])
    const { control } = setup([...model.bindings, routine.binding])
    const id = control.start('native', '', routine.permissions, limits)
    assert.equal((await control.run(id)).status, 'failed')
    assert.equal(generation.requests[0]!.input, '')
    control.close()
  }
})

test('routine pins offered definitions instead of reading later mutations', () => {
  const generation = new ScriptedGeneration()
  const model = catalog(generation)
  const definition = { name: 'echo', description: 'original' }
  const binding = { id: 'echo', version: '1', tool: { definition, execute: async () => ({ isError: false, content: 'ok' }) } }
  const routine = new Routine(parseRoutine(source('tools: [echo]\n')), model, [binding])
  definition.description = 'changed'
  assert.ok('step' in routine.binding)
  const step = routine.binding.step({ state: null, input: undefined, results: [] })
  const input = (step.calls[0]!.args as { input: GenerationInput }).input
  assert.equal(input.tools[0]!.description, 'original')
  assert.equal(address(input), address(immutable(input)))
})
