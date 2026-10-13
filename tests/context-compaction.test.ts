import {ControlledGeneration} from './fixtures/model-resource.ts'
import { test } from 'node:test'
import { Context } from '../machine/context/context.ts'
import { summaryInput } from '../machine/context/compaction.ts'
import assert from 'node:assert/strict'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
import type { Generation, GenerationInput, GenerationResult } from '../machine/models/generation.ts'
import type { Json } from '../machine/memory/value.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { normalizeUsage } from '../adapters/models/usage.ts'
import { setup, limits, tool, flush, FaultStore, modelState } from './helpers.ts'
import {readRequest} from '../machine/models/request.ts'

const descriptor: GenerationDescriptor = {
  connection: 'model', version: '1', provider: 'test', id: 'test', operation: 'generation',
  input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', tools: true, structured_output: true,
  context_length: 1000, max_output_tokens: 100, settings: { type: 'object',
    properties: { max_output_tokens: { type: 'integer' } }, additionalProperties: false }, defaults: { max_output_tokens: 80 },
  pricing: null, source: 'test fixture', observed_at: '2026-09-25',
}
const source = (name: string, extra = '', instruction = name) => parseRoutine(`---\nname: ${name}\ndescription: Context witness\nmodel:\n  provider: test\n  id: test\n${extra}---\n${instruction}\n`)
const answer = (text: string, total: Json = 100): GenerationResult => ({ status: 'completed', text, calls: [],
  continuation: null, usage: { total_tokens: total }, metadata: null })
const ask = (text: string, total: Json = 100): GenerationResult => ({ ...answer('', total), status: 'tool_calls',
  calls: [{ id: 'provider-id', name: 'echo', args: text }] })
class Model implements Generation {
  definition = { name: 'generate', description: 'Controlled model', input: { type: 'object' as const }, output: { type: 'object' as const } }
  inputs: GenerationInput[] = []
  respond: (input: GenerationInput) => GenerationResult = input => input.summary ? answer('done') : ask('evidence')
  prepare(input: GenerationInput, _settings: unknown, contextChanged = false): Json { return { input, contextChanged } }
  async execute(args: unknown) {
    const input = (args as { input: GenerationInput }).input
    this.inputs.push(input)
    return { isError: false, content: this.respond(input) }
  }
}
function fixture(options = '{max_tokens: 100, keep_turns: 0, summary: compaction}', echo = tool(async args => ({ isError: false, content: String(args) }))) {
  const model = new Model()
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, model, {identity: 'controlled-model'})])
  const definitions = [source('main', `tools: [echo: async]\ncompaction: ${options}\n`), source('compaction')]
  const routines = composeRoutines(definitions, catalog, [echo], ['model', 'echo', 'compaction']).routines
  const main = routines.find(routine => routine.binding.id === 'main')!
  return { model, catalog, definitions, echo, main, bindings: [...catalog.bindings, echo, ...routines.map(routine => routine.binding)] }
}
async function until(control: Awaited<ReturnType<typeof setup>>['control'], condition: () => boolean) {
  for (let pass = 0; pass < 40; pass++) {
    if (condition()) return
    await control.pump()
    await flush()
  }
  throw new Error('Compaction witness did not reach its boundary')
}

test('adapters normalize observed usage including cached input without inventing missing counts', () => {
  assert.deepEqual(normalizeUsage({ input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 40, cache_creation_input_tokens: 5 },
    ['input_tokens', 'output_tokens'], ['cache_creation_input_tokens', 'cache_read_input_tokens']),
  { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 40, cache_creation_input_tokens: 5, total_tokens: 57 })
  assert.deepEqual(normalizeUsage({ prompt_tokens: 20, completion_tokens: 3, cost: 0.1, prompt_tokens_details: { cached_tokens: 15 } },
    ['prompt_tokens', 'completion_tokens']), { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23, cost: 0.1, prompt_tokens_details: { cached_tokens: 15 } })
  for (const missing of [null, -1, 1.5, '10', Number.MAX_SAFE_INTEGER]) {
    const usage = normalizeUsage({ prompt_tokens: missing, completion_tokens: 2 }, ['prompt_tokens', 'completion_tokens']) as { total_tokens: Json }
    assert.equal(usage.total_tokens, null)
  }
  assert.equal(normalizeUsage(null, ['input_tokens', 'output_tokens']), null)
  assert.equal((normalizeUsage({ input_tokens: 1, output_tokens: 1, cache_read_input_tokens: null },
    ['input_tokens', 'output_tokens'], ['cache_read_input_tokens']) as any).total_tokens, null)
})

test('usage threshold summarizes only the newly excluded prefix, preserves a suffix and original evidence', async () => {
  const f = fixture('{max_tokens: 100, keep_turns: 1, summary: compaction}')
  let primary = 0, summaries = 0
  f.model.respond = input => input.instructions.trim() === 'compaction' ? answer(`Summary ${++summaries}`)
    : ++primary === 1 ? ask('alpha', 40) : primary === 2 ? ask('beta') : primary === 3 ? ask('gamma') : answer('done')
  const { control } = await setup(f.bindings)
  const id = await control.start('main', 'Original task', f.main.permissions, { ...limits, steps: 30 })
  try {
    assert.deepEqual(await control.run(id), { status: 'completed', content: 'done' })
    assert.equal(summaries, 2)
    const summaryInputs = f.model.inputs.filter(input => input.instructions.trim() === 'compaction').map(input => JSON.parse(String(input.input)))
    assert.equal(summaryInputs[0].input, 'Original task')
    assert.equal(summaryInputs[0].previous_summary, null)
    assert.deepEqual(summaryInputs[0].exchanges.map((turn: any) => turn.results[0].outcome.content), ['alpha'])
    assert.equal(summaryInputs[1].previous_summary, 'Summary 1')
    assert.deepEqual(summaryInputs[1].exchanges.map((turn: any) => turn.results[0].outcome.content), ['beta'])
    const shown = f.model.inputs.at(-1)!
    assert.equal(shown.summary, 'Summary 2')
    assert.deepEqual(shown.turns.map(turn => turn.results[0]!.outcome.content), ['gamma'])
    assert.equal(shown.tools.some(tool => tool.name === 'compaction'), false)
    const state = (await modelState(control, control.view(id).state!)) as any
    assert.deepEqual(state.context.turns.map((turn: any) => turn.results[0].outcome.content), ['alpha', 'beta', 'gamma'])
    assert.equal(state.context.selection.start, 2)
    assert.equal(control.view(id).calls.length, 9)
    for (const child of control.executions.filter(execution => execution.parentCallId)) assert.deepEqual(child.permissions, ['echo', 'model'])
  } finally { await control.close() }
})

test('compaction may summarize admission while late tool results remain separately available', async () => {
  let finish!: (result: { isError: boolean; content: string }) => void
  let tools = 0
  const f = fixture(undefined, tool(async () => ++tools === 1 ? { isError: false, content: 'first' }
    : new Promise(resolve => { finish = resolve })))
  f.model.respond = input => input.instructions.trim() === 'compaction' ? answer('Both results') : input.summary ? answer('done')
    : { ...ask('one'), calls: [{ id: 'one', name: 'echo' }, { id: 'two', name: 'echo' }] }
  const { control } = await setup(f.bindings)
  const id = await control.start('main', undefined, f.main.permissions, limits)
  try {
    await until(control, () => tools === 2)
    assert.equal(control.executions.length, 1)
    await until(control, () => f.model.inputs.some(input => input.instructions.trim() === 'compaction'))
    finish({ isError: false, content: 'second' })
    assert.equal((await control.run(id)).status, 'completed')
    const summary = JSON.parse(String(f.model.inputs.find(input => input.instructions.trim() === 'compaction')!.input))
    assert.equal(summary.exchanges[0].results[0].outcome.content, 'first')
    assert.equal(summary.exchanges[0].results[1].outcome.status, 'accepted')
    assert.ok(f.model.inputs.some(input => input.notifications?.some(item => item.outcome.content === 'second')))
  } finally { await control.close() }
})

test('summary input preserves semantic exchanges once while transport and accounting remain in history', () => {
  const response = { ...ask('requested action'), text: 'Observed progress', continuation: {
    content: 'Observed progress', reasoning_content: 'private provider reasoning', tool_calls: [{ arguments: 'requested action' }],
  }, metadata: { provider: 'transport-only' } }
  const result = { id: 'provider-id', outcome: { status: 'completed' as const, content: { usage: 'task evidence', text: 'result' } } }
  const context = new Context({ selection: { start: 0 }, turns: [{ id: 'turn', response, results: [result],
    messages: [{ id: 'followup', content: 'User clarification' }] }] })
  const input = summaryInput(context, 1, 'Instructions', 'Original task') as string
  assert.equal(input.includes('private provider reasoning'), false)
  assert.equal(input.includes('transport-only'), false)
  assert.equal(input.split('Observed progress').length - 1, 1)
  assert.equal(input.split('requested action').length - 1, 1)
  assert.deepEqual(JSON.parse(input).exchanges, [{ id: 'turn', messages: [{ id: 'followup', content: 'User clarification' }],
    response: { status: response.status, text: response.text, calls: response.calls }, results: [result] }])
  assert.deepEqual(context.turns[0]!.response, response)
})

test('accepted summary and undispatched continuation each reopen without repeating inference or tools', async () => {
  for (const stopAfterSelection of [false, true]) {
    const f = fixture()
    f.model.respond = input => input.instructions.trim() === 'compaction' ? answer('Recorded summary') : input.summary ? answer('done') : ask('original evidence')
    const store = new FaultStore()
    const first = await setup(f.bindings, store)
    const id = await first.control.start('main', 'Task', f.main.permissions, limits)
    await until(first.control, () => first.control.view(id).calls.some(call => call.target?.id === 'compaction' && call.outcome?.status === 'completed'))
    assert.equal(f.model.inputs.length, 2)
    let prepared: Json | undefined
    if (stopAfterSelection) {
      store.failAt = first.control.revision + 1
      await assert.rejects(() => until(first.control, () => first.control.view(id).outcome !== null), /Injected/)
      const call = first.control.view(id).calls.at(-1)!
      assert.equal(call.dispatched, false)
      prepared = (await first.control.value(call.args!))
    }
    await first.control.close()
    const restored = await setup(f.bindings, new MemoryStore((await Array.fromAsync(store.read()))))
    try {
      assert.deepEqual(await restored.control.run(id), { status: 'completed', content: 'done' })
      assert.equal(f.model.inputs.length, 3)
      assert.equal(f.model.inputs.at(-1)!.summary, 'Recorded summary')
      assert.equal(restored.control.executions.length, 2)
      if (prepared) assert.deepEqual((await restored.control.value(restored.control.view(id).calls.at(-1)!.args!)), prepared)
    } finally { await restored.control.close() }
  }
})

test('unknown usage, low usage, and retained-only history do not trigger summaries; omission is explicit', async () => {
  for (const [usage, keep, omission] of [[null, 0, false], [99, 0, false], [100, 1, false], [100, 0, true]] as const) {
    const f = fixture(`{max_tokens: 100, keep_turns: ${keep}${omission ? '' : ', summary: compaction'}}`)
    let primary = 0
    f.model.respond = () => ++primary === 1 ? ask('evidence', usage) : answer('done')
    const { control } = await setup(f.bindings)
    const id = await control.start('main', undefined, f.main.permissions, limits)
    try {
      assert.equal((await control.run(id)).status, 'completed')
      assert.equal(control.executions.length, 1)
      assert.equal(f.model.inputs.length, 2)
      if (omission) assert.match(f.model.inputs[1]!.summary!, /omitted without a summary/)
      else assert.equal(f.model.inputs[1]!.summary, undefined)
    } finally { await control.close() }
  }
})

test('empty summaries get bounded generation feedback; failed summaries cannot resume the parent', async () => {
  for (const failed of [false, true]) {
    const f = fixture()
    f.model.respond = input => input.instructions.trim() === 'compaction'
      ? { ...answer(''), status: failed ? 'incomplete' : 'completed' } : ask('evidence')
    const { control } = await setup(f.bindings)
    const id = await control.start('main', undefined, f.main.permissions, limits)
    try {
      assert.equal((await control.run(id)).status, 'failed')
      assert.equal(f.model.inputs.length, failed ? 2 : 4)
    } finally { await control.close() }
  }
})

test('compaction settings and summary dependencies are validated and pinned in the composition', () => {
  for (const options of ['{}', '{max_tokens: 0, keep_turns: 0}', '{max_tokens: 10, keep_turns: -1}',
    '{max_tokens: 10, keep_turns: 0, extra: true}', '{max_tokens: 10, keep_turns: 0, summary: ""}']) assert.throws(() => fixture(options))
  const f = fixture()
  assert.throws(() => composeRoutines(f.definitions, f.catalog, [f.echo], ['model', 'echo']).routines, /not granted/)
  assert.throws(() => composeRoutines([f.definitions[0]!, source('compaction', 'tools: [echo: async]\n')], f.catalog, [f.echo], ['model', 'echo', 'compaction']).routines, /Summary must/)
  assert.throws(() => composeRoutines([f.definitions[0]!], f.catalog, [f.echo], ['model', 'echo']).routines, /Summary must/)
  assert.throws(() => composeRoutines(f.definitions, f.catalog, [f.echo], ['model', 'echo', 'compaction'],
    new Map([['main', { version: '1', select: context => context.selection }]])).routines, /one context policy/)
  assert.notEqual(f.main.binding.version, fixture('{max_tokens: 101, keep_turns: 0, summary: compaction}').main.binding.version)
  const changed = composeRoutines([f.definitions[0]!, source('compaction', '', 'Changed summary instructions')], f.catalog, [f.echo], ['model', 'echo', 'compaction']).routines
  assert.notEqual(f.main.binding.version, changed.find(routine => routine.binding.id === 'main')!.binding.version)
})

test('cancellation or loss of a pending summary cannot restart its inference or resume the main model', async () => {
  for (const cancel of [false, true]) {
    const f = fixture()
    let summaries = 0
    const bindings = f.bindings.map(binding => binding.id !== 'model' || !('tool' in binding) ? binding : { ...binding, tool: {
      ...binding.tool,
      async execute(args: unknown, call: Parameters<Generation['execute']>[1]) {
        const request = await readRequest(args, call.memory)
        if ((request as { input: GenerationInput }).input.instructions.trim() !== 'compaction') return f.model.execute(request)
        summaries++
        return new Promise<never>((_resolve, reject) => call.signal.addEventListener('abort', () => reject(new Error('Aborted summary')), { once: true }))
      },
    } })
    const first = await setup(bindings)
    const id = await first.control.start('main', undefined, f.main.permissions, limits)
    await until(first.control, () => summaries === 1)
    if (cancel) await first.control.cancel(id)
    const records = await Array.fromAsync(first.store.read())
    await first.control.close()
    const restored = await setup(bindings, new MemoryStore(records))
    try {
      assert.equal((await restored.control.run(id)).status, cancel ? 'cancelled' : 'unknown')
      assert.equal(summaries, 1)
      assert.equal(f.model.inputs.length, 1)
    } finally { await restored.control.close() }
  }
})
