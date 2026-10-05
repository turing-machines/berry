import {ControlledGeneration, ControlledClassification} from './fixtures/model-resource.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Usage} from '../machine/usage.ts'
import {modelCost, addUSD, atLeastUSD} from '../machine/models/cost.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {describeModels} from '../composition/models.ts'
import type {Tool} from '../machine/control/tool.ts'
import type {TranscriptionDescriptor} from '../machine/models/descriptor.ts'
import {address} from '../machine/memory/value.ts'

const catalog = describeModels([new OpenRouterComponent(), new AnthropicComponent()])
const descriptor = catalog.models.find(d => d.connection === 'openrouter-gpt-6-luna')!
const call = (id: string) => ({id, signal: new AbortController().signal})
const response = {isError: false, content: {usage: {prompt_tokens: 1000000, completion_tokens: 0}}}
const operation: Tool = {definition: {name: 'generate', description: 'Usage fixture'}, execute: async () => response}
const audio: TranscriptionDescriptor = {connection: 'controlled.audio', provider: 'controlled', id: 'speech', version: 'one', operation: 'transcription',
  input_modalities: ['audio'], output_modalities: ['text'], interaction: 'request',
  audio: {encoding: 'pcm_s16le', sample_rate: 16000, channels: 1, max_samples: 240000},
  settings: {type: 'object', properties: {}, additionalProperties: false}, defaults: {},
  pricing: [{quantity: 'audio_seconds', unit: 'second', currency: 'USD', amount: '0.006'}],
  source: 'Controlled audio tariff, not a provider offer', observed_at: '2026-10-05'}

test('catalog costs preserve decimal precision, cache buckets, prompt tiers and unknown evidence', () => {
  assert.equal(addUSD('0.00000000000001', '100.20'), '100.20000000000001')
  assert.equal(addUSD('0.0', '0'), '0')
  assert.ok(atLeastUSD('0.300', addUSD('0.1', '0.2')))
  assert.throws(() => addUSD('NaN', '0'))
  assert.throws(() => addUSD('-1', '0'))
  assert.equal(modelCost(descriptor, {prompt_tokens: 100, completion_tokens: 0}).usd, '0.00001')
  assert.equal(modelCost(descriptor, response.content.usage).usd, '0.2')
  const priced = {...descriptor, pricing: [
    {quantity: 'input_tokens', unit: 'million_tokens', currency: 'USD', amount: '2'},
    {quantity: 'output_tokens', unit: 'million_tokens', currency: 'USD', amount: '5'},
    {quantity: 'input_cache_read', unit: 'million_tokens', currency: 'USD', amount: '0.2'},
    {quantity: 'input_cache_write', unit: 'million_tokens', currency: 'USD', amount: '2.5'},
  ]}
  const chat = modelCost(priced, {prompt_tokens: 1000000, completion_tokens: 100000,
    prompt_tokens_details: {cached_tokens: 500000, cache_write_tokens: 100000}})
  const messages = modelCost(priced, {input_tokens: 400000, output_tokens: 100000,
    cache_read_input_tokens: 500000, cache_creation_input_tokens: 100000})
  assert.equal(chat.usd, '1.65')
  assert.deepEqual(chat, messages)
  for (const usage of [null, {}, {prompt_tokens: 10}, {prompt_tokens: 1, completion_tokens: -1},
    {prompt_tokens: 1, completion_tokens: 0, prompt_tokens_details: {cached_tokens: 2}}])
    assert.equal(modelCost(descriptor, usage).usd, null)
  assert.equal(modelCost({...descriptor, pricing: null}, response.content.usage).usd, null)
})

test('finite audio pricing preserves fractional reported seconds and decimal USD without guessing missing evidence', () => {
  assert.deepEqual(modelCost(audio, {audioSeconds: 1.25}), {usd: '0.0075', basis: 'catalog_estimate', quantities: {audio_seconds: 1.25}})
  assert.equal(modelCost(audio, {audioSeconds: 0.02}).usd, '0.00012')
  assert.equal(modelCost(audio, {audioSeconds: 0.00625}).usd, '0.0000375')
  assert.equal(modelCost(audio, {audioSeconds: 1e-7}).usd, '0.0000000006')
  assert.equal(modelCost({...audio, pricing: [{...audio.pricing![0]!, amount: '0.00000000000001'}]}, {audioSeconds: 0.125}).usd, '0.00000000000000125')
  assert.equal(modelCost({...audio, pricing: [{...audio.pricing![0]!, amount: '0.1'}]}, {audioSeconds: 0.30000000000000004}).usd, '0.030000000000000004',
    'The reported duration is preserved; currency arithmetic neither rounds it nor introduces another floating-point product')
  assert.equal(modelCost(audio, {audioSeconds: 0}).usd, '0', 'An explicit zero counter and a supported tariff establish a zero estimate')
  assert.equal(modelCost({...audio, pricing: [{...audio.pricing![0]!, amount: '0'}]}, {audioSeconds: 1.25}).usd, '0')
  for (const usage of [null, {}, {samples: 320}, {audioSeconds: '0.02'}, {audioSeconds: -1}, {audioSeconds: NaN},
    {audioSeconds: Infinity}, {audioSeconds: Number.MAX_SAFE_INTEGER + 1}]) assert.equal(modelCost(audio, usage).usd, null)
  for (const pricing of [null, [], [{...audio.pricing![0]!, quantity: 'input_tokens'}], [{...audio.pricing![0]!, unit: 'minute'}],
    [{...audio.pricing![0]!, currency: 'EUR'}], [{...audio.pricing![0]!, min_prompt_tokens: 1}],
    [...audio.pricing!, {...audio.pricing![0]!, quantity: 'requests'}], [{...audio.pricing![0]!, amount: '1'.repeat(129)}]])
    assert.equal(modelCost({...audio, pricing}, {audioSeconds: 0}).usd, null, 'A zero counter cannot make an unsupported tariff known')
  assert.equal(modelCost(audio, {audioSeconds: 1e-300}).usd, null)
  assert.equal(modelCost({...audio, pricing: [{...audio.pricing![0]!, amount: '9'.repeat(128)}]}, {audioSeconds: 99.5}).usd, null)
  assert.equal(modelCost({...descriptor, pricing: audio.pricing}, {...response.content.usage, audioSeconds: 1.25}).usd, null,
    'An audio-second tariff does not silently replace token accounting for a text operation')
})

test('one catalog boundary meters generation and classification and retains totals across export and reopen', async t => {
  const history = await History.open(new MemoryStore(), () => 'usage'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, history.revision, '0.2')
  assert.equal(descriptor.operation, 'generation')
  if (descriptor.operation !== 'generation') throw new Error('Fixture requires generation')
  const classification = catalog.models.find(d => d.operation === 'classification')!
  if (classification.operation !== 'classification') throw new Error('Fixture requires classification')
  let dispatches = 0
  const fixture = {...operation, prepare: () => null, execute: async () => { dispatches++; return response }}
  const bound = new ModelCatalog([new ControlledGeneration(descriptor, fixture, {identity: 'controlled-model'}), new ControlledClassification(classification, fixture, {identity: 'controlled-model'})], [], usage)
  const generation = bound.resolve({provider: descriptor.provider, id: descriptor.id}, {operation: 'generation', tools: false, structured_output: false})
  assert.equal((await generation.generation.execute(null, call('one'))).isError, false)
  const classify = bound.resolve({provider: classification.provider, id: classification.id}, {operation: 'classification'})
  assert.equal((await classify.classification.execute(null, call('two'))).isError, true)
  assert.equal(dispatches, 1)
  const before = await usage.read()
  assert.equal((before as {usd: string}).usd, '0.2')
  const restored = await History.open(new MemoryStore(), () => 'unused', {bundle: await history.export()})
  t.after(() => restored.close())
  const reopened = new Usage(new State(restored), restored.revision, '0.2')
  assert.deepEqual(await reopened.read(), before)
  assert.equal((await reopened.bind(descriptor, fixture).execute(null, call('three'))).isError, true)
  assert.equal(dispatches, 1)
})

test('a second catalog binds the resource owner without inheriting the first catalog accounting', async t => {
  if (descriptor.operation !== 'generation') throw new Error('Fixture requires generation')
  const firstHistory = await History.open(new MemoryStore(), () => 'first'), secondHistory = await History.open(new MemoryStore(), () => 'second')
  t.after(async () => {await firstHistory.close(); await secondHistory.close()})
  const firstUsage = new Usage(new State(firstHistory), firstHistory.revision), secondUsage = new Usage(new State(secondHistory), secondHistory.revision)
  let dispatches = 0
  const resource = new ControlledGeneration(descriptor, {...operation, prepare: () => null,
    execute: async () => {dispatches++; return response}})
  const needs = {operation: 'generation' as const, tools: false, structured_output: false}
  const selection = {provider: descriptor.provider, id: descriptor.id}
  const first = new ModelCatalog([resource], [], firstUsage).resolve(selection, needs)
  const second = new ModelCatalog([first.resource], [], secondUsage).resolve(selection, needs)
  assert.equal(second.resource, resource)
  assert.equal((await second.generation.execute(null, call('one'))).isError, false)
  assert.equal(dispatches, 1)
  assert.equal((await firstUsage.read() as {usd: string}).usd, '0')
  assert.equal((await secondUsage.read() as {usd: string}).usd, '0.2')
})

test('parallel dispatches settle once; unknown effects stop a configured threshold without replay', async t => {
  const history = await History.open(new MemoryStore(), () => 'concurrent-usage')
  t.after(() => history.close())
  const state = new State(history), usage = new Usage(state, history.revision, '1')
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>()
  let dispatches = 0
  const bound = usage.bind(descriptor, {...operation, execute: async () => {
    if (++dispatches === 2) entered.resolve()
    await gate.promise
    return response
  }})
  const first = bound.execute(null, call('first')), second = bound.execute(null, call('second'))
  await entered.promise
  assert.equal((await usage.read() as {pending: number}).pending, 2)
  gate.resolve()
  await Promise.all([first, second])
  const report = await usage.read() as {usd: string; completed: number; unknown: number; pending: number}
  assert.equal(report.usd, '0.4')
  assert.equal(report.completed, 2)
  assert.equal(report.unknown, 0)
  assert.equal(report.pending, 0)
  assert.equal((await bound.execute(null, call('first'))).isError, true)
  assert.equal(dispatches, 2)
  const lost = usage.bind(descriptor, {...operation, execute: async () => {throw new Error('Transport lost after dispatch')}})
  await assert.rejects(lost.execute(null, call('lost')), /Transport lost/)
  assert.equal((await usage.read() as {unknown: number}).unknown, 1)
  assert.equal((await bound.execute(null, call('after-loss'))).isError, true)
  assert.equal(dispatches, 2)
  const reopen = new Usage(new State(history), history.revision, '1')
  assert.equal((await reopen.read() as {unknown: number}).unknown, 1)
})

test('recovery settles one original dispatch using its retained tariff after restart and a price change', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'recovered-usage')
  const state = new State(history), initial = new Usage(state, history.revision, '1')
  const original = {...descriptor, pricing: [{quantity: 'input_tokens', unit: 'million_tokens', currency: 'USD', amount: '0.1'}]}
  let executions = 0, recoveries = 0
  const supplier: Tool = {...operation, execute: async () => {executions++; throw new Error('Response lost')},
    recover: async () => {recoveries++; return response}}
  await assert.rejects(initial.bind(original, supplier).execute(null, call('lost')), /Response lost/)
  const records = await Array.fromAsync(store.read())
  await history.close()
  const restored = await History.open(new MemoryStore(records), () => 'unused')
  t.after(() => restored.close())
  const usage = new Usage(new State(restored), restored.revision, '1')
  const recovered = usage.bind({...original, pricing: [{...original.pricing[0]!, amount: '9'}]}, supplier)
  assert.equal((await usage.read() as {unknown: number}).unknown, 1)
  assert.deepEqual(await recovered.recover!(null, call('lost')), response)
  const settled = await usage.read() as {usd: string; completed: number; unknown: number}
  assert.equal(settled.usd, '0.1')
  assert.equal(settled.completed, 1)
  assert.equal(settled.unknown, 0)
  await recovered.recover!(null, call('lost'))
  assert.deepEqual(await usage.read(), settled)
  assert.equal(await recovered.recover!(null, call('unadmitted')), undefined)
  assert.equal(executions, 1)
  assert.equal(recoveries, 2)
})

test('audio recovery settles one receipt at its original fractional tariff and leaves an originally unknown tariff unknown', async t => {
  for (const priced of [true, false]) await t.test(priced ? 'retained audio rate' : 'retained absent rate', async t => {
    const store = new MemoryStore(), history = await History.open(store, () => 'audio-usage')
    const original = {...audio, pricing: priced ? audio.pricing : null}
    let executions = 0, recoveries = 0
    const outcome = {isError: false, content: {text: 'Controlled recovered transcript', usage: {audioSeconds: 1.25}}}
    const supplier: Tool = {definition: {name: 'transcribe', description: 'Controlled recoverable transcription'},
      execute: async () => {executions++; throw new Error('Audio response lost')},
      recover: async () => {recoveries++; return outcome}}
    const first = new Usage(new State(history), history.revision, '1')
    await assert.rejects(first.bind(original, supplier).execute(null, call('audio-lost')), /Audio response lost/)
    const records = await Array.fromAsync(store.read())
    await history.close()
    const restored = await History.open(new MemoryStore(records), () => 'unused'), state = new State(restored)
    t.after(() => restored.close())
    const usage = new Usage(state, restored.revision, '1'), recovered = usage.bind({...audio,
      pricing: [{...audio.pricing![0]!, amount: '9'}], source: 'Changed observation', observed_at: 'later'}, supplier)
    assert.equal((await usage.read() as {unknown: number}).unknown, 1)
    assert.deepEqual(await recovered.recover!(null, call('audio-lost')), outcome)
    const settled = await usage.read() as {usd: string; completed: number; unknown: number; outstanding: number; stopped: boolean}
    assert.equal(settled.usd, priced ? '0.0075' : '0')
    assert.equal(settled.completed, 1); assert.equal(settled.outstanding, 0)
    assert.equal(settled.unknown, priced ? 0 : 1); assert.equal(settled.stopped, !priced)
    const receipt = (await state.get('model-usage', address('audio-lost'))).value as {pricing: unknown; cost: {usd: string | null}}
    assert.deepEqual(receipt.pricing, {rates: original.pricing, source: original.source, observed_at: original.observed_at})
    assert.equal(receipt.cost.usd, priced ? '0.0075' : null)
    assert.equal(state.keys('model-usage').filter(key => key !== 'total').length, 1)
    await recovered.recover!(null, call('audio-lost'))
    assert.deepEqual(await usage.read(), settled, 'Repeated observation cannot settle a second charge')
    assert.equal((await recovered.execute(null, call('audio-lost'))).isError, true)
    assert.deepEqual([executions, recoveries], [1, 2])
  })
})
