import {ControlledGeneration} from './fixtures/model-resource.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Compaction} from '../machine/context/compaction.ts'
import {contextPolicy} from '../composition/context-policy.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
import type {Generation, GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import {readContent} from '../machine/ports/content.ts'
import type {Json} from '../machine/memory/value.ts'
import {composeRoutines} from '../composition/native.ts'
import {composeRoutines as composeWithPolicy} from '../native/compose.ts'
import type {ContextManagement} from '../machine/context/policy.ts'
import {parseRoutine} from '../native/parse.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {setup, tool, limits, flush, modelState} from './helpers.ts'
import {readRequest} from '../machine/models/request.ts'
import {readTrajectory} from '../machine/context/trajectory.ts'
import {encode} from '../machine/memory/value.ts'
import type {Reference} from '../machine/memory/memory.ts'

const descriptor: GenerationDescriptor = {connection: 'model', version: '1', provider: 'fixture', id: 'fixture',
  operation: 'generation', input_modalities: ['text', 'image'], output_modalities: ['text'], interaction: 'request',
  context_length: 8192, max_output_tokens: 512, tools: true, structured_output: true,
  settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
  defaults: {max_output_tokens: 512}, pricing: null, source: 'fixture', observed_at: '2026-09-28'}
const response = (text: string, calls: GenerationResult['calls'] = [], usage: Json = null): GenerationResult => ({
  status: calls.length ? 'tool_calls' : 'completed', text, calls, usage, continuation: null, metadata: null})

test('repeated default compaction advances durable base across restart and retains all original effects', async () => {
  let effects = 0, summaries = 0
  const requests: GenerationInput[] = []
  const generation: Generation = {
    definition: {name: 'generate', description: 'Repeated compaction witness', input: {type: 'object'}, output: {type: 'object'}},
    prepare: input => ({input}),
    async execute(args) {
      const input = (args as {input: GenerationInput}).input
      if (input.instructions === contextPolicy.compaction.instructions) {
        summaries++
        return {isError: false, content: response('Completed effects remain in the retained trajectory. '.repeat(12))}
      }
      requests.push(input)
      assert.ok(input.turns.length <= 3)
      return {isError: false, content: effects === 64 ? response('done')
        : response('', [{id: `effect-${effects}`, name: 'effect'}], {total_tokens: 5000})}
    },
  }
  const effect = tool(async () => ({isError: false, content: `original-effect-${++effects}`}), 'effect')
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, generation, {identity: 'controlled-model'})])
  const source = parseRoutine('---\nname: main\ndescription: Repeated default compaction\nmodel: {provider: fixture, id: fixture}\ntools: [effect]\n---\nComplete the original task.')
  const routine = composeRoutines([source], catalog, [effect], ['model', 'effect']).routines[0]!
  const bindings = [...catalog.bindings, effect, routine.binding]
  let subject = await setup(bindings)
  const id = await subject.control.start('main', 'Exact original input', routine.permissions, {...limits, calls: 1000, steps: 2000})
  let restarted = false
  try {
    for (let pass = 0; pass < 3000 && !subject.control.view(id).outcome; pass++) {
      await subject.control.pump(); await flush()
      if (!restarted && effects >= 32 && subject.control.view(id).calls.every(call => call.outcome)) {
        const records = await Array.fromAsync(subject.store.read())
        await subject.control.close()
        subject = await setup(bindings, new MemoryStore(records))
        restarted = true
      }
    }
    assert.equal(restarted, true)
    assert.deepEqual(await subject.control.outcome(subject.control.view(id).outcome!), {status: 'completed', content: 'done'})
    assert.equal(effects, 64)
    assert.ok(summaries >= 40)
    assert.ok(requests.every(input => input.input === 'Exact original input'))
    const state = await subject.control.value(subject.control.view(id).state!) as {context: Reference}
    const reader = {get: (ref: string) => subject.control.value(ref)}
    const selected = await readTrajectory(state.context, reader)
    const full = await readTrajectory(state.context, reader, true)
    assert.ok(selected.context.turns.length <= 2)
    assert.equal(full.context.turns.filter(turn => turn.response.calls.length).length, 64)
    assert.ok(encode(selected.trajectory).length < 1400, 'Summary and retained memberships must be shared content')
    assert.equal(new Set(subject.control.view(id).calls.filter(call => call.target?.id === 'effect').map(call => call.id)).size, 64)
  } finally {await subject.control.close()}
})

function fixture(overflow = false, large = false, outputTokens = 512, capacity = false, management: ContextManagement = contextPolicy) {
  let effects = 0
  const inputs: GenerationInput[] = []
  const summarizations: GenerationInput[] = []
  const model: Generation = {
    definition: {name: 'generate', description: 'Observed generation', input: {type: 'object'}, output: {type: 'object'}},
    prepare: (input, settings) => {
      assert.equal(settings.max_output_tokens, input.instructions === contextPolicy.compaction.instructions
        ? Math.min(outputTokens, contextPolicy.compaction.max_output_tokens) : outputTokens)
      return {input}
    },
    async execute(args) {
      const input = (args as {input: GenerationInput}).input
      inputs.push(input)
      // The provider alone refuses an input above its capacity.
      if (capacity && Buffer.byteLength(encode(input as unknown as Json)) > 2 * (Math.max(descriptor.context_length, outputTokens * 2) - outputTokens))
        return {isError: true, content: {error: {type: 'context_length_exceeded'}}}
      if (input.instructions === contextPolicy.compaction.instructions) {
        summarizations.push(input)
        assert.deepEqual(input.tools, [])
        assert.equal(input.output, undefined)
        return {isError: false, content: response('The recorded task is retained. Three side effects completed. Do not repeat them.')}
      }
      if (overflow && input.turns.length >= 3 && !input.summary) return {isError: true, content: {error: {type: 'context_length_exceeded'}}}
      if (effects >= 3) {
        assert.ok(input.summary)
        return {isError: false, content: response('done')}
      }
      return {isError: false, content: response('', [{id: `effect-${effects}`, name: 'effect', args: 'execute'}], overflow ? null : {total_tokens: 5000})}
    },
  }
  const effect = tool(async () => ({isError: false, content: ++effects === 1
    ? {parts: [{text: 'Observed image'}, {mediaType: 'image/png', raw: 'AAAA'}]}
    : large ? 'Evidence💚'.repeat(5000) : 'Observed result'}), 'effect')
  assert.ok('tool' in effect)
  const effectBinding = {...effect, tool: {...effect.tool, definition: {...effect.tool.definition, output: {}}}}
  const catalog = new ModelCatalog([new ControlledGeneration({...descriptor, max_output_tokens: outputTokens,
    context_length: Math.max(descriptor.context_length, outputTokens * 2), defaults: {max_output_tokens: outputTokens}}, model, {identity: 'controlled-model'})])
  // No compaction field, dependency, grant or summary routine.
  const source = parseRoutine('---\nname: nested\ndescription: Default context witness\nmodel: {provider: fixture, id: fixture}\ntools: [effect]\n---\nComplete the task.')
  const routine = composeWithPolicy(management, [source], catalog, [effectBinding], ['model', 'effect']).routines[0]!
  const parent = {id: 'parent', version: '1', definition: {name: 'parent', description: 'Outer composition'},
    step: ({state, results}: any) => state === null
      ? {state: true, consume: [], calls: [{target: 'nested', permissions: routine.permissions, args: 'Original goal'}]}
      : {state, consume: results.map((r: any) => r.id), calls: [], result: results[0].outcome}}
  return {bindings: [...catalog.bindings, effectBinding, routine.binding, parent], inputs, summarizations, effects: () => effects}
}

test('context repair stops at the host policy allowance without repeating accepted effects', async () => {
  const f = fixture(true, true, 512, true, {...contextPolicy, compaction: {...contextPolicy.compaction, max_attempts: 1}})
  const {control} = await setup(f.bindings)
  try {
    const id = await control.start('parent', undefined, ['model', 'effect', 'nested'], {...limits, calls: 100, steps: 100})
    const outcome = await control.run(id)
    assert.equal(outcome.status, 'failed')
    assert.equal((outcome.content as any).error.type, 'context_repair_exhausted')
    assert.equal((outcome.content as any).error.attempts, 1)
    const effects = f.effects(), summaries = f.summarizations.length
    assert.ok(effects > 0)
    assert.ok(summaries > 0)
    assert.deepEqual(await control.run(id), outcome)
    assert.equal(f.effects(), effects)
    assert.equal(f.summarizations.length, summaries)
  } finally {await control.close()}
})

test('nested generation compacts by default and reactive overflow cannot pin a media-bearing prefix', async () => {
  for (const overflow of [false, true]) {
    const f = fixture(overflow)
    const {control} = await setup(f.bindings)
    try {
      const id = await control.start('parent', undefined, ['model', 'effect', 'nested'], {...limits, calls: 100, steps: 100})
      assert.deepEqual(await control.run(id), {status: 'completed', content: 'done'})
      assert.equal(f.effects(), 3)
      assert.ok(f.summarizations.length)
      const final = f.inputs.filter(input => input.instructions !== contextPolicy.compaction.instructions).at(-1)!
      assert.equal(final.observation!.context.has_summary, true)
      assert.ok(final.observation!.context.omitted_turns > 0)
      assert.ok(f.summarizations.some(input => readContent(input.input)?.parts.some(part => 'raw' in part && part.raw === 'AAAA')))
      assert.ok(f.summarizations.every(input => typeof input.input !== 'string' || !input.input.includes('AAAA')))
      const child = control.executions.find(execution => execution.target.id === 'nested')!
      const state = await modelState(control, child.state!) as any
      assert.equal(state.context.turns.length, 3)
      assert.ok(state.context.selection.derivation.source.startsWith('sha256:'))
      assert.ok(state.context.selection.derivation.calls.every((id: string) => child.calls.some(call => call.id === id)))
      assert.deepEqual(state.context.turns[0].results[0].outcome.content.parts[1], {mediaType: 'image/png', raw: 'AAAA'})
    } finally {await control.close()}
  }
})

test('large evidence is partitioned without splitting Unicode or losing bytes', () => {
  const text = 'a💚日本語'.repeat(5000)
  // The absolute cap bounds a long-context model below its fraction; a model below the cap keeps the fraction.
  assert.equal(new Compaction(1_050_000, 32768, contextPolicy.compaction).options.max_tokens, 160000)
  const {max_input_tokens: _cap, ...uncapped} = contextPolicy.compaction
  assert.equal(new Compaction(1_050_000, 32768, uncapped).options.max_tokens, Math.floor((1_050_000 - 32768) * 0.6))
  const compaction = new Compaction(8192, 512, contextPolicy.compaction)
  const fragments = compaction.fragments(text)
  assert.ok(fragments.length > 1)
  assert.equal(fragments.join(''), text)
  for (const fragment of fragments) {
    assert.equal(typeof fragment, 'string')
    assert.equal((fragment as string).isWellFormed(), true)
    assert.ok(new TextEncoder().encode(fragment as string).length <= (8192 - 512) / 2)
  }
})

test('automatic summaries have a separate output bound without reducing the authoring allowance', async () => {
  const f = fixture(true, false, 65536)
  const {control} = await setup(f.bindings)
  try {
    const id = await control.start('parent', undefined, ['model', 'effect', 'nested'], {...limits, calls: 100, steps: 100})
    assert.equal((await control.run(id)).status, 'completed')
    assert.ok(f.summarizations.length)
    assert.equal(f.effects(), 3)
  } finally {await control.close()}
})

test('accepted partial compaction resumes after reopening without replaying completed effects or inference', async () => {
  const f = fixture(true, true)
  const first = await setup(f.bindings)
  const id = await first.control.start('parent', undefined, ['model', 'effect', 'nested'], {...limits, calls: 100, steps: 100})
  for (let n = 0; n < 100 && !f.summarizations.length; n++) {await first.control.pump(); await flush()}
  assert.equal(f.summarizations.length, 1)
  const before = f.inputs.length
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const restored = await setup(f.bindings, new MemoryStore(records))
  try {
    assert.deepEqual(await restored.control.run(id), {status: 'completed', content: 'done'})
    assert.equal(f.effects(), 3)
    assert.ok(f.inputs.length > before)
    const signatures = f.summarizations.map(input => JSON.stringify(input))
    assert.equal(new Set(signatures).size, signatures.length)
  } finally {await restored.control.close()}
})

test('default compaction bounds empty-summary correction and does not retry refusal', async () => {
  for (const refusal of [false, true]) {
    const f = fixture(true)
    let attempts = 0
    const bindings = f.bindings.map(binding => binding.id !== 'model' || !('tool' in binding) ? binding : {...binding,
      tool: {...binding.tool, execute: async (args: unknown, call: Parameters<Generation['execute']>[1]) => {
        if ((await readRequest(args, call.memory) as {input: GenerationInput}).input.instructions !== contextPolicy.compaction.instructions) return binding.tool.execute(args, call)
        attempts++
        return {isError: false, content: {...response(''), status: refusal ? 'refused' : 'completed'}}
      }}})
    const {control} = await setup(bindings)
    try {
      const id = await control.start('parent', undefined, ['model', 'effect', 'nested'], {...limits, calls: 100, steps: 100})
      assert.equal((await control.run(id)).status, 'failed')
      assert.equal(attempts, refusal ? 1 : 3)
      assert.equal(f.effects(), 3)
    } finally {await control.close()}
  }
})

test('cancelling default compaction preserves history and cannot restart inference on reopen', async () => {
  const f = fixture(true)
  let summaries = 0
  const bindings = f.bindings.map(binding => binding.id !== 'model' || !('tool' in binding) ? binding : {...binding,
    tool: {...binding.tool, execute: async (args: unknown, call: Parameters<Generation['execute']>[1]) => {
      if ((await readRequest(args, call.memory) as {input: GenerationInput}).input.instructions !== contextPolicy.compaction.instructions) return binding.tool.execute(args, call)
      summaries++
      return new Promise<never>((_resolve, reject) => call.signal.addEventListener('abort', () => reject(new Error('Cancelled')), {once: true}))
    }}})
  const first = await setup(bindings)
  const id = await first.control.start('parent', undefined, ['model', 'effect', 'nested'], {...limits, calls: 100, steps: 100})
  for (let n = 0; n < 100 && !summaries; n++) {await first.control.pump(); await flush()}
  assert.equal(summaries, 1)
  await first.control.cancel(id)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const restored = await setup(bindings, new MemoryStore(records))
  try {
    assert.equal((await restored.control.run(id)).status, 'cancelled')
    assert.equal(summaries, 1)
    assert.equal(f.effects(), 3)
  } finally {await restored.control.close()}
})

test('concurrent agents compact independently under the shared model capacity', async () => {
  const effects = new Map<string, number>()
  let active = 0, peak = 0, summaries = 0
  const model: Generation = {
    definition: {name: 'generate', description: 'Concurrent model witness', input: {type: 'object'}, output: {type: 'object'}},
    prepare: input => ({input}),
    async execute(args) {
      active++; peak = Math.max(peak, active)
      await flush()
      try {
        const input = (args as {input: GenerationInput}).input
        if (input.instructions === contextPolicy.compaction.instructions) {
          summaries++
          return {isError: false, content: response('The completed effects are retained. Continue without repeating them.')}
        }
        const key = String(input.input)
        return {isError: false, content: input.summary ? response(key)
          : response('', [{id: `effect-${input.turns.length}`, name: 'effect', args: key}], {total_tokens: 5000})}
      } finally {active--}
    },
  }
  const effect = tool(async key => {
    const name = String(key)
    effects.set(name, (effects.get(name) ?? 0) + 1)
    return {isError: false, content: name}
  }, 'effect')
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, model, {identity: 'controlled-model'})])
  const routine = composeRoutines([parseRoutine('---\nname: worker\ndescription: Independent agent\nmodel: {provider: fixture, id: fixture}\ntools: [effect]\n---\nPerform work.')],
    catalog, [effect], ['model', 'effect']).routines[0]!
  const {control} = await setup([...catalog.bindings, effect, routine.binding], new MemoryStore(), undefined, 2)
  try {
    const ids = await Promise.all(Array.from({length: 8}, (_, n) => control.start('worker', `task-${n}`, routine.permissions,
      {...limits, calls: 64, steps: 64})))
    const outcomes = await Promise.all(ids.map(id => control.run(id)))
    assert.deepEqual(outcomes, ids.map((_, n) => ({status: 'completed', content: `task-${n}`})))
    assert.equal(summaries, 8)
    assert.equal(peak, 2)
    assert.deepEqual([...effects.values()], Array(8).fill(3))
    for (const [n, id] of ids.entries()) {
      const state = await modelState(control, control.view(id).state!) as any
      assert.ok(state.context.turns.flatMap((turn: any) => turn.notifications ?? []).every((item: any) => item.outcome.content === `task-${n}`))
      assert.ok(state.context.turns.every((turn: any) => turn.results.every((result: any) => result.outcome.status === 'accepted' || result.outcome.content === `task-${n}`)))
    }
  } finally {await control.close()}
})

test('a provider capacity refusal compacts completed evidence without repeating accepted effects', async () => {
  const f = fixture(true, true, 512, true)
  const {control} = await setup(f.bindings)
  try {
    const id = await control.start('parent', undefined, ['model', 'effect', 'nested'], {...limits, calls: 100, steps: 100})
    assert.equal((await control.run(id)).status, 'completed')
    assert.equal(f.effects(), 3)
    assert.ok(f.summarizations.length)
    const failed = control.executions.flatMap(execution => execution.calls).filter(call => call.outcome?.status !== 'completed')
    assert.ok(failed.length > 0, 'The provider received and refused the oversized input')
    assert.ok(failed.every(call => call.target?.id === 'model'))
  } finally {await control.close()}
})

test('a model that calls again for results a summary dropped ends at the overflow allowance, not in a loop', async () => {
  const management = {...contextPolicy, compaction: {...contextPolicy.compaction, max_attempts: 2}}
  let reads = 0, summaries = 0
  const model: Generation = {
    definition: {name: 'generate', description: 'Observed generation', input: {type: 'object'}, output: {type: 'object'}},
    prepare: input => ({input}),
    async execute(args) {
      const input = (args as {input: GenerationInput}).input
      if (input.instructions === contextPolicy.compaction.instructions) {
        summaries++
        return {isError: false, content: response('The file was read; its text is needed to edit it.')}
      }
      // Each read alone exceeds the context; a summary of it cannot replace it.
      if (Buffer.byteLength(encode(input as unknown as Json)) > 15000) return {isError: true, content: {error: {type: 'context_length_exceeded'}}}
      return {isError: false, content: response('', [{id: `read-${reads}`, name: 'read', args: 'index.html'}])}
    },
  }
  const read = tool(async () => ({isError: false, content: (++reads, 'page text '.repeat(2000))}), 'read')
  assert.ok('tool' in read)
  const binding = {...read, tool: {...read.tool, definition: {...read.tool.definition, output: {}}}}
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, model, {identity: 'controlled-model'})])
  const source = parseRoutine('---\nname: nested\ndescription: Repeated read witness\nmodel: {provider: fixture, id: fixture}\ntools: [read]\n---\nEdit the page.')
  const routine = composeWithPolicy(management, [source], catalog, [binding], ['model', 'read']).routines[0]!
  const parent = {id: 'parent', version: '1', definition: {name: 'parent', description: 'Outer composition'},
    step: ({state, results}: any) => state === null
      ? {state: true, consume: [], calls: [{target: 'nested', permissions: routine.permissions, args: 'Edit the page'}]}
      : {state, consume: results.map((r: any) => r.id), calls: [], result: results[0].outcome}}
  const {control} = await setup([...catalog.bindings, binding, routine.binding, parent])
  try {
    const id = await control.start('parent', undefined, ['model', 'read', 'nested'], {...limits, calls: 200, steps: 200})
    const outcome = await control.run(id)
    assert.equal(outcome.status, 'failed', JSON.stringify(outcome))
    assert.equal((outcome.content as any).error.type, 'context_repair_exhausted')
    assert.equal((outcome.content as any).error.attempts, 2)
    assert.equal(reads, 3, 'Two repairs, then the third overflow ends the position')
    assert.ok(summaries >= 2)
  } finally {await control.close()}
})
