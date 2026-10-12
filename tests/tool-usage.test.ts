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

test('a selected catalog Tool uses the same Usage admission and retains its original tariff', async t => {
  const history = await History.open(new MemoryStore(), () => 'catalog-usage'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '1')
  let effects = 0
  const selected = (binding(async () => {effects++; return result}) as {tool: Tool}).tool
  const parent: Binding = {id: 'provider', version: 'original', tool: {definition: {name: 'provider', description: 'Operation catalog'},
    execute: async () => {throw new Error('Select an operation')}, catalog: {
      list: () => [{name: 'business', selection: 'original-business', definition: selected.definition}],
      resolve: () => selected,
    }}}
  const admitted = new Bindings([usage.bindTool(parent)]).get({id: 'provider', version: 'original', kind: 'tool',
    selection: 'original-business', definition: selected.definition})!
  assert.ok('tool' in admitted.implementation)
  assert.equal((await admitted.implementation.tool.execute({}, call('first'))).isError, false)
  assert.equal((await admitted.implementation.tool.execute({}, call('denied'))).isError, true)
  assert.equal(effects, 1)
  assert.equal((await usage.read() as any).usd, '0.5')
  const receipt = (await state.get('model-usage', address('first'))).value as any
  assert.deepEqual(receipt.tariff, metering.descriptor)
})

test('account-funded Tools retain native quantities without local pricing or blocking unrelated monetary work', async t => {
  const history = await History.open(new MemoryStore(), () => 'account-tool'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '0'), evidence = {accountId: 'original-account', operationId: 'original-operation', phase: 'settled'}
  const metering: ToolMetering = {descriptor: {funding: 'account-quota', source: 'Controlled account', observed_at: '2026-10-10', meters: ['seconds', 'images']},
    estimate: () => ({seconds: '8', images: '1'}), measure: () => ({quantities: {seconds: '6', images: '1'}, evidence})}
  let effects = 0
  const original = binding(async () => {effects++; return result}, {metering})
  await tool(usage, original).execute({}, call('account-call'))
  const receipt = (await state.get('model-usage', address('account-call'))).value as any
  assert.equal(receipt.funding, 'account-quota'); assert.equal(receipt.cost.usd, null)
  assert.equal(receipt.reservation, undefined); assert.deepEqual(receipt.evidence, evidence)
  assert.deepEqual(receipt.cost.quantities, {seconds: '6', images: '1'})
  assert.deepEqual(await tool(new Usage(state, 0, '0'), original).recover!({}, call('account-call')), result)
  assert.equal(effects, 1)
  const totals = await usage.read() as any
  assert.equal(totals.usd, '0'); assert.equal(totals.account_quota_completed, 1)
  assert.equal(totals.account_quota_outstanding, 0); assert.equal(totals.uncovered, 0)
  assert.equal((await tool(usage).execute({}, call('local-call'))).isError, true, 'Account funding cannot pay a locally priced Tool')
})

test('account-funded Tool loss stays at its original funding and exact meter contract across restart', async t => {
  const history = await History.open(new MemoryStore(), () => 'account-tool-loss'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '1')
  let effects = 0, recoveries = 0
  const metering: ToolMetering = {descriptor: {funding: 'account-quota', source: 'Original account', observed_at: '2026-10-10', meters: []},
    estimate: () => ({}), measure: () => ({quantities: {}, evidence: {operationId: 'access-only'}})}
  const original = binding(async () => {effects++; throw new Error('Acknowledgement lost')}, {metering,
    recover: async () => {recoveries++; return result}})
  await assert.rejects(tool(usage, original).execute({}, call('lost-account')), /Acknowledgement/)
  const next = new Usage(state, 0, '1'), unknown = await next.read() as any
  assert.equal(unknown.account_quota_unknown, 1); assert.equal(unknown.uncovered, 0)
  assert.equal((await tool(next).execute({}, call('local-after-loss'))).isError, false)
  const changed = binding(undefined, {metering: {...metering, descriptor: {...metering.descriptor, meters: ['new-meter']}}})
  assert.equal(await tool(next, changed).recover!({}, call('lost-account')), undefined)
  assert.equal(await tool(next).recover!({}, call('lost-account')), undefined, 'Recovery cannot switch the original payer to USD')
  assert.deepEqual(await tool(next, original).recover!({}, call('lost-account')), result)
  assert.equal(effects, 1); assert.equal(recoveries, 1)
  assert.equal((await next.read() as any).account_quota_outstanding, 0)
  assert.equal((await next.read() as any).account_quota_completed, 1)
  const invalid = binding(async () => {effects++; return result}, {metering: {...metering, estimate: () => ({extra: '1'})}})
  await assert.rejects(tool(next, invalid).execute({}, call('invalid')), /every declared unit/)
  assert.equal(effects, 1)
})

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

test('qualified charge ceilings retain unknown exposure through loss and restart without blocking unrelated affordable work', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'bounded-loss'), state = new State(history)
  t.after(() => history.close())
  const bounded = {...metering, descriptor: {...metering.descriptor, reservation: 'ceiling' as const}}
  let submissions = 0, observations = 0
  const original = binding(async () => {submissions++; throw new Error('Local worker acknowledgement lost')},
    {metering: bounded, recover: async () => {observations++; return result}})
  const usage = new Usage(state, 0, '1')
  await assert.rejects(tool(usage, original).execute({}, call('original')), /acknowledgement/)
  const before = await usage.read() as any
  assert.equal(before.unknown, 1); assert.equal(before.uncovered, 0)
  assert.equal(before.budget_estimate_usd, '0.8'); assert.equal(before.stopped, false)
  const restored = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused')
  t.after(() => restored.close())
  const next = new Usage(new State(restored), 0, '1')
  const cheap = binding(async () => ({isError: false, content: {seconds: '0.25'}}),
    {metering: {...metering, estimate: () => ({seconds: '0.25'})}})
  assert.equal((await tool(next, cheap).execute({}, call('unrelated'))).isError, false)
  assert.equal((await tool(next, original).execute({}, call('too-expensive'))).isError, true)
  assert.equal(submissions, 1)
  assert.deepEqual(await tool(next, original).recover!({}, call('original')), result)
  assert.equal(observations, 1)
  const after = await next.read() as any
  assert.equal(after.usd, '0.6'); assert.equal(after.unknown, 0); assert.equal(after.reserved_usd, '0')
  assert.equal(after.covered_outstanding, 0)
})

test('bounded unpriced completion keeps its conservative amount and repeat attempts get distinct receipts', async t => {
  const history = await History.open(new MemoryStore(), () => 'bounded-result'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '2'), retry = {kind: 'transient' as const, after_ms: 0}
  const bounded = {...metering, descriptor: {...metering.descriptor, reservation: 'ceiling' as const}}
  const op = tool(usage, binding(async (_args, context) => context.attempt
    ? result : {isError: true, content: {error: 'Original failure; actual charge unreported'}, retry}, {metering: bounded}))
  await op.execute({}, call('logical'))
  let totals = await usage.read() as any
  assert.equal(totals.unknown, 1); assert.equal(totals.provisional_usd, '0.8')
  assert.equal(totals.uncovered, 0); assert.equal(totals.stopped, false)
  await op.execute({}, {...call('logical'), attempt: {id: 'logical/attempt/1', number: 1}})
  totals = await usage.read() as any
  assert.equal(totals.usd, '0.5'); assert.equal(totals.budget_estimate_usd, '1.3')
  assert.equal(totals.completed, 2); assert.equal(totals.covered, 1)
})

test('original-job observation retries retain one reservation and settle once', async t => {
  const history = await History.open(new MemoryStore(), () => 'observation-retry'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '1'), bounded = {...metering, descriptor: {...metering.descriptor, reservation: 'ceiling' as const}}
  let submissions = 0, observations = 0
  const pending: ToolResult = {isError: true, content: 'Temporarily unreadable job', retry: {kind: 'transient', mode: 'recover'}}
  const op = tool(usage, binding(async () => {submissions++; return pending},
    {metering: bounded, recover: async () => ++observations === 1 ? pending : result}))
  await op.execute({}, call('original'))
  assert.equal((await usage.read() as any).uncovered, 0)
  await op.recover!({}, {...call('original'), attempt: {id: 'original', number: 1}})
  assert.equal((await usage.read() as any).reserved_usd, '0.8')
  assert.deepEqual(await op.recover!({}, {...call('original'), attempt: {id: 'original', number: 2}}), result)
  assert.equal(submissions, 1); assert.equal(observations, 2)
  const totals = await usage.read() as any
  assert.equal(totals.usd, '0.5'); assert.equal(totals.completed, 1); assert.equal(totals.outstanding, 0)
})

test('bounded terminal observations cover unknown cost without inventing quantities or repeating completed work', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'observed-ceiling'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '1')
  let submissions = 0
  const receipt = {isError: false, content: {total: 1, categories: null}}
  const bounded = binding(async () => {submissions++; return receipt}, {metering: {...metering,
    measure: value => ({ceiling: {seconds: '1'}, evidence: value.content})}})
  assert.deepEqual(await tool(usage, bounded).execute({}, call('original')), receipt)
  const recorded = (await state.get('model-usage', address('original'))).value as any
  assert.equal(recorded.cost.usd, null); assert.equal(recorded.cost.quantities, undefined)
  assert.deepEqual(recorded.ceiling, {seconds: '1'}); assert.deepEqual(recorded.evidence, receipt.content)
  const restored = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused')
  t.after(() => restored.close())
  const next = new Usage(new State(restored), 0, '1')
  assert.deepEqual(await tool(next, bounded).recover!({}, call('original')), receipt)
  assert.equal(submissions, 1)
  const cheap = binding(undefined, {metering: {...metering, estimate: () => ({seconds: '1.25'})}})
  assert.equal((await tool(next, cheap).execute({}, call('affordable'))).isError, false)
  const totals = await next.read() as any
  assert.equal(totals.usd, '0.5'); assert.equal(totals.provisional_usd, '0.4'); assert.equal(totals.budget_estimate_usd, '0.9')
  assert.equal(totals.unknown, 1); assert.equal(totals.uncovered, 0)
  assert.equal((await tool(next, cheap).execute({}, call('over-budget'))).isError, true)
})

test('malformed or conflicting observed ceilings cannot unblock monetary dispatch', async t => {
  for (const observation of [{ceiling: {seconds: '-1'}, evidence: {}},
    {ceiling: {seconds: '0'}, quantities: {seconds: '0'}, evidence: {}}]) {
    const history = await History.open(new MemoryStore(), () => 'invalid-ceiling')
    t.after(() => history.close())
    const usage = new Usage(new State(history), 0, '1')
    await tool(usage, binding(undefined, {metering: {...metering, measure: () => observation as any}})).execute({}, call('original'))
    const totals = await usage.read() as any
    assert.equal(totals.uncovered, 1); assert.equal(totals.stopped, true)
  }
})
