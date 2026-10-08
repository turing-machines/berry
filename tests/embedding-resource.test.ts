import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {EmbeddingResource, modelBindingVersion} from '../machine/models/resource.ts'
import {embeddingInputSchema, prepareEmbeddingInput, validateEmbeddingVectors, type EmbeddingInput} from '../machine/models/embedding.ts'
import {readModelDescriptor, type EmbeddingDescriptor} from '../machine/models/descriptor.ts'
import {modelCost} from '../machine/models/cost.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {Usage} from '../machine/usage.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {setup, limits} from './helpers.ts'

const descriptor: EmbeddingDescriptor = {connection: 'independent-embedding', provider: 'independent', id: 'controlled', version: 'one',
  operation: 'embedding', interaction: 'request', input_modalities: ['text'], output_modalities: ['vector'],
  embedding: {space: 'controlled-space', dimensions: 2, normalization: 'l2', purposes: ['query', 'document'], max_inputs: 2, max_input_bytes: 32},
  settings: {type: 'object', properties: {}, additionalProperties: false}, defaults: {},
  pricing: [{quantity: 'input_tokens', unit: 'million_tokens', currency: 'USD', amount: '2'}], source: 'Controlled tariff', observed_at: 'configuration'}

// Independent supplier: no TEI imports, transport or universal inference Tool.
class IndependentEmbedding extends EmbeddingResource {
  requests = 0
  readonly definition = {name: this.id, description: 'Controlled independent embedding operation', input: embeddingInputSchema}
  constructor() {super(descriptor, {identity: 'independent-access'})}
  prepare(input: EmbeddingInput) {return prepareEmbeddingInput(input, this.descriptor.embedding)}
  async execute(args: unknown) {
    const input = this.prepare(args as EmbeddingInput); this.requests++
    return {isError: false, content: {space: input.space, purpose: input.purpose, vectors: input.texts.map(() => [1, 0]), usage: {input_tokens: 7}}}
  }
}
const input: EmbeddingInput = {space: 'controlled-space', purpose: 'document', texts: ['one', 'two']}

test('finite embeddings admit one resource and refuse incompatible retained space before Control dispatch accounting', async t => {
  const history = await History.open(new MemoryStore(), () => 'embedding'), usage = new Usage(new State(history), history.revision, '1')
  const resource = new IndependentEmbedding(), catalog = new ModelCatalog([resource], [], usage)
  const {control} = await setup([...catalog.bindings, {id: 'consumer', version: 'one',
    definition: {name: 'consumer', description: 'Controlled finite embedding consumer', input: embeddingInputSchema},
    step: ({state, results, input}) => state === null
      ? {state: 'waiting', calls: [{target: resource.id, args: input!}], consume: []}
      : {state, calls: [], consume: results.map(result => result.id), ...(results[0] ? {result: results[0].outcome} : {})}}])
  t.after(async () => {await control.close(); await history.close()})
  const selection = catalog.resolve({select: {operation: 'embedding'}}, {operation: 'embedding'})
  assert.equal(selection.resource, resource)
  assert.deepEqual(resource.interfaces, [{name: 'berry.embedding', version: 1}])
  assert.throws(() => catalog.resolve({provider: 'independent', id: 'controlled'}, {interaction: 'any', tools: false, structured_output: false}), /No configured model/)
  assert.throws(() => readModelDescriptor({...descriptor, context_length: 1}), /Invalid model descriptor/)
  for (const embedding of [{...descriptor.embedding, dimensions: 0}, {...descriptor.embedding, purposes: ['query', 'query']}])
    assert.throws(() => readModelDescriptor({...descriptor, embedding}), /Invalid finite embedding/)
  assert.notEqual(modelBindingVersion(resource), modelBindingVersion({descriptor: {...descriptor, embedding: {...descriptor.embedding, space: 'changed'}}, identity: resource.identity}))
  for (const bad of [{...input, space: 'previous-model-space'}, {...input, texts: []}, {...input, texts: ['🙂'.repeat(9)]}, {...input, texts: ['']}]) {
    const id = await control.start('consumer', bad, [resource.id], limits)
    const result = await control.run(id)
    assert.equal(result.status, 'failed'); assert.match(JSON.stringify(result), /embedding_constraints/)
  }
  assert.equal(resource.requests, 0)
  const before = await usage.read() as {completed: number; outstanding: number; unknown: number}
  assert.deepEqual([before.completed, before.outstanding, before.unknown], [0, 0, 0])
  for (const purpose of ['document', 'query']) {
    const id = await control.start('consumer', {...input, purpose}, [resource.id], limits)
    assert.equal((await control.run(id)).status, 'completed')
  }
  assert.equal(resource.requests, 2)
  assert.equal((await usage.read() as {usd: string}).usd, '0.000028')
})

test('embedding vectors and tariffs cannot infer compatibility or invent output tokens', () => {
  validateEmbeddingVectors([[1, 0]], 1, descriptor.embedding)
  for (const vectors of [[], [[1]], [[1, 1]], [[0, 0]], [[NaN, 0]], [[Infinity, 0]]])
    assert.throws(() => validateEmbeddingVectors(vectors, 1, descriptor.embedding))
  assert.deepEqual(modelCost(descriptor, {prompt_tokens: 7, total_tokens: 7}),
    {usd: '0.000014', basis: 'catalog_estimate', quantities: {input_tokens: 7}})
  for (const usage of [{total_tokens: 7}, {prompt_tokens: 7, total_tokens: 8}, {input_tokens: -1}, {input_tokens: 7, prompt_tokens: 8}])
    assert.equal(modelCost(descriptor, usage).usd, null)
  assert.equal(modelCost({...descriptor, pricing: null}, {input_tokens: 7}).usd, null)
  assert.equal(modelCost({...descriptor, pricing: [{quantity: 'output_tokens', currency: 'USD', unit: 'million_tokens', amount: '0'}]}, {input_tokens: 7}).usd, null)
})
