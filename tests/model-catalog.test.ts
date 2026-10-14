import {ControlledGeneration} from './fixtures/model-resource.ts'
import {describedProviders} from './fixtures/model-providers.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { models, describeModels } from '../composition/models.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {readModelDescriptor, type ModelDescriptor} from '../machine/models/descriptor.ts'
import {readProviderDescriptions} from '../components/models/descriptions.ts'

const source = [new OpenRouterComponent(), new AnthropicComponent()]
const send: typeof fetch = async () => { throw new Error('Catalog loading must not perform network IO') }
const needs = { operation: 'generation' as const, tools: false, structured_output: false }
const select = { select: { operation: 'generation' as const, input_modalities: ['text'] } }

test('new generation selections prefer Grok 4.7 for each interaction while classification keeps Jev', () => {
  const catalog = models(source, {openrouter: 'fixture'}, send)
  for (const interaction of ['request', 'stream'] as const) {
    assert.equal(catalog.resolve({select: {operation: 'generation', interaction}}, needs).descriptor.connection,
      'openrouter-grok-4.7' + (interaction === 'stream' ? '-stream' : ''))
  }
  assert.equal(catalog.resolve({select: {operation: 'classification'}}, {operation: 'classification'}).descriptor.connection, 'openrouter-jev')
  assert.equal(catalog.resolve({provider: 'openrouter', id: 'deepseek/deepseek-v4.1-flash'}, needs).descriptor.id, 'deepseek/deepseek-v4.1-flash')
})

test('Luna exposes dated prices with prompt-length tiers and rejects ambiguous or invalid tiers', () => {
  const catalog = models(source, {openrouter: 'fixture'}, send, ['openrouter-gpt-6-luna'])
  const descriptor = catalog.resolve({provider: 'openrouter', id: 'openai/gpt-6-luna'}, needs).descriptor
  const rates = descriptor.pricing!
  assert.deepEqual(rates.filter(rate => rate.quantity === 'input_tokens').map(rate => [rate.amount, rate.min_prompt_tokens ?? 0]),
    [['0.1', 0], ['0.2', 272000]])
  assert.deepEqual(rates.filter(rate => rate.quantity === 'output_tokens').map(rate => [rate.amount, rate.min_prompt_tokens ?? 0]),
    [['0.5', 0], ['0.75', 272000]])
  for (const minimum of [-1, 0, 1.5, '272000']) {
    assert.throws(() => readModelDescriptor({...descriptor, pricing: [{...rates[0], min_prompt_tokens: minimum}]}), /pricing/)
  }
  assert.throws(() => readModelDescriptor({...descriptor, pricing: [rates[0], rates[0]]}), /Duplicate model pricing/)
  assert.deepEqual(catalog.describe(new Set(['openrouter-gpt-6-luna'])).models[0]!.pricing, rates)
})

test('catalog selections pin preparation and execution methods without freezing adapter state', async () => {
  const descriptor = describeModels(source).models.find(d => d.operation === 'generation')!
  assert.equal(descriptor.operation, 'generation')
  if (descriptor.operation !== 'generation' || descriptor.interaction === 'session') throw new Error('Finite generation fixture missing')
  const generation = {
    definition: { name: 'generate', description: 'Original definition' },
    prepared: 0,
    prepare() { return ++this.prepared },
    async execute() { return { isError: false, content: 'Original execution' } },
  }
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, generation, {identity: 'controlled-model'})])
  generation.prepare = () => 999
  generation.execute = async () => ({ isError: false, content: 'Changed execution' })
  generation.definition.description = 'Changed definition'
  const selected = catalog.resolve({ provider: descriptor.provider, id: descriptor.id }, needs)
  assert.equal(selected.generation.prepare({ instructions: '', tools: [], turns: [] }, selected.settings), 1)
  assert.equal(generation.prepared, 1)
  assert.equal(selected.generation.definition.description, 'Original definition')
  assert.equal((await selected.generation.execute(undefined, { id: 'test', signal: new AbortController().signal })).content, 'Original execution')
})

test('late model supply preserves an earlier selected owner and refuses partial replacement atomically', async () => {
  const descriptor = describeModels(source).models.find(model => model.operation === 'generation')!
  if (descriptor.operation !== 'generation' || descriptor.interaction === 'session') throw Error('Finite generation fixture missing')
  let effects = 0
  const implementation = {definition: {name: 'generate', description: 'Original staged model'}, prepare: () => null,
    execute: async () => {effects++; return {isError: false, content: 'Original result'}}}
  const original = new ControlledGeneration(descriptor, implementation, {identity: 'original-access'})
  const catalog = new ModelCatalog([original], [descriptor.connection])
  const pinned = catalog.resolve(select, needs)
  const before = catalog.bindings.find(binding => binding.id === descriptor.connection)!
  const late = new ControlledGeneration({...descriptor, connection: 'late', id: 'late-model'}, implementation, {identity: 'late-access'})
  catalog.supply([late], ['late', descriptor.connection])
  assert.equal(catalog.resolve(select, needs).resource, late)
  assert.equal(pinned.resource, original)
  assert.equal(catalog.bindings.find(binding => binding.id === descriptor.connection)!.version, before.version)
  assert.equal((await pinned.generation.execute(null, {id: 'original-call', signal: new AbortController().signal})).content, 'Original result')
  const snapshot = catalog.resources()
  const another = new ControlledGeneration({...descriptor, connection: 'another', id: 'another-model'}, implementation, {identity: 'another-access'})
  assert.throws(() => catalog.supply([another, late], ['another']), /Duplicate/)
  assert.deepEqual(catalog.resources(), snapshot)
  assert.equal(catalog.resolve(select, needs).resource, late)
  assert.throws(() => catalog.supply([another], ['missing']), /preference/)
  assert.deepEqual(catalog.resources(), snapshot)
  assert.equal(effects, 1, 'Supply and refusal dispatch no model work')
})

test('provider descriptions own settings and prices while the common catalog selects them', () => {
  const data = structuredClone(describeModels(source)) as { models: ModelDescriptor[]; preference: string[] }
  data.preference = ['openrouter-sonnet', 'anthropic-haiku']
  data.models = data.models.map(d => d.connection === 'openrouter-sonnet'
    ? { ...d, defaults: { max_output_tokens: 777 }, pricing: null } : d)
  const catalog = models(describedProviders(data), { openrouter: 'fixture-key' }, send, undefined, undefined, data.preference)
  const selected = catalog.resolve(select, needs)
  assert.equal(selected.descriptor.connection, 'openrouter-sonnet')
  assert.equal(selected.settings.max_output_tokens, 777)
  assert.equal(selected.descriptor.pricing, null)
  assert.equal(catalog.resolve({ ...select, max_output_tokens: 42 }, needs).settings.max_output_tokens, 42)
  assert.throws(() => catalog.resolve({...select, settings: {max_output_tokens: 42}}, needs), /model\.settings.*directly alongside select/)
  assert.throws(() => catalog.resolve({provider: 'openrouter', id: 'anthropic/claude-haiku-4.5', settings: {max_output_tokens: 3072}}, needs), /Do not nest/)
  assert.equal(catalog.resolve({provider: 'openrouter', id: 'anthropic/claude-haiku-4.5', max_output_tokens: 3072}, needs, new Set(['openrouter-haiku'])).settings.max_output_tokens, 3072)
  assert.throws(() => catalog.resolve({ ...select, temperature: 3 }, needs), /No configured model/)
  assert.equal(models(source, {}, send).bindings.length, 0)
})

test('catalog rejects malformed declarations even when that provider has no credentials', () => {
  const packaged = readFileSync(new URL('../components/anthropic/models.yaml', import.meta.url), 'utf8')
  for (const bad of [
    '', 'models: []\npreference: []\npreference: []', 'models: &list []\npreference: *list',
    'models: !unknown []\npreference: []', 'models: []\npreference: []\napi_key: forbidden',
    packaged.replace('connection: haiku', 'connection: haiku\n    provider: another-owner'),
    packaged.replace('tools: true', 'tools: true\n    api_key: forbidden'),
    packaged.replace("amount: '1'", 'amount: 1'),
    packaged.replace('max_output_tokens: 1024', 'max_output_tokens: 0'),
    packaged.replace('  - haiku', '  - absent-connection'),
  ]) assert.throws(() => readProviderDescriptions('anthropic', bad))
  const owner = new OpenRouterComponent(), original = owner.describe()
  owner.describe = () => ({...original, models: original.models.map(model => ({...model, provider: 'another-owner'}))})
  assert.throws(() => models([owner], {}, send), /another provider/)
  assert.throws(() => models([source[0]!, source[0]!], {}, send), /duplicate model provider/)
})

test('selection distinguishes unavailable capabilities from compatible models excluded by grants', () => {
  const catalog = models(source, {openrouter: 'fixture-key'}, send)
  const vision = {select: {operation: 'generation' as const, input_modalities: ['text', 'image']}}
  assert.throws(() => catalog.resolve(vision, needs, new Set(["machine.state.read", "machine.state.write"])), /outside the supplied permissions/)
  assert.throws(() => catalog.resolve({select: {operation: 'generation', input_modalities: ['unsupported-fixture-modality']}}, needs,
    new Set()), /No configured model/)
  assert.equal(catalog.resolve(vision, needs, new Set(['openrouter-minimax-m3'])).descriptor.connection, 'openrouter-minimax-m3')
})

test('selection failure explains actual permitted identities and settings without disclosing denied models', () => {
  const catalog = models(source, {openrouter:'fixture-key'}, send)
  const grants = new Set(['openrouter-deepseek-v4.1-flash-stream'])
  for (const selection of [{provider:'openrouter',id:'openrouter-haiku-stream'},
    {select:{operation:'generation' as const,input_modalities:['vision']}},
    {select:{operation:'generation' as const},effort:'invented'}]) {
    assert.throws(()=>catalog.resolve(selection,needs,grants), error=>{
      assert.ok(error instanceof Error)
      assert.match(error.message,/deepseek\/deepseek-v4.1-flash/)
      assert.match(error.message,/input_modalities/)
      assert.match(error.message,/settings/)
      assert.doesNotMatch(error.message,/minimax|minimax-m3|claude-haiku/)
      return true
    })
  }
})
