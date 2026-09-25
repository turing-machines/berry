import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ModelCatalog, type GenerationDescriptor } from '../machine/models/catalog.ts'
import type { Generation, GenerationInput, GenerationResult } from '../machine/models/generation.ts'
import type { ToolDefinition } from '../machine/control/tool-definition.ts'
import { address, immutable, type Json } from '../machine/history/value.ts'
import { composeRoutines } from '../routines/compose.ts'
import { parseRoutine } from '../routines/parse.ts'
import { setup, limits, flush, tool, FaultStore } from './helpers.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { ContextState, ContextTurn } from '../machine/context/context.ts'
import type { ContextPolicy } from '../routines/routine.ts'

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
  changes: boolean[] = []
  respond: (input: GenerationInput) => GenerationResult = () => answer('done')
  prepare(input: GenerationInput, settings: Readonly<Record<string, Json>>, contextChanged = false): Json { return { input, settings, contextChanged } }
  async execute(args: unknown) {
    const input = (args as { input: GenerationInput }).input
    this.requests.push(input)
    this.changes.push((args as { contextChanged: boolean }).contextChanged)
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
  const [routine] = composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [echo], ['test-model', 'echo'])
  assert.ok(routine)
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
  const firstRoutine = composeRoutines([parsed], firstCatalog, [], ['test-model'])[0]!
  const first = setup([...firstCatalog.bindings, firstRoutine.binding])
  const id = first.control.start('native', 'original', firstRoutine.permissions, limits)
  first.control.pump()
  await flush()
  first.control.close()
  const changed = catalog(generation, { ...descriptor, version: 'changed-account' })
  const newRoutine = composeRoutines([parsed], changed, [], ['test-model'])[0]!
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
  const routines = composeRoutines([parseRoutine(source('', 'Child task.', 'child')), parseRoutine(source('tools: [child]\n'))],
    model, [], ['test-model', 'child'])
  const child = routines.find(r => r.binding.id === 'child')!
  const parent = routines.find(r => r.binding.id === 'native')!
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
    const routine = composeRoutines([parseRoutine(source('output:\n  type: integer\n'))], model, [], ['test-model'])[0]!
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
  const routine = composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [binding], ['test-model', 'echo'])[0]!
  definition.description = 'changed'
  assert.ok('step' in routine.binding)
  const step = routine.binding.step({ state: null, input: undefined, results: [], messages: [] })
  const input = (step.calls[0]!.args as { input: GenerationInput }).input
  assert.equal(input.tools[0]!.description, 'original')
  assert.equal(address(input), address(immutable(input)))
})

test('composition rejects missing dependencies, duplicate IDs, ambiguous names and missing transitive grants before IO', () => {
  const generation = new ScriptedGeneration()
  const model = catalog(generation)
  const parent = parseRoutine(source('tools: [child]\n'))
  const child = parseRoutine(source('tools: [echo]\n', 'Child task.', 'child'))
  const echo = tool(async () => ({ isError: false, content: 'echo' }))
  assert.throws(() => composeRoutines([parent], model, [], ['test-model']), /unavailable/)
  assert.throws(() => composeRoutines([parent, child], model, [echo], ['test-model', 'child']), /not granted: echo/)
  assert.throws(() => composeRoutines([child, child], model, [echo], ['test-model', 'echo']), /Duplicate/)
  assert.throws(() => composeRoutines([parseRoutine(source('', 'Task.', 'echo'))], model, [echo], ['test-model']), /Duplicate/)
  assert.throws(() => composeRoutines([child], model, [echo, echo], ['test-model', 'echo']), /Duplicate/)
  const alias = { ...echo, id: 'second' }
  assert.throws(() => composeRoutines([parseRoutine(source('tools: [echo, second]\n'))], model, [echo, alias],
    ['test-model', 'echo', 'second']), /ambiguous/)
  assert.throws(() => composeRoutines([child], model, [echo], ['test-model', 'echo', 'invented']), /Invalid composition permissions/)
  assert.equal(generation.requests.length, 0)
})

test('mutual routine calls build independently of file order and narrow child permissions', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = input => input.turns.length ? answer('returned')
    : input.instructions.startsWith('A') ? { ...answer(''), status: 'tool_calls', calls: [{ id: 'to-b', name: 'b', args: 'stop' }] }
      : answer('child')
  const model = catalog(generation)
  const definitions = [parseRoutine(source('tools: [b, echo]\n', 'A task.', 'a')),
    parseRoutine(source('tools: [a]\n', 'B task.', 'b'))]
  const echo = tool(async () => ({ isError: false, content: 'echo' }))
  const grants = ['a', 'b', 'test-model', 'echo']
  const routines = composeRoutines(definitions, model, [echo], grants)
  const reversed = composeRoutines([...definitions].reverse(), model, [echo], [...grants].reverse())
  assert.deepEqual(routines.map(r => r.binding.version), reversed.map(r => r.binding.version))
  const { control } = setup([...model.bindings, echo, ...routines.map(r => r.binding)])
  const a = routines.find(r => r.binding.id === 'a')!
  const id = control.start('a', 'start', a.permissions, limits)
  assert.deepEqual(await control.run(id), { status: 'completed', content: 'returned' })
  // In a cycle b can call a, so a's dependencies legitimately belong to b's closure.
  assert.deepEqual(control.executions.find(e => e.parentCallId)!.permissions, ['a', 'b', 'echo', 'test-model'])
  control.close()

  const acyclic = composeRoutines([definitions[0]!, parseRoutine(source('', 'B task.', 'b'))], model, [echo], grants)
  const second = setup([...model.bindings, echo, ...acyclic.map(r => r.binding)])
  const start = second.control.start('a', 'start', acyclic.find(r => r.binding.id === 'a')!.permissions, limits)
  assert.equal((await second.control.run(start)).status, 'completed')
  assert.deepEqual(second.control.executions.find(e => e.parentCallId)!.permissions, ['test-model'])
  second.control.close()
})

test('self-recursion consumes the shared allowance and cannot create an unbounded tree', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = () => ({ ...answer(''), status: 'tool_calls', calls: [{ id: 'again', name: 'native', args: 'again' }] })
  const model = catalog(generation)
  const routines = composeRoutines([parseRoutine(source('tools: [native]\n'))], model, [], ['native', 'test-model'])
  const { control } = setup([...model.bindings, ...routines.map(r => r.binding)])
  const id = control.start('native', 'start', routines[0]!.permissions, { ...limits, calls: 4 })
  assert.equal((await control.run(id)).status, 'failed')
  assert.equal(control.executions.length, 3)
  assert.equal(generation.requests.length, 2)
  assert.ok(control.executions.every(e => e.outcome !== null && e.calls.every(c => c.outcome !== null)))
  control.close()
})

test('a changed child invalidates the parent snapshot before a recorded tool proposal can execute', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = () => ({ ...answer(''), status: 'tool_calls', calls: [{ id: 'child', name: 'child', args: 'input' }] })
  const model = catalog(generation)
  const definitions = [parseRoutine(source('tools: [child]\n')), parseRoutine(source('', 'Child task.', 'child'))]
  const grants = ['test-model', 'child']
  const initial = composeRoutines(definitions, model, [], grants)
  const first = setup([...model.bindings, ...initial.map(r => r.binding)])
  const id = first.control.start('native', 'start', initial.find(r => r.binding.id === 'native')!.permissions, limits)
  first.control.pump()
  await flush()
  assert.equal(first.control.view(id).calls[0]?.outcome?.status, 'completed')
  const state = first.control.value(first.control.view(id).state!) as { composition: { routines: unknown[] } }
  assert.equal(state.composition.routines.length, 2)
  first.control.close()
  const changed = composeRoutines([definitions[0]!, parseRoutine(source('', 'Changed child.', 'child'))], model, [], grants)
  const next = setup([...model.bindings, ...changed.map(r => r.binding)], new MemoryStore([...first.store.read()]))
  assert.equal((await next.control.run(id)).status, 'failed')
  assert.equal(generation.requests.length, 1)
  assert.equal(next.control.executions.length, 1)
  next.control.close()
})

test('context selection waits for every tool and attached child, survives reopen, and keeps original history', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = input => input.instructions.startsWith('Child') ? answer('child evidence')
    : input.summary ? answer('finished from summary') : { ...answer(''), status: 'tool_calls', calls: [
      { id: 'child', name: 'child', args: 'original child input' }, { id: 'echo', name: 'echo', args: 'original echo input' },
    ], continuation: { original: 'provider continuation' } }
  const selections: number[] = []
  const policy: ContextPolicy = { version: '1', select: context => {
    selections.push(context.turns.length)
    return context.turns.length ? { start: context.turns.length, summary: 'Both child and echo returned evidence.' } : { start: 0 }
  } }
  const model = catalog(generation)
  const echo = tool(async args => ({ isError: false, content: String(args) }))
  const routines = composeRoutines([parseRoutine(source('tools: [child, echo]\n')), parseRoutine(source('', 'Child task.', 'child'))],
    model, [echo], ['test-model', 'child', 'echo'], new Map([['native', policy]]))
  const parent = routines.find(r => r.binding.id === 'native')!
  const bindings = [...model.bindings, echo, ...routines.map(r => r.binding)]
  const first = setup(bindings)
  const id = first.control.start('native', 'original parent input', parent.permissions, limits)
  first.control.pump()
  await flush()
  first.control.pump()
  first.control.pump()
  await flush()
  const before = first.control.view(id)
  const revision = first.control.revision
  const pending = first.control.value(before.state!) as { pending: ContextTurn; context: ContextState }
  assert.equal(pending.context.turns.length, 0)
  assert.equal(pending.pending.response.calls.length, 2)
  assert.equal(pending.pending.results.length, 0)
  const child = first.control.executions.find(e => e.parentCallId)!
  assert.equal(child.outcome, null)
  assert.equal(child.calls[0]!.outcome!.status, 'completed')
  assert.deepEqual(selections, [0])
  first.control.close()

  const restored = setup(bindings, new MemoryStore([...first.store.read()]), first.clock)
  assert.deepEqual(await restored.control.run(id), { status: 'completed', content: 'finished from summary' })
  assert.deepEqual(selections, [0, 1])
  assert.equal(restored.control.executions.length, 2)
  assert.deepEqual(restored.control.view(child.id).permissions, ['test-model'])
  assert.deepEqual(restored.control.view(id, revision), before)
  assert.deepEqual(restored.control.value(before.state!), pending)
  assert.equal(generation.requests.length, 3)
  const shown = generation.requests.at(-1)!
  assert.deepEqual(shown.turns, [])
  assert.equal(shown.summary, 'Both child and echo returned evidence.')
  assert.equal(shown.input, 'original parent input')
  const saved = restored.control.value(restored.control.view(id).state!) as { pending: null; context: ContextState }
  assert.equal(saved.pending, null)
  assert.equal(saved.context.turns[0]!.id, before.calls[0]!.id)
  assert.deepEqual(saved.context.turns[0]!.results.map(r => r.outcome.content), ['child evidence', 'original echo input'])
  assert.equal(saved.context.selection.start, 1)
  assert.ok(restored.control.view(id).calls.every(call => call.outcome !== null))
  restored.control.close()
})

test('a committed selected request reopens without rerunning policy or repeating completed tools', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = input => input.summary ? answer('done') : { ...answer(''), status: 'tool_calls',
    calls: [{ id: 'echo', name: 'echo', args: 'evidence' }] }
  const model = catalog(generation)
  let tools = 0, selections = 0
  const echo = tool(async () => { tools++; return { isError: false, content: 'evidence' } })
  const policies = new Map<string, ContextPolicy>([['native', { version: '1', select: context => {
    assert.ok(++selections <= 2, 'Committed selection must not run again')
    return context.turns.length ? { start: 1, summary: 'Recorded evidence.' } : { start: 0 }
  } }]])
  const routine = composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [echo], ['test-model', 'echo'], policies)[0]!
  const bindings = [...model.bindings, echo, routine.binding]
  const store = new FaultStore()
  const first = setup(bindings, store)
  const id = first.control.start('native', 'input', routine.permissions, limits)
  first.control.pump()
  await flush()
  first.control.pump()
  await flush()
  // The next step commits selection and request; fail the following dispatch record.
  store.failAt = first.control.revision + 1
  assert.throws(() => first.control.pump(), /Injected persistence failure/)
  const before = first.control.view(id)
  const request = before.calls.at(-1)!
  assert.equal(request.dispatched, false)
  const prepared = first.control.value(request.args!)
  first.control.close()
  const restored = setup(bindings, new MemoryStore([...store.read()]))
  assert.deepEqual(await restored.control.run(id), { status: 'completed', content: 'done' })
  assert.equal(selections, 2)
  assert.equal(tools, 1)
  assert.equal(generation.requests.length, 2)
  assert.deepEqual(restored.control.value(request.args!), prepared)
  assert.equal(restored.control.view(id).calls.at(-1)!.id, request.id)
  restored.control.close()
})

test('invalid context selection cannot dispatch the next generation or alter granted tools', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = () => ({ ...answer(''), status: 'tool_calls', calls: [{ id: 'echo', name: 'echo' }] })
  const model = catalog(generation)
  const echo = tool(async () => ({ isError: false, content: 'evidence' }))
  const routine = composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [echo], ['test-model', 'echo'],
    new Map([['native', { version: '1', select: context => ({ start: context.turns.length ? 2 : 0 }) }]]))[0]!
  const { control } = setup([...model.bindings, echo, routine.binding])
  const id = control.start('native', undefined, routine.permissions, limits)
  assert.equal((await control.run(id)).status, 'failed')
  assert.equal(generation.requests.length, 1)
  assert.deepEqual(control.view(id).permissions, ['echo', 'test-model'])
  assert.equal(control.view(id).calls.length, 2)
  assert.ok(control.view(id).calls.every(call => call.outcome !== null))
  control.close()
})

test('changed context policy is rejected on recovery before any new model request', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = () => ({ ...answer(''), status: 'tool_calls', calls: [{ id: 'echo', name: 'echo' }] })
  const model = catalog(generation)
  const echo = tool(async () => ({ isError: false, content: 'evidence' }))
  const build = (version: string) => composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [echo], ['test-model', 'echo'],
    new Map([['native', { version, select: context => context.selection }]]))[0]!
  const initial = build('1')
  const first = setup([...model.bindings, echo, initial.binding])
  const id = first.control.start('native', undefined, initial.permissions, limits)
  first.control.pump()
  await flush()
  first.control.close()
  const changed = build('2')
  assert.notEqual(changed.binding.version, initial.binding.version)
  const restored = setup([...model.bindings, echo, changed.binding], new MemoryStore([...first.store.read()]))
  assert.equal((await restored.control.run(id)).status, 'failed')
  assert.equal(generation.requests.length, 1)
  restored.control.close()
  assert.throws(() => build(''), /Invalid routine context policy/)
  assert.throws(() => composeRoutines([parseRoutine(source())], model, [], ['test-model'],
    new Map([['missing', { version: '1', select: context => context.selection }]])), /Invalid routine context policy/)
})

test('a response generated after selection continues under the same prefix without a second edit', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = input => input.summary && input.turns.length ? answer('done')
    : { ...answer(''), status: 'tool_calls', calls: [{ id: 'provider-reused', name: 'echo' }], continuation: { opaque: 'retained' } }
  const model = catalog(generation)
  const echo = tool(async () => ({ isError: false, content: 'evidence' }))
  const routine = composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [echo], ['test-model', 'echo'],
    new Map([['native', { version: '1', select: context => context.turns.length
      ? { start: 1, summary: 'First exchange was processed.' } : { start: 0 } }]]))[0]!
  const { control } = setup([...model.bindings, echo, routine.binding])
  const id = control.start('native', undefined, routine.permissions, limits)
  assert.equal((await control.run(id)).status, 'completed')
  assert.deepEqual(generation.changes, [false, true, false])
  assert.deepEqual(generation.requests.map(request => request.turns.length), [0, 0, 1])
  assert.deepEqual(generation.requests[2]!.turns[0]!.response.continuation, { opaque: 'retained' })
  control.close()
})
