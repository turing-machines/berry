import type {ClassificationResource, GenerationResource} from '../machine/models/resource.ts'
import {ControlledClassification, ControlledGeneration} from './fixtures/model-resource.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { Cascade } from '../bundles/decisions/cascade.ts'
import { Search, candidatesSchema } from '../bundles/decisions/search.ts'
import { targetOf, type Binding } from '../machine/control/step.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type { ClassificationInput, ClassificationResult, Answer } from '../machine/models/classification.ts'
import type { GenerationInput } from '../machine/models/generation.ts'
import { immutable, type Json } from '../machine/memory/value.ts'
import { flush, limits, setup } from './helpers.ts'

function judgments(input: ClassificationInput, values: Readonly<Record<string, string | number>>): ClassificationResult {
  const answers: Record<string, Answer> = {}
  for (const [name, question] of Object.entries(input.questions)) {
    const value = values[name]
    if (question.type === 'noul') answers[name] = { type: 'noul', noul: Number(value) }
    else if (question.type === 'choice') answers[name] = { type: 'choice', choice: String(value), confidence: 0.95,
      probabilities: Object.fromEntries(Object.keys(question.criteria).map(key => [key, key === value ? 1 : 0])) }
    else throw new Error('Fixture does not use score questions')
  }
  return { answers, usage: { fixture: true }, metadata: { fixture: true } }
}

function components(judge: (input: ClassificationInput) => ClassificationResult,
  generate: (input: GenerationInput, id: string) => string = () => '45 days') {
  const requests: { target: string; input: Json }[] = []
  const common = { version: 'fixture-v1', provider: 'fixture', input_modalities: ['text'], interaction: 'request' as const,
    context_length: 4096, pricing: null, source: 'fixture', observed_at: '2026-09-25' }
  const definition = { name: 'model', description: 'Controlled model fixture', input: { type: 'object' as const }, output: { type: 'object' as const } }
  const classifier: ClassificationResource = new ControlledClassification({ ...common, connection: 'judge', id: 'judge', operation: 'classification',
    output_modalities: ['decisions'], settings: { type: 'object', properties: {}, additionalProperties: false }, defaults: {} }, {
    definition,
    prepare(input) { return immutable({ fixture: input }) },
    async execute(args) {
      const input = (args as { fixture: ClassificationInput }).fixture
      requests.push({ target: 'judge', input })
      return { isError: false, content: judge(input) }
    },
  }, {identity: 'controlled-model'})
  const generator = (id: string): GenerationResource => (new ControlledGeneration({ ...common, connection: id, id, operation: 'generation',
    output_modalities: ['text'], tools: true, structured_output: true, max_output_tokens: 256,
    settings: { type: 'object', properties: { max_output_tokens: { type: 'integer', minimum: 1, maximum: 256 } },
      required: ['max_output_tokens'], additionalProperties: false }, defaults: { max_output_tokens: 256 } }, {
    definition,
    prepare(input) { return immutable({ fixture: input }) },
    async execute(args) {
      const input = (args as { fixture: GenerationInput }).fixture
      requests.push({ target: id, input })
      return { isError: false, content: { status: 'completed', text: generate(input, id), calls: [],
        continuation: null, usage: { fixture: true }, metadata: { fixture: true } } }
    },
  }, {identity: 'controlled-model'}))
  const fast = generator('fast')
  const strong = generator('strong')
  return { classifier, fast, strong, requests, bindings: new ModelCatalog([classifier, fast, strong]).bindings }
}

const request = { question: 'How long are audit exports retained?', source: 'Audit exports are retained for 45 days.' }
const documents = [{ id: 'backup', text: 'Backups are retained for 90 days.' },
  { id: 'audit', text: 'Audit exports are retained for 45 days.' }, { id: 'retry', text: 'Retries expire after six hours.' }]
function retrieval(values: Json): Binding {
  return { id: 'retrieve', version: 'fixture-v1', tool: { definition: { name: 'retrieve', description: 'Controlled retrieval fixture',
    input: { type: 'string' }, output: candidatesSchema }, async execute() { return { isError: false, content: values } } } }
}

test('classifier-led cascade routes both ways and verifies after restart without repeating accepted calls', async () => {
  for (const route of ['fast', 'strong']) {
    const c = components(input => judgments(input, input.questions.route ? { route } : { supported: 0.95 }))
    const app = new Cascade(c.classifier, c.fast, c.strong)
    const bindings = [...c.bindings, app.binding]
    const first = await setup(bindings)
    const id = await first.control.start('cascade', request, app.permissions, limits)
    await first.control.pump()
    await flush()
    assert.deepEqual(c.requests.map(r => r.target), ['judge'])
    const before = first.control.view(id)
    assert.equal(before.calls[0]!.outcome!.status, 'completed')
    const records = await Array.fromAsync(first.store.read())
    await first.control.close()
    const second = await setup(bindings, new MemoryStore(records))
    assert.deepEqual(await second.control.run(id), { status: 'completed', content: { answer: '45 days', model: route, attempts: 1, assessment: 0.95 } })
    assert.deepEqual(c.requests.map(r => r.target), ['judge', route, 'judge'])
    assert.equal(second.control.view(id).calls[0]!.id, before.calls[0]!.id)
    await second.control.close()
  }
})

test('rejected fast answer escalates once; a rejected strong answer terminates at five calls', async () => {
  for (const accept of [true, false]) {
    let assessments = 0
    const c = components(input => judgments(input, input.questions.route ? { route: 'fast' }
      : { supported: ++assessments === 2 && accept ? 0.95 : 0.1 }))
    const app = new Cascade(c.classifier, c.fast, c.strong)
    const { control } = await setup([...c.bindings, app.binding])
    const outcome = await control.run(await control.start('cascade', request, app.permissions, limits))
    assert.equal(outcome.status, accept ? 'completed' : 'failed')
    assert.deepEqual(c.requests.map(r => r.target), ['judge', 'fast', 'judge', 'strong', 'judge'])
    await control.close()
  }
})

test('low routing confidence chooses strong and missing model authority cannot dispatch it', async () => {
  const c = components(input => {
    const result = judgments(input, input.questions.route ? { route: 'fast' } : { supported: 0.95 })
    return input.questions.route ? { ...result, answers: { route: { ...result.answers.route!, confidence: 0.2 } as Answer } } : result
  })
  const app = new Cascade(c.classifier, c.fast, c.strong)
  const { control } = await setup([...c.bindings, app.binding])
  const id = await control.start('cascade', request, ['judge', 'fast'], limits)
  assert.equal((await control.run(id)).status, 'failed')
  assert.deepEqual(c.requests.map(r => r.target), ['judge'])
  await control.close()
})

test('cascade does not turn transport failure or incomplete generation into another model attempt', async () => {
  for (const failure of ['http', 'transport', 'refused', 'incomplete']) {
    const c = components(input => judgments(input, { route: 'fast' }))
    const fast = new ControlledGeneration(c.fast.descriptor, {
      definition: c.fast.definition,
      prepare: (input, settings) => c.fast.prepare(input, settings),
      async execute() {
        if (failure === 'http') return { isError: true, content: 'Controlled HTTP failure' }
        if (failure === 'transport') throw new Error('Controlled uncertain transport')
        return { isError: false, content: { status: failure, text: '', calls: [], continuation: null, usage: {}, metadata: {} } }
      },
    }, {identity: c.fast.identity})
    const app = new Cascade(c.classifier, fast, c.strong)
    const { control } = await setup([...new ModelCatalog([c.classifier, fast, c.strong]).bindings, app.binding])
    const id = await control.start('cascade', request, app.permissions, limits)
    assert.equal((await control.run(id)).status, failure === 'transport' ? 'unknown' : 'failed')
    assert.deepEqual(control.view(id).calls.map(call => call.target!.id), ['judge', 'fast'])
    await control.close()
  }
})

test('search builds choices from the recorded retrieval and sends only selected exact evidence to generation', async () => {
  const c = components(input => {
    assert.deepEqual(input.state, { query: request.question, candidates: documents })
    const best = input.questions.best!
    assert.deepEqual(best.type === 'choice' && best.criteria,
      { '0': documents[0], '1': documents[1], '2': documents[2] })
    return judgments(input, { relevant_0: 0.1, relevant_1: 0.95, relevant_2: 0.05, best: '1' })
  }, input => {
    assert.deepEqual(input.input, { query: request.question, candidates: [documents[1]] })
    return JSON.stringify({ answer: '45 days', citations: ['audit'] })
  })
  const read = retrieval(documents)
  const app = new Search(targetOf(read), c.classifier, c.strong)
  const bindings = [...c.bindings, read, app.binding]
  const first = await setup(bindings)
  const id = await first.control.start('search', request.question, app.permissions, limits)
  for (let i = 0; i < 2; i++) { await first.control.pump(); await flush() }
  assert.equal(first.control.view(id).calls[1]!.outcome!.status, 'completed')
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const second = await setup(bindings, new MemoryStore(records))
  assert.deepEqual(await second.control.run(id), { status: 'completed', content: { answer: '45 days', citations: ['audit'], selected: [documents[1]] } })
  assert.deepEqual(c.requests.map(r => r.target), ['judge', 'strong'])
  await second.control.close()
})

test('empty, single and irrelevant retrievals do not manufacture candidates or invalid choices', async () => {
  for (const [values, relevant] of [[[], false], [[documents[1]], false], [[documents[1]], true]] as const) {
    const c = components(input => {
      assert.deepEqual(Object.keys(input.questions), ['relevant_0'])
      return judgments(input, { relevant_0: relevant ? 0.95 : 0.1 })
    }, () => JSON.stringify({ answer: '45 days', citations: ['audit'] }))
    const read = retrieval(values as Json)
    const app = new Search(targetOf(read), c.classifier, c.strong)
    const { control } = await setup([...c.bindings, read, app.binding])
    const outcome = await control.run(await control.start('search', request.question, app.permissions, limits))
    assert.equal(outcome.status, 'completed')
    assert.equal(c.requests.length, values.length ? relevant ? 2 : 1 : 0)
    if (!relevant) assert.deepEqual(outcome.content, { answer: '', citations: [], selected: [] })
    await control.close()
  }
})

test('invalid candidate sets fail before inference and incomplete judgments fail before generation', async () => {
  const c = components(() => ({ answers: {}, usage: {}, metadata: {} }))
  for (const values of [[documents[0], documents[0]], [{ id: '', text: 'x' }], [{ id: 'x', text: '' }],
    Array.from({ length: 101 }, (_, i) => ({ id: String(i), text: 'x' }))]) {
    const read = retrieval(values as Json)
    const app = new Search(targetOf(read), c.classifier, c.strong)
    const { control } = await setup([...c.bindings, read, app.binding])
    assert.equal((await control.run(await control.start('search', 'question', app.permissions, limits))).status, 'failed')
    assert.equal(c.requests.length, 0)
    await control.close()
  }
  const read = retrieval(documents)
  const app = new Search(targetOf(read), c.classifier, c.strong)
  const { control } = await setup([...c.bindings, read, app.binding])
  assert.equal((await control.run(await control.start('search', 'question', app.permissions, limits))).status, 'failed')
  assert.deepEqual(c.requests.map(r => r.target), ['judge'])
  await control.close()
})

test('search rejects citations to evidence that was not selected', async () => {
  const c = components(input => judgments(input, { relevant_0: 0.95 }),
    () => JSON.stringify({ answer: '90 days', citations: ['invented'] }))
  const read = retrieval([documents[1]!])
  const app = new Search(targetOf(read), c.classifier, c.strong)
  const { control } = await setup([...c.bindings, read, app.binding])
  assert.equal((await control.run(await control.start('search', 'question', app.permissions, limits))).status, 'failed')
  await control.close()
})

test('changed model defaults leave a suspended composition waiting instead of silently changing the next request', async () => {
  const c = components(input => judgments(input, { route: 'fast' }))
  const original = new Cascade(c.classifier, c.fast, c.strong)
  const first = await setup([...c.bindings, original.binding])
  const id = await first.control.start('cascade', request, original.permissions, limits)
  await first.control.pump()
  await flush()
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const changed = new Cascade(c.classifier, new ControlledGeneration({...c.fast.descriptor, defaults: {max_output_tokens: 128}}, c.fast, {identity: c.fast.identity}), c.strong)
  const second = await setup([...c.bindings, changed.binding], new MemoryStore(records))
  // Formerly finished as failed; since 2026-10-16 the work waits for its own
  // recorded program and still never runs on the changed one.
  await second.control.pump()
  assert.equal(second.control.view(id).outcome, null)
  second.clock.time = limits.deadline
  assert.equal((await second.control.run(id)).status, 'deadline')
  assert.deepEqual(c.requests.map(r => r.target), ['judge'])
  await second.control.close()
})
