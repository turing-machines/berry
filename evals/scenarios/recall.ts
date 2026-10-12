import {writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {BundleStore} from '../../adapters/stores/bundle.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {HostComponents} from '../../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../../composition/assembly.ts'
import {buildFile} from '../../composition/build.ts'
import {buildComposition} from '../../native/build.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import type {Outcome} from '../../machine/control/call.ts'
import type {CorpusView, RetrievalResult} from '../../machine/retrieval.ts'
import {teiConfiguration, teiInfo} from '../../tests/fixtures/embeddings.ts'

export default scenario({id: 'recall', version: '2', boundary: 'contract', modelMode: 'controlled', timeoutMs: 120000, evidenceBytes: 33554432,
  description: 'Native Recall over a configured retained corpus and independently admitted finite embeddings: original passages, restart and uncertain derivation. Synthetic model vectors establish mechanics only.',
  async run(context) {
    const symbolic = ['index.inspect', 'index.page', 'index.update', 'index.search', 'vectors-embedding']
    const destination = (name: string) => name.replace(/^index\./, 'retained-index.').replace(/^vectors-embedding$/, 'tei-embedding')
    const permissions = symbolic.map(destination)
    const connections = (names: string[]) => Object.fromEntries(names.map(name => [name, destination(name)]))
    const declaration = join(context.workspace, 'assembly.yaml')
    await writeFile(declaration, stringify({packages: {"berry/retained-index": {version: "2"}, "berry/tei": {version: "1", config: teiConfiguration}}, entry: null, permissions,
      limits: {calls: 32, steps: 96, concurrency: 2, timeout: 15000}}))
    const bytes = await buildAssembly(declaration), requests: Json[] = [], observations: Record<string, Json> = {}
    let lost = false, storage = new MemoryStore()
    const send: typeof fetch = async (url, options) => {
      if (String(url).endsWith('/info')) return Response.json(teiInfo)
      const request = JSON.parse(options!.body as string) as {input: string[]}; requests.push(request)
      if (lost) throw new Error('Controlled loss after embedding submission')
      return Response.json({object: 'list', model: teiInfo.served_model_name, data: request.input.map((text, index) => ({object: 'embedding', index,
        embedding: text.includes('receipt') ? [0, 1] : [1, 0]})), usage: {prompt_tokens: 7, total_tokens: 7}})
    }
    const open = async () => {
      const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), undefined, undefined, undefined, context.log).open()
      return {host, ...await openAssembly(storage, bytes, host, {}, send, host.code, undefined, undefined, undefined, context.log)}
    }
    let owner = await open()
    context.defer('machine', async () => {await owner.host.close(); await owner.machine.close()})
    context.collect('history', async () => context.evidence.save('history.bundle', await owner.machine.export(), 'application/json'))
    context.collect('observations', async () => context.evidence.json('observations', observations))
    context.collect('transport', async () => context.evidence.json('transport', requests))
    const reopen = async () => {
      const records = await Array.fromAsync(storage.read()); await owner.host.close(); await owner.machine.close()
      storage = new MemoryStore(records); owner = await open()
    }
    const run = async (root: string, entry: string, input: Json) => {
      const id = await owner.machine.invoke(root, entry, input, {calls: 32, steps: 96, concurrency: 2, deadline: Date.now() + 15000})
      const outcome = await owner.machine.run(id); return {id, outcome}
    }
    const original = [{id: 'meeting', text: 'The agreed launch day is Friday. 🫐', origin: 'Explicit meeting note'},
      {id: 'receipt', text: 'The receipt number is 482.'}]
    await context.evidence.json('original', original)
    const edit = buildComposition([{path: 'edit.md', content: '---\nname: edit\ndescription: Publish controlled original passages\nlanguage: javascript\ntools: [index.update]\n---\nexport default (input, tools) => tools["index.update"](input)'}], 'edit', [], ['index.update'])
    const editRoot = await owner.machine.prepare(edit, ['retained-index.update'], connections(['index.update']))
    observations.initial = await run(editRoot, 'edit', {version: 0, upsert: original.map(passage => ({passage}))})
    const library = await buildFile(fileURLToPath(new URL('../../bundles/recall/package.yaml', import.meta.url)), symbolic)
    const semanticLibrary = await buildFile(fileURLToPath(new URL('../../bundles/recall/semantic/package.yaml', import.meta.url)), symbolic)
    const indexingLibrary = await buildFile(fileURLToPath(new URL('../../bundles/recall/indexing/package.yaml', import.meta.url)), symbolic)
    const prepare = (bytes: Uint8Array, names: string[]) => owner.machine.prepare(bytes, names.map(destination), connections(names))
    const root = await prepare(library, ['index.inspect', 'index.search'])
    const semantic = await prepare(semanticLibrary, ['index.inspect', 'index.search', 'vectors-embedding'])
    const indexing = await prepare(indexingLibrary, ['index.inspect', 'index.page', 'index.update', 'vectors-embedding'])
    const descriptor = owner.assembly.catalog.resolve({provider: 'tei', id: teiConfiguration.model.id}, {operation: 'embedding'}).resource.descriptor
    const space = descriptor.embedding, selection = {space: space.space, dimensions: space.dimensions, normalization: space.normalization}
    await context.evidence.json('selection', {root, semantic, indexing, descriptor})
    const indexed = await run(indexing, 'index_semantic', selection)
    observations.indexed = indexed
    observations.unchanged = await run(indexing, 'index_semantic', selection)
    observations.wrongSpace = await run(indexing, 'index_semantic', {...selection, space: space.space + ':wrong'})
    observations.beforeQueries = {requests: requests.length}
    observations.semantic = await run(semantic, 'recall_semantic', {query: 'agreed launch day', limit: 1})
    observations.lexical = await run(root, 'recall', {query: 'receipt', limit: 1})
    observations.beforeRestart = {requests: requests.length}
    await reopen()
    observations.afterRestart = {requests: requests.length}
    observations.restored = await run(root, 'recall', {query: 'Friday', limit: 1})
    const changed = await run(editRoot, 'edit', {version: (indexed.outcome.content as CorpusView).version,
      upsert: [{passage: {...original[1]!, text: 'The receipt number is 913.'}}]})
    observations.changed = changed
    observations.incomplete = await run(semantic, 'recall_semantic', {query: 'receipt'})
    const incremental = await run(indexing, 'index_semantic', selection)
    observations.incremental = incremental
    observations.beforeLoss = await run(editRoot, 'edit', {version: (incremental.outcome.content as CorpusView).version,
      upsert: [{passage: {...original[1]!, text: 'The receipt number is 275.'}}]})
    observations.beforeLossRequests = {requests: requests.length}
    lost = true
    observations.lost = await run(indexing, 'index_semantic', selection)
    await reopen()
    observations.afterLoss = await run(root, 'recall', {query: 'Friday', limit: 1})
    observations.final = {requests: requests.length, usage: await owner.assembly.usage.read()}
  },
  graders: [trajectoryGrader(), {id: 'source-and-recovery', version: '2', required: true, async assess(evidence, signal) {
    const original = await evidence.json<{id: string; text: string; origin?: string}[]>('original')
    const observations = await evidence.json<Record<string, {id: string; outcome: Outcome}>>('observations')
    const transport = await evidence.json<{input: string[]}[]>('transport')
    const history = await History.open(await BundleStore.open(evidence.stream('history.bundle'), undefined, signal), () => {throw new Error('Expected retained machine')})
    let passed = true
    try {
      const selected = observations.indexed!.outcome.content as CorpusView
      const beforeLoss = observations.beforeLoss!.outcome.content as CorpusView
      passed = observations.initial!.outcome.status === 'completed' && observations.indexed!.outcome.status === 'completed'
      for (const name of ['semantic', 'lexical', 'restored', 'afterLoss']) {
        const outcome = observations[name]!.outcome, result = outcome.content as RetrievalResult, expected = original[name === 'lexical' ? 1 : 0]!
        passed &&= outcome.status === 'completed' && result.coverage === 'explicit-corpus' && result.corpus.root === (name === 'afterLoss' ? beforeLoss.root : selected.root)
          && result.hits.length === 1 && result.hits[0]!.source === address(expected)
          && result.hits[0]!.contentHash === address(expected.text) && result.hits[0]!.text === expected.text && result.hits[0]!.endByte === Buffer.byteLength(expected.text)
          && address(await history.value(result.hits[0]!.source)) === address(expected)
      }
      const raw = observations as unknown as Record<string, {requests: number}>
      passed &&= raw.beforeQueries!.requests === 2 && raw.beforeRestart!.requests === 3 && raw.afterRestart!.requests === 3
        && raw.beforeLossRequests!.requests === 4 && raw.final!.requests === 5
        && observations.unchanged!.outcome.status === 'completed' && (observations.unchanged!.outcome.content as CorpusView).root === selected.root
        && observations.wrongSpace!.outcome.status !== 'completed' && observations.incomplete!.outcome.status !== 'completed'
        && observations.changed!.outcome.status === 'completed' && (observations.changed!.outcome.content as CorpusView).missing === 1
        && observations.incremental!.outcome.status === 'completed' && (observations.incremental!.outcome.content as CorpusView).missing === 0
        && observations.lost!.outcome.status !== 'completed' && transport.length === 5
        && transport[3]!.input[0] === 'document: The receipt number is 913.'
        && transport[4]!.input[0] === 'document: The receipt number is 275.'
        && transport[0]!.input[0] === 'document: ' + original[0]!.text
        && transport[1]!.input[0] === 'document: ' + original[1]!.text
        && transport[2]!.input[0] === 'query: agreed launch day'
      const total = (await new State(history).get('model-usage', 'total')).value as {outstanding: number}
      passed &&= total.outstanding === 1
    } finally {await history.close()}
    return {status: passed ? 'pass' : 'fail', explanation: 'Independent retained-source/transport checks require the exact original text and space-bound snapshot, no inference on restoration, zero inference on unchanged reindex and wrong-space refusal, one changed-passage inference, one unknown dispatch and preservation of the last accepted corpus. Synthetic vectors do not qualify real semantic relevance or desktop delivery.',
      evidence: ['original', 'selection', 'observations', 'transport', 'history.bundle']}
  }}],
})
