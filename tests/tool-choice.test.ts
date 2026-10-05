import {ControlledGeneration} from './fixtures/model-resource.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {models, describeModels} from '../composition/models.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {readModelDescriptor} from '../machine/models/descriptor.ts'
import {GenerationConfiguration} from '../machine/models/configuration.ts'
import {readToolChoice, type ToolChoice} from '../machine/models/tool-choice.ts'
import type {GenerationInput, GenerationTurn} from '../machine/models/generation.ts'
import type {ToolDefinition} from '../machine/control/tool-definition.ts'
import type {Json} from '../machine/memory/value.ts'

const tools: readonly ToolDefinition[] = ['alpha', 'beta', 'gamma'].map(name => ({name, description: 'Record ' + name,
  input: {type: 'object', properties: {value: {type: 'string'}}, required: ['value'], additionalProperties: false}}))
const input: GenerationInput = {instructions: 'Use the declared tools to complete the task.', input: 'Keep prior work.', tools, turns: []}
const declarations = [new OpenRouterComponent(), new AnthropicComponent()]

test('tool choice validates names and normalizes the mask without mutating definitions', () => {
  const original = JSON.stringify(tools)
  assert.deepEqual(readToolChoice({type: 'allowed_tools', tools: ['gamma', 'alpha']}, tools),
    {type: 'allowed_tools', tools: ['alpha', 'gamma']})
  assert.equal(readToolChoice({type: 'allowed_tools', tools: ['gamma', 'beta', 'alpha']}, tools), 'auto')
  assert.equal(readToolChoice({type: 'allowed_tools', tools: []}, tools), 'none')
  for (const invalid of [{type: 'allowed_tools', tools: ['alpha', 'alpha']}, {type: 'allowed_tools', tools: ['unknown']},
    {type: 'allowed_tools', tools: ['alpha'], force: true}, {type: 'allowed_tools', tools: null}, 'required']) {
    assert.throws(() => readToolChoice(invalid as ToolChoice, tools), /distinct declared/)
  }
  assert.equal(JSON.stringify(tools), original)
})

for (const provider of ['openrouter', 'anthropic'] as const) {
  test(provider + ' preserves schemas and prior messages when masking all calls, and refuses unsupported subsets', async () => {
    const sent: Record<string, Json>[] = []
    const catalog = models(declarations, {[provider]: 'fixture'}, async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)))
      return Response.json(provider === 'openrouter'
        ? {choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'done'}}]}
        : {content: [{type: 'text', text: 'done'}], stop_reason: 'end_turn'})
    }, [provider === 'openrouter' ? 'openrouter-haiku' : 'anthropic-haiku'])
    const model = catalog.resolve({provider, id: provider === 'openrouter' ? 'anthropic/claude-haiku-4.5' : 'claude-haiku-4-5-20251001'},
      {operation: 'generation', tools: true, structured_output: false})
    const prepare = (request: GenerationInput, temperature = 0.1) => model.generation.prepare(request,
      {...model.settings, temperature}) as {body: Record<string, Json>; tools: readonly ToolDefinition[]}
    const first = prepare(input)
    const continuation: Json = provider === 'openrouter'
      ? {role: 'assistant', content: null, reasoning_details: [{type: 'reasoning.encrypted', data: 'opaque-signature'}],
        tool_calls: [{id: 'prior', type: 'function', function: {name: 'alpha', arguments: '{"value":"retained"}'}}]}
      : [{type: 'thinking', thinking: 'Retained reasoning', signature: 'opaque-signature'},
        {type: 'tool_use', id: 'prior', name: 'alpha', input: {value: 'retained'}}]
    const turn: GenerationTurn = {response: {status: 'tool_calls', text: '',
      calls: [{id: 'prior', name: 'alpha', args: {value: 'retained'}}], continuation, usage: {}, metadata: null},
      results: [{id: 'prior', outcome: {status: 'completed', content: 'saved'}}]}
    const next = {...input, turns: [turn]}
    const baseline = prepare(next)
    const masked = prepare({...next, toolChoice: 'none'}, 0.5)
    assert.deepEqual(masked.tools, first.tools)
    assert.deepEqual(masked.body.tools, first.body.tools)
    assert.deepEqual(masked.body.messages, baseline.body.messages)
    assert.deepEqual((masked.body.messages as Json[]).slice(0, (first.body.messages as Json[]).length), first.body.messages)
    assert.equal(masked.body.system, first.body.system)
    assert.deepEqual(masked.body.tool_choice, provider === 'openrouter' ? 'none' : {type: 'none'})
    assert.ok(JSON.stringify(masked.body.messages).includes('opaque-signature'))
    assert.deepEqual(prepare({...next, toolChoice: {type: 'allowed_tools', tools: ['gamma', 'alpha', 'beta']}}), baseline)
    assert.throws(() => prepare({...next, toolChoice: {type: 'allowed_tools', tools: ['alpha', 'beta']}}), /does not support.*allowed_tools/)
    assert.equal(sent.length, 0, 'Unsupported masks must fail before provider IO')
    const result = await model.generation.execute(masked, {id: 'masked', signal: new AbortController().signal})
    assert.equal(result.isError, false)
    assert.deepEqual(sent, [masked.body], 'The SDK must preserve the mask and all definitions on the wire')
  })
}

test('catalog exposes mask modes, selects compatible connections and refuses unsupported choices before inference', () => {
  const catalog = models(declarations, {openrouter: 'fixture'}, async () => {throw Error('No inference expected')})
  const all = new Set(catalog.bindings.map(binding => binding.id))
  const declared = catalog.describe(all).models
  assert.deepEqual(declared.find(d => d.connection === 'openrouter-haiku')?.operation === 'generation'
    && (declared.find(d => d.connection === 'openrouter-haiku') as any).tool_choice, ['auto', 'none'])
  const selection = {select: {operation: 'generation' as const, interaction: 'request' as const, tool_choice: ['allowed_tools' as const]}}
  const needs = {operation: 'generation' as const, tools: true, structured_output: false}
  const capable = catalog.resolve(selection, needs, all)
  assert.equal(capable.descriptor.connection, 'openrouter-gpt-6-luna')
  assert.throws(() => catalog.resolve(selection, needs, new Set(['openrouter-haiku'])), /permissions|unsupported/)
  const original = {provider: 'openrouter', id: 'anthropic/claude-haiku-4.5'}
  const base = catalog.resolve(original, needs, new Set(['openrouter-haiku']))
  const configure = new GenerationConfiguration(catalog, original, base, ['tools', 'model'], all)
  assert.throws(() => configure.choose({tools: ['alpha']}, ['alpha', 'beta'], false), /tool_choice allowed_tools is unsupported/)
  assert.equal(configure.choose({model: selection, tools: ['alpha']}, ['alpha', 'beta'], false).model.descriptor.connection,
    'openrouter-gpt-6-luna')
  assert.equal(configure.choose({}, ['alpha', 'beta'], false).model.descriptor.connection, 'openrouter-haiku')
  for (const tool_choice of [[], ['invalid'], ['auto', 'auto'], true]) {
    assert.throws(() => readModelDescriptor({...capable.descriptor, tool_choice}), /tool_choice/)
  }
  const {tool_choice: _modes, ...unsupported} = capable.descriptor
  const unknown = new ModelCatalog([new ControlledGeneration(unsupported, capable.generation, {identity: 'controlled-model'})])
  assert.throws(() => unknown.resolve(selection, needs), /unsupported/)
  assert.throws(() => catalog.resolve({...selection, extra_body: {provider: {only: ['azure'], allow_fallbacks: true}}}, needs), /settings/)
  const raw = describeModels(declarations, ['openrouter-gpt-6-luna']).models[0]!
  assert.deepEqual(raw, capable.descriptor)
})

test('OpenRouter transmits changing proper subsets with stable schemas, media and opaque continuation', async () => {
  const sent: Record<string, any>[] = []
  const catalog = models(declarations, {openrouter: 'fixture'}, async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)))
    return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'done'}}]})
  }, ['openrouter-gpt-6-luna'])
  const model = catalog.resolve({provider: 'openrouter', id: 'openai/gpt-6-luna'},
    {operation: 'generation', tools: true, structured_output: false})
  const prepare = (request: GenerationInput, effort = 'none') => model.generation.prepare(request, {...model.settings, effort}) as any
  const first = prepare({...input, input: {parts: [{text: 'Keep the image.'}, {mediaType: 'image/png', url: 'https://example.com/image.png'}]},
    toolChoice: {type: 'allowed_tools', tools: ['beta', 'alpha']}})
  const turn: GenerationTurn = {response: {status: 'tool_calls', text: '', calls: [{id: 'one', name: 'alpha', args: {value: 'kept'}}],
    continuation: {role: 'assistant', content: null, reasoning_details: [{type: 'reasoning.encrypted', data: 'retained'}],
      tool_calls: [{id: 'one', type: 'function', function: {name: 'alpha', arguments: '{"value":"kept"}'}}]}, usage: {}, metadata: null},
    results: [{id: 'one', outcome: {status: 'completed', content: 'kept'}}]}
  const nextInput = {...input, input: {parts: [{text: 'Keep the image.'}, {mediaType: 'image/png', url: 'https://example.com/image.png'}]}, turns: [turn]}
  const baseline = prepare(nextInput)
  const second = prepare({...nextInput, toolChoice: {type: 'allowed_tools', tools: ['gamma', 'beta']}}, 'low')
  const final = prepare({...nextInput, toolChoice: 'none'})
  for (const prepared of [first, second, final]) {
    assert.deepEqual(prepared.body.tools, baseline.body.tools)
    assert.equal(prepared.body.tools.length, 3)
    assert.equal((await model.generation.execute(prepared, {id: 'choice', signal: new AbortController().signal})).isError, false)
  }
  assert.deepEqual(sent.map(body => body.tool_choice), [
    {type: 'allowed_tools', mode: 'auto', tools: [{type: 'function', name: 'alpha'}, {type: 'function', name: 'beta'}]},
    {type: 'allowed_tools', mode: 'auto', tools: [{type: 'function', name: 'beta'}, {type: 'function', name: 'gamma'}]}, 'none',
  ])
  assert.deepEqual(second.body.messages, baseline.body.messages)
  assert.deepEqual(second.body.messages.slice(0, first.body.messages.length), first.body.messages)
  assert.ok(JSON.stringify(second.body.messages).includes('retained'))
  assert.ok(JSON.stringify(second.body.messages).includes('image_url'))
  assert.deepEqual(sent, [first.body, second.body, final.body])
  for (const choice of [{...first.body.tool_choice, mode: 'required'}, {...first.body.tool_choice, tools: [null]},
    {...first.body.tool_choice, tools: [{type: 'function', name: 'unknown'}]}, null, 'required']) {
    const invalid = {...first, body: {...first.body, tool_choice: choice}}
    assert.equal((await model.generation.execute(invalid, {id: 'invalid', signal: new AbortController().signal})).isError, true)
  }
  assert.equal(sent.length, 3)
})
