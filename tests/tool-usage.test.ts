import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Usage} from '../machine/usage.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Bindings} from '../machine/control/bindings.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Tool, ToolResult, ToolMetering} from '../machine/control/tool.ts'
import type {TranscriptionDescriptor} from '../machine/models/descriptor.ts'
import {address} from '../machine/memory/value.ts'

const call = (id: string) => ({id, signal: new AbortController().signal})
const result: ToolResult = {isError: false, content: {receipt: 'external-original', seconds: '1.25'}}
const metering: ToolMetering = {descriptor: {currency: 'USD', source: 'Controlled service tariff', observed_at: '2026-10-09', rates: {seconds: '0.4'}},
  estimate: () => ({seconds: '2'}), measure: value => {
    const content = value.content as {seconds?: string}
    return content.seconds === undefined ? undefined : {quantities: {seconds: content.seconds}, evidence: value.content}
  }}
const binding = (execute: Tool['execute'] = async () => result, overrides: Partial<Tool> = {}): Binding => ({id: 'custom.process', version: 'original',
  tool: {definition: {name: 'custom.process', description: 'Controlled metered operation'}, metering, execute, ...overrides}})
const tool = (usage: Usage, value = binding()) => (usage.bindTool(value) as {tool: Tool}).tool

test('custom Tools share serialized reservations with model usage and retain precise original evidence', async t => {
  const history = await History.open(new MemoryStore(), () => 'shared-usage'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '1'), started = Promise.withResolvers<void>(), finish = Promise.withResolvers<ToolResult>()
  let dispatched = 0
  const operation = tool(usage, binding(async () => {dispatched++; started.resolve(); return finish.promise}))
  const first = operation.execute({}, call('first'))
  await started.promise
  const second = await operation.execute({}, call('second'))
  assert.equal(second.isError, true); assert.equal(dispatched, 1)
  assert.equal((await usage.read() as any).reserved_usd, '0.8')
  const descriptor: TranscriptionDescriptor = {connection: 'speech', provider: 'fixture', id: 'asr', version: 'one', operation: 'transcription',
    interaction: 'request', input_modalities: ['audio'], output_modalities: ['text'],
    audio: {encoding: 'pcm_s16le', sample_rate: 16000, channels: 1, max_samples: 16000}, settings: {type: 'object'}, defaults: {},
    pricing: [{quantity: 'audio_seconds', unit: 'second', currency: 'USD', amount: '0.25'}], source: 'Controlled model tariff', observed_at: '2026-10-09'}
  await usage.bind(descriptor, {definition: {name: 'speech', description: 'Controlled model'}, execute: async () => ({isError: false, content: {usage: {audioSeconds: 1}}})}).execute({}, call('model'))
  assert.equal((await usage.read() as any).stopped, true, 'Reported model cost and held Tool reservation share the same threshold')
  finish.resolve(result)
  assert.deepEqual(await first, result)
  const totals = await usage.read() as any
  assert.equal(totals.usd, '0.75'); assert.equal(totals.completed, 2); assert.equal(totals.reserved_usd, '0'); assert.equal(totals.unknown, 0)
  const receipt = (await state.get('model-usage', address('first'))).value as any
  assert.deepEqual(receipt.evidence, result.content)
  assert.deepEqual(receipt.tariff, metering.descriptor)
  assert.equal(receipt.cost.usd, '0.5'); assert.equal(receipt.cost.quantities.seconds, '1.25')
})

test('lost custom dispatch blocks later spend after restart and only its original implementation can reconcile it', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'tool-loss'), usage = new Usage(new State(history), 0, '10')
  t.after(() => history.close())
  let dispatched = 0, recovered = 0
  const original = binding(async () => {dispatched++; throw new Error('Reply lost after external effects')}, {recover: async () => {recovered++; return result}})
  await assert.rejects(tool(usage, original).execute({}, call('lost')), /Reply lost/)
  assert.equal((await usage.read() as any).uncovered, 1)
  const restored = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused'), state = new State(restored)
  t.after(() => restored.close())
  const next = new Usage(state, 0, '10')
  assert.equal((await tool(next, original).execute({}, call('new'))).isError, true)
  assert.equal((await tool(next, original).execute({}, call('lost'))).isError, true)
  assert.equal(dispatched, 1)
  const changed = binding(undefined, {recover: async () => {throw new Error('Changed tariff must not reach recovery')},
    metering: {...metering, descriptor: {...metering.descriptor, rates: {seconds: '9'}}}})
  assert.equal(await tool(next, changed).recover!({}, call('lost')), undefined)
  assert.deepEqual(await tool(next, original).recover!({}, call('lost')), result)
  assert.equal(recovered, 1)
  assert.deepEqual(await tool(next, original).recover!({}, call('lost')), result)
  assert.equal(recovered, 1, 'A settlement already retained before Control acknowledgement needs no repeated external reconciliation')
  const totals = await next.read() as any
  assert.equal(totals.usd, '0.5'); assert.equal(totals.uncovered, 0); assert.equal(totals.reserved_usd, '0')
})

test('metering survives component capture, fixes Target identity and preserves unmetered predecessors', async t => {
  const history = await History.open(new MemoryStore(), () => 'tool-target'), usage = new Usage(new State(history), 0, '10')
  t.after(() => history.close())
  const captured = new Bindings([binding()]).implementations[0]!
  const accepted = usage.bindTool(captured)
  assert.notEqual(accepted.version, captured.version)
  assert.equal(usage.bindTool(accepted), accepted, 'Already admitted Tool is not wrapped twice')
  const tariffChange = binding(undefined, {metering: {...metering, descriptor: {...metering.descriptor, rates: {seconds: '0.5'}}}})
  assert.notEqual(usage.bindTool(tariffChange).version, accepted.version)
  const free: Binding = {id: 'local', version: 'unchanged', tool: {definition: {name: 'local', description: 'Existing local Tool'}, execute: async () => result}}
  assert.equal(usage.bindTool(free), free)
  assert.deepEqual(await (accepted as {tool: Tool}).tool.execute({}, call('capture')), result)
  assert.equal((await usage.read() as any).usd, '0.5')
})

test('missing or malformed usage is unknown even on an error result; invalid estimates precede effects', async t => {
  const history = await History.open(new MemoryStore(), () => 'invalid-usage'), usage = new Usage(new State(history), 0, '10')
  t.after(() => history.close())
  let dispatched = 0
  const invalid = binding(async () => {dispatched++; return result}, {metering: {...metering, estimate: () => ({seconds: '-1'})}})
  await assert.rejects(tool(usage, invalid).execute({}, call('invalid')), /nonnegative/)
  assert.equal(dispatched, 0); assert.equal((await usage.read() as any).outstanding, 0)
  const failure = {isError: true, content: {receipt: 'Original failed job; charge missing'}}
  assert.deepEqual(await tool(usage, binding(async () => failure)).execute({}, call('failed')), failure)
  const totals = await usage.read() as any
  assert.equal(totals.usd, '0'); assert.equal(totals.unpriced, 1); assert.equal(totals.stopped, true)
  assert.equal((await tool(usage).execute({}, call('blocked'))).isError, true)
})
