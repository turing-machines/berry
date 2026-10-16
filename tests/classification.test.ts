import {describedProviders} from './fixtures/model-providers.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {models, describeModels} from '../composition/models.ts'
import { parseRoutine, readModelRoutine } from '../native/parse.ts'
import { composeRoutines } from '../composition/native.ts'
import { readQuestions, readClassification } from '../machine/models/classification.ts'
import type { Json } from '../machine/memory/value.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { setup, limits, flush, modelRequest } from './helpers.ts'
import { answers, classification, questions, nativeClassification, nativeOutput } from './fixtures/classification.ts'

const declaration = [new OpenRouterComponent(), new AnthropicComponent()]
const source = readFileSync(new URL('../bundles/classify/classify.md', import.meta.url), 'utf8')
const definition = parseRoutine(source)
assert.ok('model' in definition)
const result = { answers, usage: classification.usage, metadata: { model: classification.model } }
const needs = { operation: 'classification' as const }
const selection = { provider: 'openrouter', id: 'typesafe/jev-1.13' }
const call = { id: 'machine-classification', signal: new AbortController().signal }

test('routines use one output schema; superseded questions declarations are rejected', () => {
  assert.throws(() => readModelRoutine({...definition, questions}), /Unsupported routine field/)
  assert.deepEqual(readModelRoutine({...definition, model: {select: {operation: 'generation'}}}).definition.output, definition.definition.output)
  assert.deepEqual(readModelRoutine({...definition, model: {select: {operation: 'classification'}}}).definition.output, definition.definition.output)
})

test('classification validates all three question and answer types against the original criteria', () => {
  assert.deepEqual(readQuestions(questions), questions)
  assert.deepEqual(readClassification(result, questions), result)
  assert.deepEqual(readQuestions({ structured: { type: 'choice', instructions: { question: 'Which candidate?' },
    criteria: { a: { value: 'first' }, b: null } } }).structured!.instructions, { question: 'Which candidate?' })
  for (const invalid of [
    {}, { x: { type: 'invented', instructions: 'Evaluate.' } },
    { x: { type: 'noul', instructions: 'Evaluate.', criteria: { yes: 'Yes' } } },
    { x: { type: 'choice', instructions: 'Evaluate.', criteria: { only: 'One' } } },
    { x: { type: 'score', instructions: 'Evaluate.', criteria: ['only'] } },
    { x: { type: 'noul', instructions: 3 } },
  ]) assert.throws(() => readQuestions(invalid))
  const broken = [
    { ...answers, problem: { type: 'noul', noul: 1.1 } },
    { ...answers, problem: { noul: 0.9 } },
    { ...answers, topic: { ...answers.topic, choice: 'unknown' } },
    { ...answers, topic: { ...answers.topic, choice: 'other' } },
    { ...answers, topic: { ...answers.topic, probabilities: { billing: 1 } } },
    { ...answers, topic: { ...answers.topic, probabilities: { billing: 1, technical: 1, other: 0 } } },
    { ...answers, urgency: { ...answers.urgency, score: 3 } },
    { ...answers, urgency: { ...answers.urgency, legend: { '0': 'changed', '1': 'Needs attention soon', '2': 'Needs immediate attention' } } },
    { problem: answers.problem }, { ...answers, extra: answers.problem },
  ]
  for (const answer of broken) assert.throws(() => readClassification({ ...result, answers: answer }, questions))
  const rounded = { ...answers, topic: { type: 'choice', choice: 'billing', confidence: 0,
    probabilities: { billing: 0.33, technical: 0.33, other: 0.33 } } }
  assert.equal((readClassification({ ...result, answers: rounded }, questions).answers.topic as { probabilities: Record<string, number> }).probabilities.billing, 0.33)
})

test('catalog keeps classification distinct from generation settings and capabilities', () => {
  const catalog = models(declaration, { openrouter: 'fixture-key' }, async () => { throw new Error('Unexpected IO') })
  const selected = catalog.resolve(selection, needs)
  assert.equal(selected.descriptor.operation, 'classification')
  assert.deepEqual(selected.settings, {})
  assert.equal(catalog.resolve({ select: { operation: 'classification', output_modalities: ['decisions'] } }, needs).descriptor.id, selection.id)
  for (const model of [{ ...selection, effort: 'low' }, { ...selection, max_output_tokens: 100 },
    { provider: 'openrouter', id: 'anthropic/claude-haiku-4.5' }]) assert.throws(() => catalog.resolve(model, needs))
  assert.throws(() => catalog.resolve(selection, { operation: 'generation', tools: false, structured_output: false }))
  assert.throws(() => composeRoutines([definition], catalog, [], ['openrouter-jev'],
    new Map([[definition.definition.name, { version: '1', select: context => context.selection }]])).routines, /cannot be used for classification/)
  const data = structuredClone(describeModels(declaration)) as {models: any[]; preference: string[]}
  data.models.find((d: { connection: string }) => d.connection === 'openrouter-jev').max_output_tokens = 0
  assert.throws(() => models(describedProviders(data), {}, fetch))
  const {output, ...untyped} = definition.definition
  assert.throws(() => readModelRoutine({...definition, definition:untyped, model:{select:{operation:'classification'}}}), /output schema/)
  assert.throws(() => readModelRoutine({...definition, tools:['some-tool'], model:{select:{operation:'classification'}}}), /no model-directed tools/)
})

test('TypeSafe SDK sends the recorded System One request with cancellation and retains serving metadata', async () => {
  let sent: Json | undefined
  const catalog = models(declaration, { openrouter: 'fixture-key' }, async (url, init) => {
    const request = new Request(url, init)
    assert.equal(request.url, 'https://openrouter.ai/api/v1/systemone')
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-key')
    assert.equal(request.redirect, 'error')
    sent = await request.json() as Json
    return Response.json(classification)
  })
  const selected = catalog.resolve(selection, needs)
  const prepared = selected.classification.prepare({ state: { input: 'A duplicate charge needs attention now.' }, questions }, {})
  assert.equal(JSON.stringify(prepared).includes('fixture-key'), false)
  const response = await selected.classification.execute(prepared, call)
  assert.equal(response.isError, false)
  assert.deepEqual(sent, prepared)
  const accepted = readClassification(response.content, questions)
  assert.deepEqual(accepted.usage, classification.usage)
  assert.deepEqual(accepted.metadata, { model: classification.model, id: classification.id, provider: classification.provider })
  assert.deepEqual(accepted.answers, answers)
  for (const [type, criteria] of [['choice', Object.fromEntries(Array.from({ length: 256 }, (_, i) => [String(i), null]))],
    ['score', Array(11).fill('Level')]]) {
    assert.throws(() => selected.classification.prepare({ state: '', questions: readQuestions({ x: { type, instructions: 'Evaluate.', criteria } }) }, {}))
  }
})

test('classification adapters make one attempt, sanitize error bodies and reject incomplete answers', { timeout: 5000 }, async () => {
  let requests = 0
  for (const status of [429, 500]) {
    const selected = models(declaration, { openrouter: 'fixture-key' }, async () => {
      requests++
      return Response.json({ error: 'fixture-key' }, { status })
    }).resolve(selection, needs)
    assert.deepEqual(await selected.classification.execute(selected.classification.prepare({ state: '', questions }, {}), call),
      { isError: true, content: { error: { type: 'api_error', message: `OpenRouter classification request failed with HTTP ${status}`,
        status, retryable: true, retry_after_ms: null } }, retry: {kind: status === 429 ? 'rate_limit' : 'transient'} })
  }
  assert.equal(requests, 2)
  const invalid = models(declaration, { openrouter: 'fixture-key' }, async () => Response.json({ ...classification, answers: { problem: answers.problem } })).resolve(selection, needs)
  assert.equal((await invalid.classification.execute(invalid.classification.prepare({ state: '', questions }, {}), call)).isError, true)
  const started = Promise.withResolvers<void>()
  const abort = new AbortController()
  let cancelled = false
  const selected = models(declaration, { openrouter: 'fixture-key' }, async (_url, init) => new Promise<Response>((_resolve, reject) => {
    requests++
    init!.signal!.addEventListener('abort', () => { cancelled = true; reject(new Error('Aborted')) }, { once: true })
    started.resolve()
  })).resolve(selection, needs)
  const rejected = assert.rejects(selected.classification.execute(selected.classification.prepare({ state: '', questions }, {}), { ...call, signal: abort.signal }))
  await started.promise
  abort.abort()
  await rejected
  assert.equal(cancelled, true)
  assert.equal(requests, 3)
})

test('classification decodes its declared output after restart without repeating inference', async () => {
  let requests = 0
  const catalog = models(declaration, { openrouter: 'fixture-key' }, async () => { requests++; return Response.json(nativeClassification) })
  const native = source
  const routine = composeRoutines([parseRoutine(native)], catalog, [], ['openrouter-jev']).routines[0]!
  const bindings = [...catalog.bindings, routine.binding]
  const first = await setup(bindings)
  const id = await first.control.start(routine.binding.id, undefined, routine.permissions, limits)
  await first.control.pump()
  for (let i = 0; i < 20 && !first.control.view(id).calls[0]?.outcome; i++) {await first.control.pump(); await flush()}
  assert.equal(first.control.view(id).calls[0]?.outcome?.status, 'completed')
  const prepared = (await modelRequest(first.history, first.control.view(id).calls[0]!.args!)) as { state: Record<string, Json> }
  assert.equal(Object.hasOwn(prepared.state, 'input'), false)
  assert.equal(prepared.state.instructions, definition.instructions)
  await first.control.close()
  const restored = await setup(bindings, new MemoryStore((await Array.fromAsync(first.store.read()))), first.clock)
  assert.deepEqual(await restored.control.run(id), { status: 'completed', content: nativeOutput })
  assert.equal(requests, 1)
  await restored.control.close()

  const edited = composeRoutines([parseRoutine(native.replace('What is the main topic', 'What is the secondary topic'))], catalog, [], ['openrouter-jev']).routines[0]!
  const changed = await setup([...catalog.bindings, edited.binding], new MemoryStore((await Array.fromAsync(first.store.read()))), first.clock)
  // Formerly finished as failed; since 2026-10-16 the work waits for its own
  // recorded routine and the edited one never issues a request.
  await changed.control.pump()
  assert.equal(changed.control.view(id).outcome, null)
  changed.clock.time = limits.deadline
  assert.equal((await changed.control.run(id)).status, 'deadline')
  assert.equal(requests, 1)
  await changed.control.close()
})

test('classification sends the complete state with every question in one request and lets the provider refuse an oversized input', async () => {
  const data = structuredClone(describeModels(declaration)) as {models: any[]; preference: string[]}
  const descriptor = data.models.find((d: any) => d.connection === 'openrouter-jev')
  descriptor.context_length = 1000
  descriptor.max_input_tokens = 1000
  const states: Json[] = [], names: string[][] = []
  const qs = Object.fromEntries(Array.from({length: 8}, (_, i) => ['q' + i, {type: 'noul', instructions: 'Evaluate this criterion. '.repeat(25)}]))
  const catalog = models(describedProviders(data), {openrouter: 'fixture'}, async (_url, init) => {
    const request = JSON.parse(String(init?.body))
    states.push(request.state)
    names.push(Object.keys(request.questions))
    // The provider, not a local byte estimate, decides that this input does not fit.
    if (JSON.stringify(request.state).includes('x'.repeat(4000)))
      return Response.json({error: {message: 'HTTP 400: {"detail":{"error_type":"max_tokens_exceeded"}}'}}, {status: 400})
    return Response.json({model: descriptor.id, answers: Object.fromEntries(Object.keys(request.questions).map(name =>
      [name, {type: 'noul', noul: Number(name.slice(1)) / 10}])), usage: {input_tokens: 100, output_tokens: 0}})
  }, ['openrouter-jev'])
  const native = readModelRoutine({...definition, definition: {...definition.definition, name: 'batch', output:{type:'object',
    properties:Object.fromEntries(Object.entries(qs).map(([name,q])=>[name,{type:'number',minimum:0,maximum:1,description:q.instructions}])),
    required:Object.keys(qs),additionalProperties:false}}, instructions: 'Evaluate the full input.'})
  const routine = composeRoutines([native], catalog, [], ['openrouter-jev']).routines[0]!
  const {control} = await setup([...catalog.bindings, routine.binding])
  try {
    // About 5,500 bytes of state and questions: beyond the former estimate of
    // two bytes per token for this 1,000-token connection.
    const id = await control.start('batch', 'the same complete input', routine.permissions, limits)
    const outcome = await control.run(id)
    assert.equal(outcome.status, 'completed')
    assert.deepEqual(names, [Object.keys(qs)])
    assert.deepEqual(outcome.content, Object.fromEntries(Object.keys(qs).map(name => [name, Number(name.slice(1)) / 10])))
    assert.equal(control.view(id).calls.length, 1)
    const tooBig = await control.start('batch', 'x'.repeat(4000), routine.permissions, limits)
    const rejected = await control.run(tooBig)
    assert.equal(rejected.status, 'failed')
    assert.equal((rejected.content as any).error.type, 'context_length_exceeded')
    assert.equal(control.view(tooBig).calls.length, 1, 'The provider received the complete input and refused it')
    assert.equal(names.length, 2)
  } finally {await control.close()}
})
