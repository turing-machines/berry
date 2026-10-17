import {ControlledGeneration, ControlledClassification} from './fixtures/model-resource.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Usage} from '../machine/usage.ts'
import {modelCost, addUSD, atLeastUSD, modelSessionReserve, finiteReserve} from '../machine/models/cost.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {describeModels} from '../composition/models.ts'
import type {Tool} from '../machine/control/tool.ts'
import type {TranscriptionDescriptor} from '../machine/models/descriptor.ts'
import {address} from '../machine/memory/value.ts'
import {geminiLiveDescriptor} from '../components/gemini-live/component.ts'
import {readModelDescriptor, type ModelSessionDescriptor} from '../machine/models/descriptor.ts'

const catalog = describeModels([new OpenRouterComponent(), new AnthropicComponent()])
const descriptor = catalog.models.find(d => d.connection === 'openrouter-gpt-6-luna')!
const call = (id: string) => ({id, signal: new AbortController().signal})
const response = {isError: false, content: {usage: {prompt_tokens: 1000000, completion_tokens: 0}}}
const operation: Tool = {definition: {name: 'generate', description: 'Usage fixture'}, execute: async () => response}

test('original tariff stays bound when the descriptor supplier changes its object', async t => {
  const history = await History.open(new MemoryStore(), () => 'bound-tariff'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '1000')
  const selected = {...descriptor, pricing: descriptor.pricing!.map(rate => ({...rate}))}
  const original = address(selected), expected = modelCost(selected, response.content.usage).usd
  const metered = usage.bind(selected, operation)
  for (const rate of selected.pricing) rate.amount = '99'
  await metered.execute({}, call('original-tariff'))
  const retained = (await state.get('model-usage', address('original-tariff'))).value as {descriptor: string; cost: {usd: string}}
  assert.equal(retained.descriptor, original)
  assert.equal(retained.cost.usd, expected)
})

test('original usage observation is retained before the accounting queue waits', async t => {
  const history = await History.open(new MemoryStore(), () => 'observed-usage'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '10'), profile = geminiLiveDescriptor('gemini-live', 'conversation')
  const original = {isError: false, content: {usage: {prompt_tokens: 1, completion_tokens: 0}, marker: 'original'}}
  await usage.bind(profile, {definition: operation.definition, execute: async () => {
    const pending = usage.observe(profile, 'original-observation', 'turn:1', original)
    original.content.marker = 'changed'; original.content.usage.prompt_tokens = 999999
    await pending
    return {isError: false, content: {status: 'closed', usage: null}}
  }}).execute({}, call('original-observation'))
  const retained = (await state.get('model-usage', address('original-observation'))).value as any
  assert.deepEqual(retained.observations[0].evidence, {usage: {prompt_tokens: 1, completion_tokens: 0}, marker: 'original'})
})

test('a qualified failed finite inference retains its maximum original exposure and permits affordable later work', async t => {
  const history = await History.open(new MemoryStore(), () => 'finite-exposure'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '10')
  const failure = {isError: true, content: {error: {type: 'api_error', message: 'Temporarily unavailable',
    status: 503, retryable: true, retry_after_ms: 0}}}
  await usage.bind(descriptor, {...operation, execute: async () => failure}).execute({}, call('failed'))
  const before = await usage.read() as any
  assert.equal(before.unknown, 1); assert.equal(before.uncovered, 0)
  assert.equal(before.provisional_usd, finiteReserve(descriptor)?.usd); assert.equal(before.stopped, false)
  assert.equal((await usage.bind(descriptor, operation).execute({}, {...call('failed'), attempt: {id: 'failed/attempt/1', number: 1}})).isError, false)
  const after = await usage.read() as any
  assert.equal(after.unknown, 1); assert.equal(after.usd, '0.2')
  assert.equal(after.provisional_usd, before.provisional_usd, 'Later success cannot manufacture the earlier charge')
  const saved = (await state.get('model-usage', address('failed'))).value as any
  assert.deepEqual(saved.evidence, failure.content)
  assert.equal(saved.cost.usd, null); assert.equal(saved.covered, true)
})

test('failed classification retains its whole-request exposure, original unknown charge and budget across reopen', async t => {
  const classification = catalog.models.find(d => d.operation === 'classification')!
  assert.equal(classification.operation, 'classification')
  if (classification.operation !== 'classification') throw new Error('Missing classification fixture')
  // The catalog's classification tariff changes; the witness is its exposure,
  // a budget that admits one failed attempt and stops at the second.
  const reserve = finiteReserve(classification)!, budget = addUSD(reserve.usd, '0.000001')
  const store = new MemoryStore(), history = await History.open(store, () => 'classification-exposure'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, budget), failure = {isError: true,
    content: {error: {type: 'api_error', message: 'OpenRouter classification connection failed', status: null, retryable: true}}}
  await usage.bind(classification, {...operation, execute: async () => failure}).execute({}, call('first'))
  const before = await usage.read() as any
  assert.equal(before.provisional_usd, reserve.usd); assert.equal(before.unknown, 1)
  assert.equal(before.uncovered, 0); assert.equal(before.stopped, false)
  const receipt = (await state.get('model-usage', address('first'))).value as any
  assert.deepEqual(receipt.capacity, {input: classification.max_input_tokens ?? classification.context_length},
    'Use total request capacity, not the smaller per-question window')
  assert.equal(receipt.cost.usd, null); assert.deepEqual(receipt.evidence, failure.content)
  const restored = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'reopened-exposure')
  t.after(() => restored.close())
  const reopened = new Usage(new State(restored), 0, budget)
  assert.deepEqual(await reopened.read(), before)
  await reopened.bind(classification, {...operation, execute: async () => failure}).execute({}, call('second'))
  const after = await reopened.read() as any
  assert.equal(after.provisional_usd, addUSD(reserve.usd, reserve.usd)); assert.equal(after.unknown, 2); assert.equal(after.stopped, true)
  let dispatched = false
  const refused = await reopened.bind(classification, {...operation, execute: async () => {dispatched = true; return response}}).execute({}, call('third'))
  assert.equal(refused.isError, true); assert.equal(dispatched, false)
  assert.deepEqual((await new State(restored).get('model-usage', address('first'))).value, receipt)
})

test('classification exposure refuses unknown output bounds and unsupported tariffs', () => {
  const classification = catalog.models.find(d => d.operation === 'classification')!
  const rates = classification.pricing!
  for (const pricing of [rates.filter(rate => rate.quantity !== 'output_tokens'),
    rates.map(rate => rate.quantity === 'output_tokens' ? {...rate, amount: '0.1'} : rate),
    [...rates, {quantity: 'output_tokens', unit: 'million_tokens', currency: 'USD', amount: '1', min_prompt_tokens: 32000}],
    [...rates, {quantity: 'requests', unit: 'request', currency: 'USD', amount: '1'}]])
    assert.equal(finiteReserve({...classification, pricing}), undefined)
  assert.equal(finiteReserve({...classification, funding: 'account-quota', pricing: null}), undefined)
})

test('settled uncovered classification evidence cannot be retroactively covered or dispatched again', async t => {
  const classification = catalog.models.find(d => d.operation === 'classification')!
  const history = await History.open(new MemoryStore(), () => 'original-uncovered'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '5')
  await usage.bind(classification, {...operation, execute: async () => ({isError: true, content: 'Missing original response'})}).execute({}, call('original'))
  const before = await usage.read() as any, original = (await state.get('model-usage', address('original'))).value
  assert.equal(before.uncovered, 1); assert.equal(before.stopped, true)
  const recovery = usage.bind(classification, {...operation, recover: async () => ({isError: true,
    content: {error: {type: 'api_error', message: 'Later evidence', status: 503, retryable: true, retry_after_ms: null}}})})
  await recovery.recover!({}, call('original'))
  assert.deepEqual(await usage.read(), before)
  assert.deepEqual((await state.get('model-usage', address('original'))).value, original)
  assert.equal((await recovery.execute({}, call('original'))).isError, true)
})
const audio: TranscriptionDescriptor = {connection: 'controlled.audio', provider: 'controlled', id: 'speech', version: 'one', operation: 'transcription',
  input_modalities: ['audio'], output_modalities: ['text'], interaction: 'request',
  audio: {encoding: 'pcm_s16le', sample_rate: 16000, channels: 1, max_samples: 240000},
  settings: {type: 'object', properties: {}, additionalProperties: false}, defaults: {},
  pricing: [{quantity: 'audio_seconds', unit: 'second', currency: 'USD', amount: '0.006'}],
  source: 'Controlled audio tariff, not a provider offer', observed_at: '2026-10-05'}

function accountSession(): ModelSessionDescriptor {
  const base = geminiLiveDescriptor('controlled-account', 'conversation'), {budget: _budget, ...session} = base.session
  return {...base, funding: 'account-quota', pricing: null, session}
}

test('account quota retains external charges independently while the original direct USD ceiling remains stopped', async t => {
  const history = await History.open(new MemoryStore(), () => 'account-funding'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '0.1'), profile = accountSession()
  await usage.bind(descriptor, operation).execute({}, call('direct-first'))
  const before = await usage.read() as any
  assert.equal(before.usd, '0.2'); assert.equal(before.stopped, true)
  let direct = false
  assert.equal((await usage.bind(descriptor, {...operation, execute: async () => {direct = true; return response}})
    .execute({}, call('direct-refused'))).isError, true)
  assert.equal(direct, false)
  const original = {usage: null, metadata: {providerCounters: {ambiguous: true}}}
  const financial = {phase: 'dispatched', charged: '15', unreported: 'company', supplierCost: null}
  const result = await usage.bind(profile, {...operation, execute: async () => {
    assert.equal(await usage.observe(profile, 'account-original', 'turn:1', {isError: false, content: original}), true)
    assert.equal(await usage.observe(profile, 'account-original', 'turn:1', {isError: false, content: original}), true)
    return {isError: false, content: {status: 'closed', usage: null, financial}}
  }}, {session: 'session-original', message: 'listen', source: {execution: 'caller', thread: 'root', call: 'account-original'}})
    .execute({}, call('account-original'))
  assert.equal(result.isError, false)
  const after = await usage.read() as any
  assert.equal(after.usd, before.usd); assert.equal(after.budget_usd, '0.1'); assert.equal(after.stopped, true)
  assert.equal(after.unknown, 1); assert.equal(after.uncovered, 0); assert.equal(after.account_quota_unknown, 1)
  assert.equal(after.account_quota_completed, 1); assert.equal(after.account_quota_outstanding, 0)
  const receipt = (await state.get('model-usage', address('account-original'))).value as any
  assert.equal(receipt.funding, 'account-quota'); assert.equal(receipt.threshold, '0.1')
  assert.equal(receipt.cost.usd, null); assert.equal(receipt.cost.basis, 'account-quota')
  assert.equal(receipt.observations.length, 1); assert.deepEqual(receipt.observations[0].evidence, original)
  assert.deepEqual(receipt.evidence.financial, financial, 'Machine Usage preserves the actual account receipt independently of its unpriced supplier evidence')
})

test('lost account-funded use stays unknown across restart without poisoning direct budgets or authorizing replay', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'account-loss'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '1'), profile = accountSession()
  const lost = usage.bind(profile, {...operation, execute: async () => {throw new Error('Original account transport lost')}})
  await assert.rejects(lost.execute({}, call('lost-account')), /transport lost/)
  const first = await usage.read() as any
  assert.equal(first.unknown, 1); assert.equal(first.account_quota_unknown, 1); assert.equal(first.uncovered, 0); assert.equal(first.stopped, false)
  const restored = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'restored-account-loss')
  t.after(() => restored.close())
  const resumed = new Usage(new State(restored), 0, '1')
  assert.deepEqual(await resumed.read(), first)
  let replayed = false
  const replay = await resumed.bind(profile, {...operation, execute: async () => {replayed = true; return response}}).execute({}, call('lost-account'))
  assert.equal(replay.isError, true); assert.equal(replayed, false)
  assert.equal((await resumed.bind(descriptor, operation).execute({}, call('new-direct'))).isError, false)
  const stillUnknown = (await resumed.read()) as any
  assert.equal(stillUnknown.usd, '0.2'); assert.equal(stillUnknown.account_quota_unknown, 1)
})

test('account funding is an explicit captured contract, never a fabricated zero tariff or retrofit to old receipts', async t => {
  const funded = accountSession()
  assert.deepEqual(readModelDescriptor(funded), funded)
  const {funding: _funding, ...unfunded} = funded
  assert.notEqual(address(funded), address(unfunded))
  assert.equal(modelCost(funded, null).usd, null)
  assert.equal(modelCost(funded, null).basis, 'account-quota')
  for (const invalid of [{...funded, pricing: [{quantity: 'input_tokens', unit: 'million_tokens', currency: 'USD', amount: '0'}]},
    {...funded, session: {...funded.session, budget: 'conservative'}}, {...funded, funding: 'invented-account'}]) {
    assert.throws(() => readModelDescriptor(invalid), /funding/)
  }
  const history = await History.open(new MemoryStore(), () => 'old-unfunded'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '1')
  await assert.rejects(usage.bind(unfunded, {...operation, execute: async () => {throw new Error('Lost original')}})
    .execute({}, call('old-original')), /Lost/)
  const before = await usage.read() as any
  assert.equal(before.uncovered, 1); assert.equal(before.stopped, true)
  const recovery = usage.bind(funded, {...operation, recover: async () => ({isError: false, content: {usage: null}})})
  await assert.rejects(recovery.recover!({}, call('old-original')), /original dispatch funding/)
  assert.deepEqual(await usage.read(), before, 'An added funding marker cannot rewrite historical unknown monetary exposure')
})

test('conservative sessions retain unknown costs while reservations bound subsequent admission across restart', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'reserved-usage'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '1'), profile = geminiLiveDescriptor('gemini-live', 'conversation')
  assert.equal(modelSessionReserve(profile), '0.417792')
  const evidence = {usage: {prompt_tokens: 1275, completion_tokens: 142,
    prompt_tokens_details: {audio_tokens: 388, unclassified_tokens: 102},
    completion_tokens_details: {audio_tokens: 51, unclassified_tokens: 4}}, metadata: {original: 'unchanged'}}
  const run = (id: string, owner = usage) => owner.bind(profile, {definition: operation.definition, execute: async () => {
    assert.equal((await owner.read() as any).pending, 1)
    assert.equal(await owner.observe(profile, id, 'turn:1', {isError: false, content: evidence}), true)
    await owner.observe(profile, id, 'turn:1', {isError: false, content: evidence})
    return {isError: false, content: {status: 'closed', usage: null}}
  }}).execute({}, call(id))
  assert.equal((await run('first')).isError, false)
  const first = await usage.read() as any
  assert.equal(first.usd, '0'); assert.equal(first.provisional_usd, '0.423321')
  assert.equal(first.reserved_usd, '0'); assert.equal(first.unknown, 1); assert.equal(first.uncovered, 0); assert.equal(first.stopped, false)
  const held = (await state.get('model-usage', address('first'))).value as any
  assert.deepEqual(held.observations[0].evidence, evidence); assert.equal(held.observations.length, 1)
  assert.equal(held.observations[0].cost.usd, null); assert.equal(held.cost.usd, null)
  const restored = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused')
  t.after(() => restored.close())
  const reopened = new Usage(new State(restored), 0, '1')
  assert.deepEqual(await reopened.read(), first)
  assert.equal((await run('second', reopened)).isError, false)
  const refused = await run('third', reopened)
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused), /reservation/)
  const final = await reopened.read() as any
  assert.equal(final.completed, 2); assert.equal(final.unknown, 2); assert.equal(final.uncovered, 0)
  assert.equal(final.provisional_usd, '0.846642')
})

test('a conservative reservation never covers lost work or an exceeded catalog capacity', async t => {
  for (const loss of [true, false]) await t.test(loss ? 'loss' : 'violated capacity', async t => {
    const history = await History.open(new MemoryStore(), () => 'uncertain'), state = new State(history)
    t.after(() => history.close())
    const usage = new Usage(state, 0, '10'), profile = geminiLiveDescriptor('gemini-live', 'conversation')
    const running = usage.bind(profile, {definition: operation.definition, execute: async () => {
      if (loss) throw new Error('Lost after input')
      assert.equal(await usage.observe(profile, 'original', 'turn:1', {isError: false,
        content: {usage: {prompt_tokens: 999999, completion_tokens: 10, prompt_tokens_details: {unclassified_tokens: 1}}}}), false)
      return {isError: false, content: {status: 'closed', usage: null}}
    }}).execute({}, call('original'))
    if (loss) await assert.rejects(running, /Lost/)
    else await running
    const observed = await usage.read() as any
    assert.equal(observed.unknown, 1); assert.equal(observed.uncovered, 1); assert.equal(observed.stopped, true)
    let replayed = false
    const denied = await usage.bind(profile, {definition: operation.definition, execute: async () => {replayed = true; return response}}).execute({}, call('next'))
    assert.equal(denied.isError, true); assert.equal(replayed, false)
  })
})

test('parallel sessions reserve capacity before dispatch and a restart leaves pending reserves uncovered', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'parallel-reservations'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '0.7'), profile = geminiLiveDescriptor('gemini-live', 'conversation')
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let dispatched = 0
  const bound = usage.bind(profile, {definition: operation.definition, execute: async () => {
    dispatched++; entered.resolve(); await finish.promise
    return {isError: false, content: {status: 'closed', usage: null}}
  }})
  const first = bound.execute({}, call('first'))
  await entered.promise
  const rest = await Promise.all(['second', 'third'].map(id => bound.execute({}, call(id))))
  assert.ok(rest.every(result => result.isError)); assert.equal(dispatched, 1)
  const active = await usage.read() as any
  assert.equal(active.reserved_usd, '0.417792'); assert.equal(active.unknown, 0); assert.equal(active.pending, 1)
  const restored = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused')
  t.after(() => restored.close())
  const lost = await new Usage(new State(restored), 0, '0.7').read() as any
  assert.equal(lost.reserved_usd, active.reserved_usd); assert.equal(lost.uncovered, 1); assert.equal(lost.stopped, true)
  finish.resolve(); await first
  const ended = await usage.read() as any
  assert.equal(ended.reserved_usd, '0'); assert.equal(ended.provisional_usd, active.reserved_usd)
  assert.equal(ended.unknown, 1); assert.equal(ended.uncovered, 0)
})

test('priced counters exceeding a session capacity remain uncovered even below its monetary reserve', async t => {
  const history = await History.open(new MemoryStore(), () => 'capacity'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, 0, '10'), profile = geminiLiveDescriptor('gemini-live', 'conversation')
  await usage.bind(profile, {definition: operation.definition, execute: async () => {
    const result = {isError: false, content: {usage: {prompt_tokens: 200000, completion_tokens: 0,
      prompt_tokens_details: {audio_tokens: 0}, completion_tokens_details: {audio_tokens: 0}}}}
    assert.equal(modelCost(profile, result.content.usage).usd, '0.15')
    assert.equal(await usage.observe(profile, 'exceeded', 'turn:1', result), false)
    assert.equal(await usage.observe(profile, 'exceeded', 'turn:1', result), false)
    return {isError: false, content: {status: 'closed', usage: null}}
  }}).execute({}, call('exceeded'))
  const totals = await usage.read() as any
  assert.equal(totals.usd, '0.15'); assert.equal(totals.unknown, 1); assert.equal(totals.uncovered, 1); assert.equal(totals.stopped, true)
})

test('conservative admission refuses incomplete modality tariffs before any provider effects', async t => {
  const history = await History.open(new MemoryStore(), () => 'missing-tariff')
  t.after(() => history.close())
  const profile = geminiLiveDescriptor('gemini-live', 'conversation'), usage = new Usage(new State(history), 0, '1')
  let dispatched = 0
  for (const pricing of [null, profile.pricing!.filter(rate => rate.quantity !== 'input_audio_tokens'),
    profile.pricing!.map(rate => ({...rate, min_prompt_tokens: 1000}))]) {
    const selected = {...profile, pricing}
    assert.equal(modelSessionReserve(selected), undefined)
    const result = await usage.bind(selected, {definition: operation.definition, execute: async () => {dispatched++; return response}})
      .execute({}, call('missing-' + JSON.stringify(pricing)))
    assert.equal(result.isError, true)
  }
  assert.equal(dispatched, 0); assert.equal((await usage.read() as any).outstanding, 0)
})

test('continuous observations use one original receipt, settle once and retain unknown input coverage on close', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'continuous-usage')
  t.after(() => history.close())
  const state = new State(history), usage = new Usage(state, 0, '1'), profile = geminiLiveDescriptor('gemini-live', 'live')
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const running = usage.bind(profile, {definition: operation.definition, execute: async () => {
    entered.resolve(); await finish.promise; return {isError: false, content: {usage: null, status: 'closed'}}
  }}, {session: 'session', message: 'listen', source: {execution: 'caller', thread: 'root', call: 'listen-call'}}).execute({}, call('listen-call'))
  await entered.promise
  const result = {isError: false, content: {usage: {prompt_tokens: 100, completion_tokens: 20,
    prompt_tokens_details: {audio_tokens: 100}, completion_tokens_details: {audio_tokens: 20}}, metadata: {original: 'retained'}}}
  assert.equal(await usage.observe(profile, 'listen-call', 'turn:1', result), true)
  const priced = await usage.read() as any
  assert.equal(priced.usd, '0.00054'); assert.equal(priced.pending, 1); assert.equal(priced.completed, 0)
  await usage.observe(profile, 'listen-call', 'turn:1', result)
  assert.equal((await usage.read() as any).usd, priced.usd)
  const restored = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused')
  t.after(() => restored.close())
  const restarted = new Usage(new State(restored), 0, '1')
  const interrupted = await restarted.read() as any
  assert.equal(interrupted.usd, priced.usd); assert.equal(interrupted.unknown, 1); assert.equal(interrupted.pending, 0)
  let replayed = false
  const refused = await restarted.bind(profile, {definition: operation.definition, execute: async () => {
    replayed = true; return result
  }}).execute({}, call('listen-call'))
  assert.equal(refused.isError, true); assert.equal(replayed, false)
  await assert.rejects(restarted.observe(profile, 'listen-call', 'turn:1', result), /original active/)
  await assert.rejects(usage.observe(profile, 'listen-call', 'turn:1', {isError: false, content: {usage: null}}), /Conflicting/)
  await assert.rejects(usage.observe({...profile, connection: 'replacement'}, 'listen-call', 'turn:2', result), /original active/)
  assert.equal(await usage.observe(profile, 'listen-call', 'turn:2', {isError: false, content: {usage: null, metadata: {original: 'incomplete'}}}), false)
  assert.equal((await usage.read() as any).unknown, 1)
  finish.resolve(); await running
  const final = await usage.read() as any
  assert.equal(final.usd, priced.usd); assert.equal(final.completed, 1); assert.equal(final.unknown, 1); assert.equal(final.pending, 0)
  const receipt = (await state.get('model-usage', address('listen-call'))).value as any
  assert.equal(receipt.observations.length, 2); assert.deepEqual(receipt.observations[0].evidence, result.content)
  await assert.rejects(usage.observe(profile, 'listen-call', 'turn:3', result), /original active/)
})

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
  if (descriptor.operation !== 'generation' || descriptor.interaction === 'session') throw new Error('Fixture requires finite generation')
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
  if (descriptor.operation !== 'generation' || descriptor.interaction === 'session') throw new Error('Fixture requires finite generation')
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
