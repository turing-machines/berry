import {ControlledGeneration} from './fixtures/model-resource.ts'
import {contextTool} from '../composition/context.ts'
import type {Control} from '../machine/control/control.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
import type { Generation, GenerationInput, GenerationResult } from '../machine/models/generation.ts'
import type { ToolDefinition } from '../machine/control/tool-definition.ts'
import type { ToolResult } from '../machine/control/tool.ts'
import { address, immutable, type Json } from '../machine/memory/value.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import { setup, limits, flush, tool, FaultStore, modelState, modelRequest } from './helpers.ts'
import {Retained} from '../machine/memory/retained.ts'
import {readRequest} from '../machine/models/request.ts'
import {targetOf} from '../machine/control/step.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { ContextState, ContextTurn } from '../machine/context/context.ts'
import type { ContextPolicy } from '../machine/context/policy.ts'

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
function catalog(generation: Generation, d = descriptor) { return new ModelCatalog([new ControlledGeneration(d, generation, {identity: 'controlled-model'})]) }

test('Native publishes answers, explicit Tool output and decision prose once as progress, streaming only direct answers', async t => {
  for (const withTools of [false, true]) {
    const port = {input: false, output: true, limits: {messages: 16, bytes: 8192, pending: 8}}
    let requests = 0, effects = 0
    const base = new ScriptedGeneration()
    const generation: Generation = {definition: base.definition, prepare: base.prepare.bind(base), async execute(_args, call) {
      requests++
      const deciding = withTools && requests === 1
      await call.port!.emit({id: call.id + '/chunk', kind: 'message', content: deciding ? 'Routine internal planning' : 'Visible answer chunk'})
      return {isError: false, content: deciding ? {...answer('Routine internal planning'), status: 'tool_calls',
        calls: [{id: 'effect', name: 'effect', args: {}}]} : answer('Completed answer')}
    }}
    const model = catalog(generation, {...descriptor, interaction: 'stream', port})
    const effect = {...tool(async (_args, call) => {
      effects++; await call.port!.emit({id: 'publication', kind: 'message', content: 'Explicit publication'})
      return {isError: false, content: 'Original result'}
    }, 'effect'), port}
    const routine = composeRoutines([parseRoutine(source('port: ' + JSON.stringify(port) + '\n'
      + (withTools ? 'tools: [{effect: {output: true}}]\n' : 'permissions: []\n')))], model, [effect], ['test-model', 'effect']).routines[0]!
    const {control} = await setup([...model.bindings, effect, routine.binding]); t.after(() => control.close())
    const id = await control.start('native', 'Work', routine.permissions, {...limits, steps: 40})
    assert.deepEqual(await control.run(id), {status: 'completed', content: 'Completed answer'})
    const view = (await control.details(id))
    const records = view.ports[id]!.records.filter(record => record.direction === 'output')
    const output = await Promise.all(records.filter(record => record.kind === 'message').map(record => control.value(record.content)))
    assert.equal(JSON.stringify(output).includes('Routine internal planning'), false)
    assert.deepEqual(await Promise.all(records.filter(record => record.kind === 'progress').map(record => control.value(record.content))),
      withTools ? ['Routine internal planning'] : [], 'Decision prose is progress, published once complete')
    assert.equal(output.includes('Explicit publication'), withTools)
    assert.equal(output.includes('Visible answer chunk'), !withTools, 'Only a request known to answer directly forwards its stream')
    assert.equal(output.filter(value => (value as any)?.response?.content === 'Completed answer').length, 1)
    assert.equal(effects, Number(withTools)); assert.equal(requests, withTools ? 2 : 1)
    if (withTools) assert.equal((view.calls[0]!.outcome!.content as any).text, 'Routine internal planning', 'The original decision is retained exactly')
  }
})

function outcomes(input: GenerationInput, index = 0) {
  const notifications = [...input.turns.flatMap(turn => turn.notifications ?? []), ...(input.notifications ?? [])]
  const turn = input.turns.filter(turn => turn.response.calls.length)[index]!
  return turn.results.map(result => ({...result, outcome: result.outcome.status === 'accepted'
    ? notifications.find(item => item.id === (result.outcome as import('../machine/control/call.ts').CallReceipt).content.callId)?.outcome ?? result.outcome
    : result.outcome}))
}

function controlledTool() {
  const calls: { args: unknown; signal: AbortSignal; finish: (result: ToolResult) => void }[] = []
  let active = 0, peak = 0
  const binding = tool((args, { signal }) => new Promise(resolve => {
    peak = Math.max(peak, ++active)
    calls.push({ args, signal, finish: result => { active--; resolve(result) } })
  }))
  return { binding, calls, get peak() { return peak } }
}

async function until(control: Awaited<ReturnType<typeof setup>>['control'], condition: () => boolean) {
  for (let pass = 0; pass < 80; pass++) {
    if (condition()) return
    await control.pump()
    await flush()
  }
  throw new Error('Routine witness did not reach its boundary')
}

test('tool fan-out starts the entire batch before any result and joins by call order across reused provider IDs', async () => {
  const generation = new ScriptedGeneration(), echo = controlledTool()
  generation.respond = input => {
    const batches = input.turns.filter(turn => turn.response.calls.length).length
    if (batches && outcomes(input, batches - 1).some(result => result.outcome.status === 'accepted')) return answer('Waiting for results')
    return batches === 2 ? answer('done') : {...answer(''), status: 'tool_calls',
      calls: (batches ? ['a'] : ['a', 'b', 'c']).map(id => ({id, name: 'echo', args: 'same'}))}
  }
  const model = catalog(generation)
  const [routine] = composeRoutines([parseRoutine(source('tools: [echo: async]\n'))], model, [echo.binding], ['test-model', 'echo']).routines
  const { control } = await setup([...model.bindings, echo.binding, routine!.binding])
  const id = await control.start('native', 'input', routine!.permissions, { ...limits, calls: 64, steps: 128, concurrency: 3 })
  try {
    await until(control, () => echo.calls.length === 3)
    assert.equal(echo.peak, 3)
    assert.ok(control.view(id).calls.slice(1).every(call => call.dispatched && call.outcome === null))
    echo.calls[1]!.finish({ isError: true, content: 'second failed' })
    await flush()
    await control.pump()
    echo.calls[2]!.finish({ isError: false, content: 'third' })
    await flush()
    await control.pump()
    await until(control, () => generation.requests.length > 1)
    echo.calls[0]!.finish({ isError: false, content: 'first' })
    await until(control, () => echo.calls.length === 4)
    assert.deepEqual(outcomes(generation.requests.at(-1)!), [
      { id: 'a', outcome: { status: 'completed', content: 'first' } },
      { id: 'b', outcome: { status: 'failed', content: 'second failed' } },
      { id: 'c', outcome: { status: 'completed', content: 'third' } },
    ])
    echo.calls[3]!.finish({ isError: false, content: 'new a' })
    assert.equal((await control.run(id)).status, 'completed')
    assert.deepEqual(outcomes(generation.requests.at(-1)!, 1), [{ id: 'a', outcome: { status: 'completed', content: 'new a' } }])
    assert.equal(new Set(control.view(id).calls.map(call => call.id)).size, control.view(id).calls.length)
  } finally { await control.close() }
})

test('nested routine and Tool fan-out: each execution keeps its calls together while the shared limits bound executions', async () => {
  for (const [capacity, concurrency] of [[1, 4], [4, 1]]) {
    const generation = new ScriptedGeneration(), echo = controlledTool()
    generation.respond = input => input.turns.length ? answer(input.instructions.startsWith('Child') ? 'child done' : 'parent done')
      : { ...answer(''), status: 'tool_calls', calls: input.instructions.startsWith('Child')
        ? [{ id: 'a', name: 'echo', args: 'child one' }, { id: 'b', name: 'echo', args: 'child two' }]
        : [{ id: 'child', name: 'child', args: 'work' }, { id: 'direct', name: 'echo', args: 'direct' }] }
    const model = catalog(generation)
    const routines = composeRoutines([parseRoutine(source('tools: [child, echo]\n')), parseRoutine(source('tools: [echo]\n', 'Child work', 'child'))],
      model, [echo.binding], ['test-model', 'child', 'echo']).routines
    const parent = routines.find(routine => routine.binding.id === 'native')!
    const { control } = await setup([...model.bindings, echo.binding, ...routines.map(routine => routine.binding)], undefined, undefined, capacity!)
    const id = await control.start('native', 'input', parent.permissions, { ...limits, calls: 64, steps: 128, concurrency: concurrency! })
    try {
      await until(control, () => echo.calls.length === 1)
      for (let pass = 0; pass < 3; pass++) { await control.pump(); await flush() }
      assert.deepEqual(echo.calls.map(call => call.args), ['direct'])
      assert.equal(generation.requests.length, 1, 'the child waits while its parent holds the only execution slot')
      const child = control.executions.find(execution => execution.parentCallId)!
      assert.deepEqual(child.permissions, ['echo', 'test-model'])
      echo.calls[0]!.finish({ isError: false, content: 'direct done' })
      await until(control, () => echo.calls.length === 3)
      assert.deepEqual(echo.calls.map(call => call.args), ['direct', 'child one', 'child two'])
      assert.equal(echo.peak, 2, 'the child dispatches both of its calls together')
      echo.calls[2]!.finish({ isError: false, content: 'two done' })
      echo.calls[1]!.finish({ isError: false, content: 'one done' })
      assert.deepEqual(await control.run(id), { status: 'completed', content: 'parent done' })
      assert.deepEqual(outcomes(generation.requests.at(-1)!).map(result => result.outcome.content), ['child done', 'direct done'])
    } finally { await control.close() }
  }
})

test('fan-out recovery retains a delivered result across restart; the next inference never waits behind its own fan-out', async () => {
  const generation = new ScriptedGeneration(), echo = controlledTool()
  generation.respond = input => input.turns.length ? answer('done') : { ...answer(''), status: 'tool_calls',
    calls: ['a', 'b', 'c'].map(id => ({ id, name: 'echo', args: id })) }
  const model = catalog(generation)
  const [routine] = composeRoutines([parseRoutine(source('tools: [echo: async]\n'))], model, [echo.binding], ['test-model', 'echo']).routines
  const bindings = [...model.bindings, echo.binding, routine!.binding]
  const first = await setup(bindings, undefined, undefined, 1)
  const id = await first.control.start('native', 'input', routine!.permissions, limits)
  await until(first.control, () => echo.calls.length === 3)
  assert.equal(echo.peak, 3, 'the whole batch holds the single machine slot together')
  echo.calls[0]!.finish({ isError: false, content: 'first' })
  await until(first.control, () => generation.requests.length === 2)
  assert.ok(echo.calls.slice(1).every(call => !call.signal.aborted), 'the inference ran while the rest of the fan-out was still running')
  echo.calls[1]!.finish({ isError: false, content: 'second' })
  await until(first.control, () => generation.requests.length === 3)
  echo.calls[2]!.finish({ isError: false, content: 'third' })
  await flush()
  const delivered = first.control.view(id).calls.filter(call => call.target?.id === 'echo')[2]!
  assert.ok(first.control.view(id).inbox.includes(delivered.id), 'the third result is delivered but not yet consumed')
  await first.control.close()
  const restored = await setup(bindings, new MemoryStore((await Array.fromAsync(first.store.read()))), first.clock, 1)
  try {
    assert.equal((await restored.control.run(id)).status, 'completed')
    assert.deepEqual(echo.calls.map(call => call.args), ['a', 'b', 'c'])
    assert.deepEqual(outcomes(generation.requests.at(-1)!).map(result => result.outcome.content), ['first', 'second', 'third'])
  } finally { await restored.control.close() }
})

test('fan-out recovery keeps interrupted external calls unknown and never redispatches them', async () => {
  const generation = new ScriptedGeneration(), echo = controlledTool()
  generation.respond = input => input.turns.length ? answer('done') : { ...answer(''), status: 'tool_calls',
    calls: ['a', 'b', 'c'].map(id => ({ id, name: 'echo', args: id })) }
  const model = catalog(generation)
  const [routine] = composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [echo.binding], ['test-model', 'echo']).routines
  const bindings = [...model.bindings, echo.binding, routine!.binding]
  const first = await setup(bindings, undefined, undefined, 2)
  const id = await first.control.start('native', 'input', routine!.permissions, { ...limits, concurrency: 2 })
  await until(first.control, () => echo.calls.length === 3)
  echo.calls[0]!.finish({ isError: false, content: 'first' })
  await flush()
  await first.control.close()
  echo.calls[1]!.finish({ isError: false, content: 'unrecorded late result' })
  await flush()
  const restored = await setup(bindings, new MemoryStore((await Array.fromAsync(first.store.read()))), first.clock, 2)
  try {
    assert.equal((await restored.control.run(id)).status, 'completed')
    assert.deepEqual(echo.calls.map(call => call.args), ['a', 'b', 'c'])
    assert.deepEqual(outcomes(generation.requests.at(-1)!).map(result => result.outcome.status), ['completed', 'unknown', 'unknown'])
  } finally { await restored.control.close() }
})

test('cancellation and deadline retain out-of-order fan-out evidence for explicit conversation continuation', async () => {
  for (const status of ['cancelled', 'deadline'] as const) {
    const generation = new ScriptedGeneration(), echo = controlledTool()
    generation.respond = input => input.turns.length ? answer('continued') : { ...answer(''), status: 'tool_calls',
      calls: ['a', 'b'].map(id => ({ id, name: 'echo', args: id })) }
    const model = catalog(generation)
    const [routine] = composeRoutines([parseRoutine(source('tools: [echo]\nconversation: true\nport: {input: true, output: true, limits: {messages: 8, bytes: 4096, pending: 4}}\n'))],
      model, [echo.binding], ['test-model', 'echo']).routines
    const { control, clock } = await setup([...model.bindings, echo.binding, routine!.binding])
    const id = await control.start('native', 'input', routine!.permissions, limits)
    try {
      await until(control, () => echo.calls.length === 2)
      echo.calls[1]!.finish({ isError: true, content: 'second failed' })
      await flush()
      await control.pump()
      if (status === 'cancelled') await control.cancel(id)
      else { clock.time = limits.deadline; await control.pump() }
      assert.equal(control.view(id).outcome!.status, status)
      assert.equal(echo.calls[0]!.signal.aborted, true)
      echo.calls[0]!.finish({ isError: false, content: 'late first' })
      await flush()
      const next = await control.resume(id, { ...limits, deadline: clock.now() + 10_000 })
      const beforeResume = generation.requests.length
      await control.pump()
      assert.equal(generation.requests.length, beforeResume)
      await control.send(next, { id: 'continue', content: 'Report the recorded work' })
      await until(control, () => generation.requests.length > beforeResume && control.view(next).waitingInput)
      assert.equal(generation.requests.length, beforeResume + 1)
      assert.deepEqual(outcomes(generation.requests.at(-1)!).map(result => [result.id, result.outcome.status]), [['a', status], ['b', 'failed']])
      assert.equal(echo.calls.length, 2)
    } finally { await control.close() }
  }
})

test('frontmatter has one callable projection and rejects ambiguous or executable YAML', () => {
  const definition = parseRoutine(source('tools: [echo]\n'))
  assert.ok('model' in definition)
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
  const both = [new ControlledGeneration(descriptor, generation, {identity: 'controlled-model'}), new ControlledGeneration(second, generation, {identity: 'controlled-model'})]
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
  const [routine] = composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [echo], ['test-model', 'echo']).routines
  assert.ok(routine)
  const bindings = [...model.bindings, echo, routine.binding]
  const first = await setup(bindings)
  const id = await first.control.start('native', 'original', routine.permissions, limits)
  for (let pass = 0; pass < 100 && !first.control.view(id).calls[0]?.outcome; pass++) {
    await first.control.pump(); await flush()
  }
  assert.equal(first.control.view(id).calls[0]?.outcome?.status, 'completed')
  assert.equal(generation.requests.length, 1)
  const revision = first.control.revision
  const before = first.control.view(id)
  const prepared = (await modelRequest(first.history, before.calls[0]!.args!))
  assert.equal((prepared as { input: GenerationInput }).input.input, 'original')
  await first.control.close()

  const restored = await setup(bindings, new MemoryStore((await Array.fromAsync(first.store.read()))), first.clock)
  assert.deepEqual(await restored.control.run(id), { status: 'completed', content: 'Two calls completed' })
  assert.equal(count, 2)
  assert.equal(generation.requests.length, 2)
  assert.deepEqual(generation.requests[1]!.turns[0]!.response.continuation, { opaque: 'keep this exact value' })
  assert.deepEqual(generation.requests[1]!.turns[0]!.results.map(r => r.id), ['a', 'b'])
  assert.deepEqual((await restored.control.view(id, revision)), before)
  assert.equal(new Set(restored.control.view(id).calls.map(c => c.id)).size, 4)
  await assert.rejects(async () => (await restored.control.view(id, 1)), /did not exist/)
  await restored.control.close()
})

test('recorded model selection cannot change during recovery', async () => {
  const generation = new ScriptedGeneration()
  const firstCatalog = catalog(generation)
  const parsed = parseRoutine(source())
  const firstRoutine = composeRoutines([parsed], firstCatalog, [], ['test-model']).routines[0]!
  const first = await setup([...firstCatalog.bindings, firstRoutine.binding])
  const id = await first.control.start('native', 'original', firstRoutine.permissions, limits)
  for (let pass = 0; pass < 100 && !first.control.view(id).calls[0]?.outcome; pass++) {
    await first.control.pump(); await flush()
  }
  assert.equal(first.control.view(id).calls[0]?.outcome?.status, 'completed')
  await first.control.close()
  const changed = catalog(generation, { ...descriptor, version: 'changed-account' })
  const newRoutine = composeRoutines([parsed], changed, [], ['test-model']).routines[0]!
  assert.notEqual(newRoutine.binding.version, firstRoutine.binding.version)
  const next = await setup([...changed.bindings, newRoutine.binding], new MemoryStore((await Array.fromAsync(first.store.read()))))
  // Formerly finished as failed; since 2026-10-16 the work waits for its own
  // recorded routine and still never runs on the changed selection.
  await next.control.pump()
  assert.equal(next.control.view(id).outcome, null)
  next.clock.time = limits.deadline
  assert.equal((await next.control.run(id)).status, 'deadline')
  assert.equal(generation.requests.length, 1)
  await next.control.close()
})

test('native routine calls another routine as an attached execution', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = input => input.instructions.startsWith('Child') ? answer('child result')
    : input.turns.length ? answer('parent result')
      : { ...answer(''), status: 'tool_calls', calls: [{ id: 'child-call', name: 'child', args: 'child input' }] }
  const model = catalog(generation)
  const routines = composeRoutines([parseRoutine(source('', 'Child task.', 'child')), parseRoutine(source('tools: [child]\n'))],
    model, [], ['test-model', 'child']).routines
  const child = routines.find(r => r.binding.id === 'child')!
  const parent = routines.find(r => r.binding.id === 'native')!
  const { control } = await setup([...model.bindings, child.binding, parent.binding])
  const id = await control.start('native', undefined, parent.permissions, limits)
  assert.deepEqual(await control.run(id), { status: 'completed', content: 'parent result' })
  assert.equal(control.executions.length, 2)
  assert.equal((await control.outcome(control.executions.find(e => e.parentCallId !== null)!.outcome!)).content, 'child result')
  assert.equal(Object.hasOwn(generation.requests[0]!, 'input'), false)
  await control.close()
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
    const routine = composeRoutines([parseRoutine(source('output:\n  type: integer\n'))], model, [], ['test-model']).routines[0]!
    const { control } = await setup([...model.bindings, routine.binding])
    const id = await control.start('native', '', routine.permissions, limits)
    assert.equal((await control.run(id)).status, 'failed')
    assert.equal(generation.requests[0]!.input, '')
    await control.close()
  }
})

test('routine pins offered definitions instead of reading later mutations', async () => {
  const generation = new ScriptedGeneration()
  const model = catalog(generation)
  const definition = { name: 'echo', description: 'original' }
  const binding = { id: 'echo', version: '1', tool: { definition, execute: async () => ({ isError: false, content: 'ok' }) } }
  const routine = composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [binding], ['test-model', 'echo']).routines[0]!
  definition.description = 'changed'
  assert.ok('step' in routine.binding)
  const retained = new Retained(async () => {throw new Error('Unexpected external read')}, () => false, [])
  const step = await routine.binding.step({ memory: retained.memory, state: null, input: undefined, calls: [], results: [], messages: [], budget: { calls: 20, steps: 20, time_ms: 9000 } })
  const input = (await readRequest(step.calls[0]!.args, retained.memory) as { input: GenerationInput }).input
  assert.equal(input.tools[0]!.description, 'original')
  assert.equal(address(input), address(immutable(input)))
})

test('composition rejects missing dependencies, duplicate IDs, ambiguous names and missing transitive grants before IO', () => {
  const generation = new ScriptedGeneration()
  const model = catalog(generation)
  const parent = parseRoutine(source('tools: [child]\n'))
  const child = parseRoutine(source('tools: [echo]\n', 'Child task.', 'child'))
  const echo = tool(async () => ({ isError: false, content: 'echo' }))
  assert.throws(() => composeRoutines([parent], model, [], ['test-model']).routines, /unavailable/)
  assert.throws(() => composeRoutines([parent, child], model, [echo], ['test-model', 'child']).routines, /not granted: echo/)
  assert.throws(() => composeRoutines([child, child], model, [echo], ['test-model', 'echo']).routines, /Duplicate/)
  assert.equal(composeRoutines([parseRoutine(source('', 'Task.', 'echo'))], model, [echo], ['test-model']).routines.length, 1)
  assert.throws(() => composeRoutines([child], model, [echo, echo], ['test-model', 'echo']).routines, /Duplicate/)
  const alias = { ...echo, id: 'second' }
  assert.throws(() => composeRoutines([parseRoutine(source('tools: [echo, second]\n'))], model, [echo, alias],
    ['test-model', 'echo', 'second']).routines, /ambiguous/)
  const unusedGrant = composeRoutines([child], model, [echo], ['test-model', 'echo', 'invented']).routines[0]!
  assert.deepEqual(unusedGrant.permissions, ['echo', 'test-model'], 'An unused absent grant neither blocks preparation nor expands actual callable authority')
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
  const routines = composeRoutines(definitions, model, [echo], grants).routines
  const reversed = composeRoutines([...definitions].reverse(), model, [echo], [...grants].reverse()).routines
  assert.deepEqual(routines.map(r => r.binding.version), reversed.map(r => r.binding.version))
  const { control } = await setup([...model.bindings, echo, ...routines.map(r => r.binding)])
  const a = routines.find(r => r.binding.id === 'a')!
  const id = await control.start('a', 'start', a.permissions, limits)
  assert.deepEqual(await control.run(id), { status: 'completed', content: 'returned' })
  // In a cycle b can call a, so a's dependencies legitimately belong to b's closure.
  assert.deepEqual(control.executions.find(e => e.parentCallId)!.permissions, ['a', 'b', 'echo', 'test-model'])
  await control.close()

  const acyclic = composeRoutines([definitions[0]!, parseRoutine(source('permissions: []\n', 'B task.', 'b'))], model, [echo], grants).routines
  const second = await setup([...model.bindings, echo, ...acyclic.map(r => r.binding)])
  const start = await second.control.start('a', 'start', acyclic.find(r => r.binding.id === 'a')!.permissions, limits)
  assert.equal((await second.control.run(start)).status, 'completed')
  assert.deepEqual(second.control.executions.find(e => e.parentCallId)!.permissions, ['test-model'])
  await second.control.close()
})

test('self-recursion consumes the shared allowance and cannot create an unbounded tree', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = () => ({ ...answer(''), status: 'tool_calls', calls: [{ id: 'again', name: 'native', args: 'again' }] })
  const model = catalog(generation)
  const routines = composeRoutines([parseRoutine(source('tools: [native]\n'))], model, [], ['native', 'test-model']).routines
  const { control } = await setup([...model.bindings, ...routines.map(r => r.binding)])
  const id = await control.start('native', 'start', routines[0]!.permissions, { ...limits, calls: 4 })
  assert.equal((await control.run(id)).status, 'failed')
  // The child keeps its last call for a final answer and refuses the self-call beyond it,
  // so no third execution exists and both programs end at their checkpoints.
  assert.equal(control.executions.length, 2)
  // The child's last call is a tool-free final answer; its model proposes a call anyway, which is refused, and the child ends at its checkpoint.
  assert.equal(generation.requests.length, 3)
  assert.deepEqual(await Promise.all(control.executions.map(async e => ((await control.outcome(e.outcome!)).content as {reason: string; position: string}).reason)), ['Call allowance exhausted before inference', 'Call allowance exhausted before inference'])
  assert.ok(control.executions.every(e => e.outcome !== null && e.calls.every(c => c.outcome !== null)))
  await control.close()
})

test('a changed child leaves the parent snapshot waiting before a recorded tool proposal can execute', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = () => ({ ...answer(''), status: 'tool_calls', calls: [{ id: 'child', name: 'child', args: 'input' }] })
  const model = catalog(generation)
  const definitions = [parseRoutine(source('tools: [child]\n')), parseRoutine(source('', 'Child task.', 'child'))]
  const grants = ['test-model', 'child']
  const initial = composeRoutines(definitions, model, [], grants).routines
  const first = await setup([...model.bindings, ...initial.map(r => r.binding)])
  const id = await first.control.start('native', 'start', initial.find(r => r.binding.id === 'native')!.permissions, limits)
  for (let pass = 0; pass < 100 && !first.control.view(id).calls[0]?.outcome; pass++) {
    await first.control.pump(); await flush()
  }
  assert.equal(first.control.view(id).calls[0]?.outcome?.status, 'completed')
  assert.equal(first.control.view(id).calls[0]?.outcome?.status, 'completed')
  const state = (await modelState(first.control, first.control.view(id).state!)) as { composition: { routines: unknown[] } }
  assert.equal(state.composition.routines.length, 2)
  await first.control.close()
  const changed = composeRoutines([definitions[0]!, parseRoutine(source('', 'Changed child.', 'child'))], model, [], grants).routines
  const next = await setup([...model.bindings, ...changed.map(r => r.binding)], new MemoryStore((await Array.fromAsync(first.store.read()))))
  // Formerly finished as failed; since 2026-10-16 the parent waits for its own
  // recorded snapshot and the changed child never receives its proposal.
  await next.control.pump()
  assert.equal(next.control.view(id).outcome, null)
  assert.equal(next.control.executions.length, 1)
  next.clock.time = limits.deadline
  assert.equal((await next.control.run(id)).status, 'deadline')
  assert.equal(generation.requests.length, 1)
  assert.equal(next.control.executions.length, 1)
  await next.control.close()
})

test('context selection retains receipts and later child results across reopening without rewriting history', async () => {
  const generation = new ScriptedGeneration()
  let release!: () => void
  const childReady = new Promise<void>(resolve => {release = resolve})
  const execute = generation.execute.bind(generation)
  generation.execute = async args => {
    const result = await execute(args)
    if ((args as {input: GenerationInput}).input.instructions.startsWith('Child')) await childReady
    return result
  }
  generation.respond = input => input.instructions.startsWith('Child') ? answer('child evidence')
    : input.summary ? answer('finished from summary') : { ...answer(''), status: 'tool_calls', calls: [
      { id: 'child', name: 'child', args: 'original child input' }, { id: 'echo', name: 'echo', args: 'original echo input' },
    ], continuation: { original: 'provider continuation' } }
  const selections: number[] = []
  const policy: ContextPolicy = { version: '1', select: context => {
    selections.push(context.turns.length)
    return context.turns.length ? { start: context.turns.length, summary: 'Child and echo calls were admitted; use subsequent completion evidence.' } : { start: 0 }
  } }
  const model = catalog(generation)
  const echo = tool(async args => ({ isError: false, content: String(args) }))
  const routines = composeRoutines([parseRoutine(source('tools: [child: async, echo: async]\n')), parseRoutine(source('permissions: []\n', 'Child task.', 'child'))],
    model, [echo], ['test-model', 'child', 'echo'], new Map([['native', policy]])).routines
  const parent = routines.find(r => r.binding.id === 'native')!
  const bindings = [...model.bindings, echo, ...routines.map(r => r.binding)]
  const first = await setup(bindings)
  const id = await first.control.start('native', 'original parent input', parent.permissions, limits)
  await first.control.pump()
  await flush()
  await first.control.pump()
  await first.control.pump()
  await flush()
  await until(first.control, () => first.control.view(id).calls.filter(call => call.target?.id === 'test-model').length === 2)
  release()
  await flush()
  const before = first.control.view(id)
  const revision = first.control.revision
  const pending = (await modelState(first.control, before.state!)) as { pending: Omit<ContextTurn, 'results'>; context: ContextState }
  assert.equal(pending.context.turns.length, 1)
  assert.equal(pending.pending, null)
  assert.ok(pending.context.turns[0]!.results.some(result => result.outcome.status === 'accepted'))
  const child = first.control.executions.find(e => e.parentCallId)!
  assert.equal(child.outcome, null)
  assert.equal(child.calls[0]!.outcome!.status, 'completed')
  assert.deepEqual(selections, [0, 1])
  await first.control.close()

  const restored = await setup(bindings, new MemoryStore((await Array.fromAsync(first.store.read()))), first.clock)
  assert.deepEqual(await restored.control.run(id), { status: 'completed', content: 'finished from summary' })
  assert.ok(selections.length >= 2)
  assert.equal(restored.control.executions.length, 2)
  assert.deepEqual(restored.control.view(child.id).permissions, ['test-model'])
  assert.deepEqual((await restored.control.view(id, revision)), before)
  assert.deepEqual((await modelState(restored.control, before.state!)), pending)
  assert.ok(generation.requests.length >= 3)
  const shown = generation.requests.at(-1)!
  assert.deepEqual(shown.turns, [])
  assert.equal(shown.summary, 'Child and echo calls were admitted; use subsequent completion evidence.')
  assert.equal(shown.input, 'original parent input')
  const saved = (await modelState(restored.control, restored.control.view(id).state!)) as { pending: null; context: ContextState }
  assert.equal(saved.pending, null)
  assert.equal(saved.context.turns[0]!.id, before.calls[0]!.id)
  const receipt = saved.context.turns[0]!.results[0]!.outcome
  assert.equal(receipt.status, 'accepted')
  assert.ok(shown.notifications?.some(item => item.outcome.content === 'child evidence'))
  assert.ok(saved.context.selection.start >= 1)
  assert.ok(restored.control.view(id).calls.every(call => call.outcome !== null))
  await restored.control.close()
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
  const routine = composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [echo], ['test-model', 'echo'], policies).routines[0]!
  const bindings = [...model.bindings, echo, routine.binding]
  const store = new FaultStore()
  const first = await setup(bindings, store)
  const id = await first.control.start('native', 'input', routine.permissions, limits)
  await until(first.control, () => first.control.view(id).calls[1]?.outcome !== null && tools === 1)
  // The next step commits selection and request; fail the following dispatch record.
  store.failAt = first.control.revision + 1
  await assert.rejects(() => until(first.control, () => first.control.view(id).outcome !== null), /Injected persistence failure/)
  const before = first.control.view(id)
  const request = before.calls.at(-1)!
  assert.equal(request.dispatched, false)
  const prepared = (await first.control.value(request.args!))
  await first.control.close()
  const restored = await setup(bindings, new MemoryStore((await Array.fromAsync(store.read()))))
  assert.deepEqual(await restored.control.run(id), { status: 'completed', content: 'done' })
  assert.equal(selections, 2)
  assert.equal(tools, 1)
  assert.equal(generation.requests.length, 2)
  assert.deepEqual((await restored.control.value(request.args!)), prepared)
  assert.equal(restored.control.view(id).calls.at(-1)!.id, request.id)
  await restored.control.close()
})

test('invalid context selection cannot dispatch the next generation or alter granted tools', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = () => ({ ...answer(''), status: 'tool_calls', calls: [{ id: 'echo', name: 'echo' }] })
  const model = catalog(generation)
  const echo = tool(async () => ({ isError: false, content: 'evidence' }))
  const routine = composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [echo], ['test-model', 'echo'],
    new Map([['native', { version: '1', select: context => ({ start: context.turns.length ? 2 : 0 }) }]])).routines[0]!
  const { control } = await setup([...model.bindings, echo, routine.binding])
  const id = await control.start('native', undefined, routine.permissions, limits)
  assert.equal((await control.run(id)).status, 'failed')
  assert.equal(generation.requests.length, 1)
  assert.deepEqual(control.view(id).permissions, ['echo', 'test-model'])
  assert.equal(control.view(id).calls.length, 2)
  assert.ok(control.view(id).calls.every(call => call.outcome !== null))
  await control.close()
})

test('changed context policy is never used on recovery and makes no new model request', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = () => ({ ...answer(''), status: 'tool_calls', calls: [{ id: 'echo', name: 'echo' }] })
  const model = catalog(generation)
  const echo = tool(async () => ({ isError: false, content: 'evidence' }))
  const build = (version: string) => composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [echo], ['test-model', 'echo'],
    new Map([['native', { version, select: context => context.selection }]])).routines[0]!
  const initial = build('1')
  const first = await setup([...model.bindings, echo, initial.binding])
  const id = await first.control.start('native', undefined, initial.permissions, limits)
  for (let pass = 0; pass < 100 && !first.control.view(id).calls[0]?.outcome; pass++) {
    await first.control.pump(); await flush()
  }
  assert.equal(first.control.view(id).calls[0]?.outcome?.status, 'completed')
  await first.control.close()
  const changed = build('2')
  assert.notEqual(changed.binding.version, initial.binding.version)
  const restored = await setup([...model.bindings, echo, changed.binding], new MemoryStore((await Array.fromAsync(first.store.read()))))
  // Formerly finished as failed; since 2026-10-16 the work waits for its own
  // recorded policy and the changed one never issues a request.
  await restored.control.pump()
  assert.equal(restored.control.view(id).outcome, null)
  restored.clock.time = limits.deadline
  assert.equal((await restored.control.run(id)).status, 'deadline')
  assert.equal(generation.requests.length, 1)
  await restored.control.close()
  assert.throws(() => build(''), /Invalid routine context policy/)
  assert.throws(() => composeRoutines([parseRoutine(source())], model, [], ['test-model'],
    new Map([['missing', { version: '1', select: context => context.selection }]])).routines, /Invalid routine context policy/)
})

test('a response generated after selection continues under the same prefix without a second edit', async () => {
  const generation = new ScriptedGeneration()
  generation.respond = input => input.summary && input.turns.length ? answer('done')
    : { ...answer(''), status: 'tool_calls', calls: [{ id: 'provider-reused', name: 'echo' }], continuation: { opaque: 'retained' } }
  const model = catalog(generation)
  const echo = tool(async () => ({ isError: false, content: 'evidence' }))
  const routine = composeRoutines([parseRoutine(source('tools: [echo]\n'))], model, [echo], ['test-model', 'echo'],
    new Map([['native', { version: '1', select: context => context.turns.length
      ? { start: 1, summary: 'First exchange was processed.' } : { start: 0 } }]])).routines[0]!
  const { control } = await setup([...model.bindings, echo, routine.binding])
  const id = await control.start('native', undefined, routine.permissions, limits)
  assert.equal((await control.run(id)).status, 'completed')
  assert.deepEqual(generation.changes, [false, true, false])
  assert.deepEqual(generation.requests.map(request => request.turns.length), [0, 0, 1])
  assert.deepEqual(generation.requests[2]!.turns[0]!.response.continuation, { opaque: 'retained' })
  await control.close()
})

test('native transfers deliver async completion to the active generator without a routing model',async()=>{
  const generation=new ScriptedGeneration(),echo=controlledTool(),model=catalog(generation)
  generation.respond=input=>{
    if(input.instructions.trim()==='A')return !input.turns.length
      ?{...answer(''),status:'tool_calls',calls:[{id:'one',name:'echo',args:'work'}]}:answer('A output')
    if(input.instructions.trim()==='F'){assert.equal(input.input,'A output');return answer('F output')}
    assert.equal(input.instructions.trim(),'G');assert.equal(input.input,'F output')
    if(input.notifications?.length)return {...answer(''),status:'tool_calls',calls:[{id:'verify',name:'echo',args:'check'}]}
    return input.turns.some(turn=>turn.notifications?.length)?answer('received DONE'):answer('waiting')
  }
  const routines=composeRoutines([
    parseRoutine(source('tools: [echo: async]\nnext: F\n','A','A')),
    parseRoutine(source('next: G\n','F','F')),parseRoutine(source('tools: [echo]\n','G','G')),
  ],model,[echo.binding],['test-model','echo','F','G']).routines
  const {control}=await setup([...model.bindings,echo.binding,...routines.map(r=>r.binding)])
  try{
    const id=await control.start('A','start',routines.find(r=>r.binding.id==='A')!.permissions,{...limits,calls:30,steps:60})
    await until(control,()=>generation.requests.some(r=>r.instructions.trim()==='G'))
    assert.equal(control.view(id).position?.target.id,'G');assert.equal(echo.calls.length,1)
    echo.calls[0]!.finish({isError:false,content:'DONE'})
    await until(control,()=>echo.calls.length===2)
    echo.calls[1]!.finish({isError:false,content:'verified'})
    assert.deepEqual(await control.run(id),{status:'completed',content:'received DONE'})
    assert.equal(control.executions.length,1)
    assert.equal(generation.requests.flatMap(r=>r.notifications??[]).length,1)
  }finally{await control.close()}
})

test('a synchronous native child returns the result of its entire continuation',async()=>{
  const generation=new ScriptedGeneration(),model=catalog(generation)
  generation.respond=input=>input.instructions.trim()==='parent'
    ?input.turns.length?answer(String(input.turns[0]!.results[0]!.outcome.content))
      :{...answer(''),status:'tool_calls',calls:[{id:'one',name:'B',args:'start'}]}
    :answer(input.instructions.trim()==='B'?'intermediate':'FINAL')
  const routines=composeRoutines([
    parseRoutine(source('tools: [B]\n','parent','A')),
    parseRoutine(source('next: C\n','B','B')),parseRoutine(source('','C','C')),
  ],model,[],['test-model','B','C']).routines
  const {control}=await setup([...model.bindings,...routines.map(r=>r.binding)])
  try{
    const id=await control.start('A','start',routines.find(r=>r.binding.id==='A')!.permissions,{...limits,steps:60})
    assert.deepEqual(await control.run(id),{status:'completed',content:'FINAL'})
    const parent=generation.requests.filter(r=>r.instructions.trim()==='parent')
    assert.equal(parent.length,2)
    assert.equal(parent[1]!.turns[0]!.results[0]!.outcome.status,'completed')
    assert.equal(control.executions.length,2)
  }finally{await control.close()}
})

test('completion arriving during a transferring decision is delivered to its successor without rerunning the decision', async () => {
  const generation = new ScriptedGeneration(), echo = controlledTool()
  const pending = Promise.withResolvers<GenerationResult>()
  const execute = generation.execute.bind(generation)
  generation.execute = async args => {
    const input = (args as {input: GenerationInput}).input
    if (input.instructions.trim() !== 'F') return execute(args)
    generation.requests.push(input)
    return {isError: false, content: await pending.promise}
  }
  generation.respond = input => {
    if (input.instructions.trim() === 'A') return input.turns.length ? answer('A output')
      : {...answer(''), status: 'tool_calls', calls: [{id: 'one', name: 'echo', args: 'work'}]}
    assert.equal(input.instructions.trim(), 'G')
    assert.equal(input.notifications?.[0]?.outcome.content, 'late')
    return answer('done')
  }
  const model = catalog(generation)
  const routines = composeRoutines([
    parseRoutine(source('tools: [echo: async]\nnext: F\n', 'A', 'A')),
    parseRoutine(source('next: G\n', 'F', 'F')), parseRoutine(source('', 'G', 'G')),
  ], model, [echo.binding], ['test-model', 'echo', 'F', 'G']).routines
  const {control} = await setup([...model.bindings, echo.binding, ...routines.map(r => r.binding)])
  try {
    const id = await control.start('A', 'start', routines[0]!.permissions, {...limits, steps: 60})
    await until(control, () => generation.requests.some(r => r.instructions.trim() === 'F'))
    echo.calls[0]!.finish({isError: false, content: 'late'})
    await flush()
    pending.resolve(answer('F output'))
    assert.deepEqual(await control.run(id), {status: 'completed', content: 'done'})
    assert.equal(generation.requests.filter(r => r.instructions.trim() === 'F').length, 1)
    assert.equal(generation.requests.find(r => r.instructions.trim() === 'F')!.notifications, undefined)
  } finally { await control.close() }
})

test('a native Tool continuation lowers to a recorded call under the same invocation', async t => {
  const generation = new ScriptedGeneration(), model = catalog(generation)
  const echo = tool(async value => ({isError: false, content: value as Json}))
  const composed = composeRoutines([parseRoutine(source('next: echo\n'))], model, [echo], ['test-model', 'echo'])
  const {control} = await setup([...model.bindings, echo, ...composed.bindings])
  t.after(() => control.close())
  const id = await control.start('native', 'Work', composed.routines[0]!.permissions, limits)
  assert.deepEqual(await control.run(id), {status: 'completed', content: 'done'})
  assert.equal(control.executions.length, 1)
  assert.deepEqual(control.view(id).calls.map(call => call.target?.definition.name), ['generate', 'echo'])
  assert.equal(generation.requests.length, 1)
})


test("machine.context.read reads the exact calling position input after a transfer", async () => {
  const generation = new ScriptedGeneration(), model = catalog(generation)
  let control: Control
  const reader = contextTool({atCall: id => control.queries.atCall(id), value: ref => control.value(ref), describeState: view => control.describeState(view)})
  const child = {id: 'child', version: '1', definition: {name: 'child', description: 'Read caller', input: {}, output: {}},
    step: ({state, results}: import('../machine/control/step.ts').StepInput) => state === null
      ? {state: 1, consume: [], calls: [{target: "machine.context.read", args: {}}]}
      : {state, consume: results.map(r => r.id), calls: [], result: results[0]!.outcome}}
  generation.respond = input => {
    if (input.instructions.trim() === 'A') return answer('stage input')
    if (!input.turns.length) return {...answer(''), status: 'tool_calls', calls: [{id: 'read', name: 'child', args: 'read'}]}
    const result = input.turns[0]!.results[0]!.outcome
    assert.equal(result.status, 'completed')
    assert.equal((result.content as any).input, 'stage input')
    assert.equal((result.content as any).calls.length, 2, 'Only calls from F are presented')
    return answer('checked')
  }
  const imported = new Map([['child', {target: targetOf(child), permissions: ["machine.context.read"]} ]])
  const routines = composeRoutines([parseRoutine(source('next: F\n', 'A', 'A')),
    parseRoutine(source('tools: [child]\n', 'F', 'F'))], model, [reader], ['test-model', 'F', 'child', "machine.context.read"], new Map(), false, imported).routines
  const opened = await setup([...model.bindings, reader, child, ...routines.map(r => r.binding)])
  control = opened.control
  try {
    const id = await control.start('A', 'original input', routines[0]!.permissions, {...limits, steps: 40})
    assert.deepEqual(await control.run(id), {status: 'completed', content: 'checked'})
  } finally { await control.close() }
})

test('a conversational transfer retains the visible local answer before the next routine answers', async () => {
  const generation = new ScriptedGeneration(), model = catalog(generation)
  generation.respond = input => answer(input.instructions.trim() === 'A' ? 'First visible answer' : 'Final answer')
  const routines = composeRoutines([
    parseRoutine(source('conversation: true\nport: {input: true, output: true, limits: {messages: 16, bytes: 4096, pending: 4}}\nnext: F\n', 'A', 'A')),
    parseRoutine(source('', 'F', 'F')),
  ], model, [], ['test-model', 'F']).routines
  const {control} = await setup([...model.bindings, ...routines.map(r => r.binding)])
  try {
    const id = await control.start('A', 'start', routines[0]!.permissions, {...limits, steps: 30})
    assert.deepEqual(await control.run(id), {status: 'completed', content: 'Final answer'})
    const output = control.view(id).ports[id]!.records.filter(r => r.direction === 'output')
    assert.equal(output.length, 1)
    assert.equal((await control.value(output[0]!.content) as any).response.content, 'First visible answer')
  } finally {await control.close()}
})
