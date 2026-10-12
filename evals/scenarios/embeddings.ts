import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {BundleStore} from '../../adapters/stores/bundle.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {Usage} from '../../machine/usage.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {TEIEmbeddingResource} from '../../components/tei/resource.ts'
import {teiConfiguration, teiInfo, teiResponse} from '../../tests/fixtures/embeddings.ts'
import {address, type Json} from '../../machine/memory/value.ts'

type Observation = {isError: boolean; content: {space: string; purpose: string; vectors: number[][]; phase: string;
  observation: {response: typeof teiResponse; model_sha: string}};
  requests: number; reads: number; recoverable: boolean; usage: {outstanding: number}}

export default scenario({id: 'embeddings', version: '1', boundary: 'contract', modelMode: 'controlled', timeoutMs: 60000, evidenceBytes: 16777216,
  description: 'Finite embedding catalog/SDK contract: retained space, ordered vectors, original responses, revision refusal and uncertain inference without replay. No live model quality claim.',
  async run(context) {
    const history = await History.open(new MemoryStore(), () => 'embedding-evaluation', {log: context.log}), state = new State(history), usage = new Usage(state, history.revision, undefined, context.log)
    context.defer('history', () => history.close())
    context.collect('history', async () => context.evidence.save('history.bundle', await history.export(), 'application/json'))
    const requests: Json[] = [], observations: Record<string, Json> = {}, lifetime = new AbortController()
    context.defer('connection', async () => lifetime.abort())
    context.collect('transport', async () => context.evidence.json('transport', requests))
    context.collect('observations', async () => context.evidence.json('observations', observations))
    let mode = 'ready', reads = 0
    const resource = new TEIEmbeddingResource('tei', teiConfiguration, undefined, {identity: 'controlled-endpoint', signal: lifetime.signal}, async (url, options) => {
      if (String(url).endsWith('/info')) {reads++; return Response.json({...teiInfo, ...(mode === 'drift' ? {model_sha: 'c'.repeat(40)} : {})})}
      requests.push(JSON.parse(options!.body as string))
      if (mode === 'lost') throw new Error('Controlled loss after request submission')
      return Response.json(mode === 'invalid' ? {...teiResponse, data: [{...teiResponse.data[0], embedding: [1, 1]}, teiResponse.data[1]]} : teiResponse)
    })
    const binding = new ModelCatalog([resource], [], usage).bindings[0]!; assert.ok('tool' in binding)
    const input = {space: resource.descriptor.embedding.space, purpose: 'document', texts: ['first', 'second']}
    await context.evidence.json('selection', {descriptor: resource.descriptor, input})
    const invoke = async (id: string, args = input) => {
      const result = await binding.tool.execute(args, {id, signal: context.signal})
      observations[id] = result; return result
    }
    await invoke('wrong-space', {...input, space: 'retained-predecessor-space'})
    observations['before-valid'] = {requests: requests.length, reads, usage: await usage.read()}
    await invoke('documents'); await invoke('queries', {...input, purpose: 'query'})
    mode = 'drift'; await invoke('drift'); observations['after-drift'] = {requests: requests.length}
    mode = 'invalid'; await invoke('invalid')
    mode = 'lost'
    await assert.rejects(invoke('lost'), /inference may have run/)
    const restored = new ModelCatalog([resource], [], new Usage(state, history.revision, undefined, context.log)).bindings[0]!; assert.ok('tool' in restored)
    observations['replay'] = await restored.tool.execute(input, {id: 'lost', signal: context.signal})
    lifetime.abort()
    observations['closed'] = await restored.tool.execute(input, {id: 'closed', signal: context.signal})
    observations['final'] = {requests: requests.length, reads, recoverable: restored.tool.recover !== undefined, usage: await usage.read()}
  },
  graders: [{id: 'embedding-contract', version: '1', required: true, async assess(evidence, signal) {
    const {descriptor, input} = await evidence.json<{descriptor: {embedding: {space: string}}; input: {space: string}}>('selection')
    const observations = await evidence.json<Record<string, Observation>>('observations')
    const requests = await evidence.json<Json[]>('transport')
    const history = await History.open(await BundleStore.open(evidence.stream('history.bundle'), undefined, signal), () => {throw new Error('Expected retained history')})
    let lost: unknown, total: unknown
    try {const state = new State(history); lost = (await state.get('model-usage', address('lost'))).value; total = (await state.get('model-usage', 'total')).value}
    finally {await history.close()}
    const row = (name: string) => observations[name]!.content
    const passed = input.space === descriptor.embedding.space
      && observations['wrong-space']!.isError && observations['before-valid']!.reads === 0
      && observations['before-valid']!.requests === 0 && observations['before-valid']!.usage.outstanding === 0
      && ['documents', 'queries'].every(name => observations[name]!.isError === false && row(name).space === input.space
        && isDeepStrictEqual(row(name).vectors, [[1, 0], [0, 1]]) && isDeepStrictEqual(row(name).observation.response, teiResponse))
      && row('documents').purpose === 'document' && row('queries').purpose === 'query'
      && observations['drift']!.isError && row('drift').phase === 'before_inference' && observations['after-drift']!.requests === 2
      && row('drift').observation.model_sha === 'c'.repeat(40)
      && observations['invalid']!.isError && isDeepStrictEqual(row('invalid').observation.response.data[0]!.embedding, [1, 1])
      && requests.length === 4 && isDeepStrictEqual(requests[0], {model: teiInfo.served_model_name, input: ['document: first', 'document: second'], dimensions: 2, encoding_format: 'float'})
      && isDeepStrictEqual(requests[1], {model: teiInfo.served_model_name, input: ['query: first', 'query: second'], dimensions: 2, encoding_format: 'float'})
      && observations['replay']!.isError && observations['closed']!.isError && observations['final']!.recoverable === false
      && (lost as {cost: unknown}).cost === null && (total as {outstanding: number}).outstanding === 1
    return {status: passed ? 'pass' : 'fail', explanation: 'Checks original inputs, ordered outputs and raw observations independently, then restores retained Usage to require one uncertain dispatch with no replay. This does not qualify live embedding quality, index persistence, server attestation or production deployment.',
      evidence: ['selection', 'observations', 'transport', 'history.bundle']}
  }}],
})
