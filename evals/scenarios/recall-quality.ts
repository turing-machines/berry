import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {recallQualityCorpus, recallQualityQueries, recallQualityCriteria} from '../fixtures/recall-quality.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {BundleStore} from '../../adapters/stores/bundle.ts'
import {History} from '../../machine/history/history.ts'
import {HostComponents} from '../../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../../composition/assembly.ts'
import {buildFile} from '../../composition/build.ts'
import {buildComposition} from '../../native/build.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import type {Outcome} from '../../machine/control/call.ts'
import type {CorpusUpdate, CorpusView, RetrievalQuery, RetrievalResult} from '../../machine/retrieval.ts'
import {readTEIConfiguration} from '../../components/tei/configuration.ts'

type Run = {id: string; outcome: Outcome}
type QueryObservation = {id: string; semantic: Run; lexical: Run; query: RetrievalQuery; shuffled?: Run}
type Observations = {initial?: Run; indexed?: Run; queries: QueryObservation[]; originalUpdates?: CorpusUpdate['upsert']; unchanged?: Run;
  beforeRestart?: number; afterRestart?: number; restored?: boolean; shuffled?: Run; restoredSelection?: Run;
  finalRequests?: number; usage?: Json}

// The provisioner owns one isolated local TEI process. This live subject receives
// its loopback access only, never Docker, the legacy profile or provider secrets.
export default scenario({id: 'recall-quality', version: '2', boundary: 'contract', modelMode: 'live',
  timeoutMs: 1200000, evidenceBytes: 67108864,
  description: 'Pinned local multilingual embeddings through ordinary Recall: fixed English/Russian relevance labels, exact source proofs, restoration and a rotated-vector negative control.',
  async run(context) {
    const configuration = readTEIConfiguration(context.input.configuration)
    const endpoint = new URL(configuration.url)
    assert.equal(endpoint.hostname, '127.0.0.1'); assert.equal(endpoint.protocol, 'http:')
    assert.equal(configuration.secret, undefined, 'Only the explicitly isolated anonymous local peer is used')
    assert.ok(context.input.deployment && typeof context.input.deployment === 'object', 'Retain the original pinned deployment receipt')
    await context.evidence.json('deployment', context.input.deployment)
    await context.evidence.json('corpus', recallQualityCorpus)
    await context.evidence.json('queries', recallQualityQueries)
    await context.evidence.json('criteria', recallQualityCriteria)
    const symbolic = ['index.inspect', 'index.page', 'index.update', 'index.search', 'vectors-embedding']
    const destination = (name: string) => name.replace(/^index\./, 'retained-index.').replace(/^vectors-embedding$/, 'tei-embedding')
    const permissions = symbolic.map(destination)
    const connections = (names: string[]) => Object.fromEntries(names.map(name => [name, destination(name)]))
    const declaration = join(context.workspace, 'assembly.yaml')
    await writeFile(declaration, stringify({packages: {"berry/retained-index": {version: "2"}, "berry/tei": {version: "1", config: configuration}}, entry: null, permissions,
      limits: {calls: 96, steps: 320, concurrency: 2, timeout: 600000}}))
    const bytes = await buildAssembly(declaration), requests: Json[] = [], observations: Observations = {queries: []}
    let storage = new MemoryStore()
    const send: typeof fetch = async (url, options) => {
      const started = performance.now()
      const record = {url: String(url), ...(options?.body ? {body: JSON.parse(String(options.body)) as Json} : {}), elapsedMs: 0, status: null as number | null}
      requests.push(record)
      try {const response = await fetch(url, options); record.status = response.status; return response}
      finally {record.elapsedMs = performance.now() - started}
    }
    const inferenceCount = () => requests.filter(row => (row as {url: string}).url.endsWith('/v1/embeddings')).length
    const open = async () => {
      const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), undefined, undefined, undefined, context.log).open()
      return {host, ...await openAssembly(storage, bytes, host, {}, send, host.code, undefined, undefined, undefined, context.log)}
    }
    let owner = await open()
    context.defer('machine', async () => {await owner.host.close(); await owner.machine.close()})
    context.collect('history', async () => context.evidence.save('history.bundle', await owner.machine.export(), 'application/json'))
    context.collect('observations', async () => context.evidence.json('observations', observations))
    context.collect('transport', async () => context.evidence.json('transport', requests))
    const run = async (root: string, entry: string, input: Json): Promise<Run> => {
      const id = await owner.machine.invoke(root, entry, input, {calls: 96, steps: 320, concurrency: 2, deadline: Math.min(context.deadline, Date.now() + 600000)})
      return {id, outcome: await owner.machine.run(id, context.signal)}
    }
    const calls = (root: string) => owner.machine.executions.filter(view => view.rootId === root).flatMap(view => view.calls)
    const entry = async (name: string, operation: string) => owner.machine.prepare(buildComposition([{path: name + '.md',
      content: `---\nname: ${name}\ndescription: Explicit controlled retrieval operation\nlanguage: javascript\ntools: [${operation}]\n---\nexport default (input, tools) => tools[${JSON.stringify(operation)}](input)`}], name, [], [operation]), [destination(operation)], connections([operation]))
    const edit = await entry('edit', 'index.update'), search = await entry('search', 'index.search')
    observations.initial = await run(edit, 'edit', {version: 0, upsert: recallQualityCorpus.map(passage => ({passage}))})
    assert.equal(observations.initial.outcome.status, 'completed', JSON.stringify(observations.initial))
    const prepare = async (path: string, grants: string[]) => owner.machine.prepare(await buildFile(fileURLToPath(new URL(path, import.meta.url)), symbolic), grants.map(destination), connections(grants))
    const lexical = await prepare('../../bundles/recall/package.yaml', ['index.inspect', 'index.search'])
    const semantic = await prepare('../../bundles/recall/semantic/package.yaml', ['index.inspect', 'index.search', 'vectors-embedding'])
    const indexing = await prepare('../../bundles/recall/indexing/package.yaml', ['index.inspect', 'index.page', 'index.update', 'vectors-embedding'])
    const descriptor = owner.assembly.catalog.resolve({provider: 'tei', id: configuration.model.id}, {operation: 'embedding'}).resource.descriptor
    await context.evidence.json('descriptor', descriptor)
    const space = descriptor.embedding
    observations.indexed = await run(indexing, 'index_semantic', {space: space.space, dimensions: space.dimensions, normalization: space.normalization})
    assert.equal(observations.indexed.outcome.status, 'completed', JSON.stringify(observations.indexed))
    const publications = calls(observations.indexed.id).filter(call => call.target?.id === 'retained-index.update')
    observations.originalUpdates = (await Promise.all(publications.map(async call => await owner.machine.value(call.args!) as CorpusUpdate))).flatMap(update => update.upsert ?? [])
    assert.equal(observations.originalUpdates.length, recallQualityCorpus.length)
    observations.unchanged = await run(indexing, 'index_semantic', {space: space.space, dimensions: space.dimensions, normalization: space.normalization})
    assert.equal(observations.unchanged.outcome.status, 'completed')
    assert.equal(inferenceCount(), recallQualityCorpus.length, 'Unchanged live indexing has no model dispatch')
    for (const item of recallQualityQueries) {
      context.signal.throwIfAborted()
      const answer = await run(semantic, 'recall_semantic', {query: item.query, limit: recallQualityCriteria.topK})
      assert.equal(answer.outcome.status, 'completed', JSON.stringify(answer))
      const searched = calls(answer.id).find(call => call.target?.id === 'retained-index.search')!
      const query = await owner.machine.value(searched.args!) as RetrievalQuery
      const words = await run(lexical, 'recall', {query: item.query, limit: recallQualityCriteria.topK})
      observations.queries.push({id: item.id, semantic: answer, lexical: words, query})
    }
    observations.beforeRestart = inferenceCount()
    const records = await Array.fromAsync(storage.read()); await owner.host.close(); await owner.machine.close()
    storage = new MemoryStore(records); owner = await open()
    observations.afterRestart = inferenceCount()
    observations.restored = observations.queries.every(row => isDeepStrictEqual(owner.machine.inspect(row.semantic.id).outcome, row.semantic.outcome))
    // Reuse already completed original document/query vectors; this negative
    // control never repeats inference or pretends modified vectors are genuine.
    const original = observations.originalUpdates, selected = observations.indexed.outcome.content as CorpusView
    const rotated = original.map((item, index) => ({passage: item.passage, vector: original[(index + 1) % original.length]!.vector!}))
    observations.shuffled = await run(edit, 'edit', {upsert: rotated, version: selected.version})
    assert.equal(observations.shuffled.outcome.status, 'completed', JSON.stringify(observations.shuffled))
    const changed = observations.shuffled.outcome.content as CorpusView
    for (const row of observations.queries) row.shuffled = await run(search, 'search', {...row.query, version: changed.version})
    observations.restoredSelection = await run(edit, 'edit', {upsert: original, version: changed.version})
    observations.finalRequests = inferenceCount()
    observations.usage = await owner.assembly.usage.read()
  },
  graders: [trajectoryGrader(), {id: 'multilingual-relevance', version: '2', required: true, async assess(evidence, signal) {
    const observations = await evidence.json<Observations>('observations')
    const corpus = await evidence.json<typeof recallQualityCorpus>('corpus'), queries = await evidence.json<typeof recallQualityQueries>('queries')
    assert.ok(isDeepStrictEqual(corpus, recallQualityCorpus) && isDeepStrictEqual(queries, recallQualityQueries), 'The original preregistered fixture must remain exact')
    const history = await History.open(await BundleStore.open(evidence.stream('history.bundle'), undefined, signal), () => {throw new Error('Expected original History')})
    let topOne = 0, topThree = 0, lexicalOne = 0, shuffledOne = 0, checkedSources = 0, related = 0
    let sourceProof = true, unrelatedPreserved = true
    try {
      assert.equal(observations.queries.length, queries.length)
      for (const query of queries) {
        const row = observations.queries.find(row => row.id === query.id)!, result = row.semantic.outcome.content as RetrievalResult
        const shuffled = row.shuffled!.outcome.content as RetrievalResult, lexical = row.lexical.outcome.content as RetrievalResult
        const expected = new Set<string>(query.relevant)
        for (const answer of [row.semantic, row.shuffled!, row.lexical]) {
          sourceProof &&= answer.outcome.status === 'completed'
          const value = answer.outcome.content as RetrievalResult
          for (const hit of value.hits) {
            const original = corpus.find(passage => passage.id === hit.id)
            sourceProof &&= !!original && hit.source === address(original) && hit.contentHash === address(original.text) && hit.text === original.text && hit.startByte === 0
              && hit.endByte === Buffer.byteLength(original.text) && address(await history.value(hit.source)) === address(original)
            checkedSources++
          }
        }
        if (expected.size) {
          related++; topOne += Number(expected.has(result.hits[0]?.id ?? ''))
          topThree += Number(result.hits.some(hit => expected.has(hit.id)))
          lexicalOne += Number(expected.has(lexical.hits[0]?.id ?? ''))
          shuffledOne += Number(expected.has(shuffled.hits[0]?.id ?? ''))
        } else unrelatedPreserved &&= result.coverage === 'explicit-corpus' && result.mode === 'semantic'
          && result.hits.length === recallQualityCriteria.topK && result.hits.every(hit => Number.isFinite(hit.score))
      }
    } finally {await history.close()}
    const expectedInferences = corpus.length + queries.length
    const restored = observations.beforeRestart === expectedInferences && observations.afterRestart === expectedInferences
      && observations.finalRequests === expectedInferences && observations.restored === true
      && observations.unchanged?.outcome.status === 'completed'
      && (observations.unchanged.outcome.content as CorpusView).root === (observations.indexed!.outcome.content as CorpusView).root
    const passed = sourceProof && unrelatedPreserved && restored && related === 8
      && topOne / related >= recallQualityCriteria.minimumTopOne && topThree / related >= recallQualityCriteria.minimumTopThree
      && shuffledOne / related <= recallQualityCriteria.maximumShuffledTopOne
      && observations.restoredSelection?.outcome.status === 'completed'
    return {status: passed ? 'pass' : 'fail', metrics: {related, topOne: topOne / related, topThree: topThree / related,
      lexicalTopOne: lexicalOne / related, shuffledTopOne: shuffledOne / related, checkedSources, inferences: observations.finalRequests ?? -1},
      explanation: 'Fixed bilingual/cross-language labels require 75% top-one and 100% top-three retrieval on eight authored questions, exact original UTF-8 source proofs, unchanged inference count on restart and degraded ranking under rotated document vectors. Two unrelated questions retain ranked candidates; cosine is not calibrated confidence and this profile does not detect absence. This small workload is not a general relevance benchmark.',
      evidence: ['corpus', 'queries', 'criteria', 'descriptor', 'deployment', 'observations', 'transport', 'history.bundle']}
  }}],
})
