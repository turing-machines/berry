import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {stringify} from 'yaml'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {buildFile} from '../composition/build.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import type {Json} from '../machine/memory/value.ts'
import type {CorpusView, RetrievalResult} from '../machine/retrieval.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import {teiConfiguration, teiInfo} from './fixtures/embeddings.ts'

test('configured Recall composes retained retrieval and TEI through Control, supports two consumers and restores without inference', {timeout: 60000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-recall-composition-')), declaration = join(directory, 'assembly.yaml')
  const symbolic = ['index.inspect', 'index.page', 'index.update', 'index.search', 'vectors-embedding']
  const destination = (name: string) => name.replace(/^index\./, 'retained-index.').replace(/^vectors-embedding$/, 'tei-embedding')
  const permissions = symbolic.map(destination)
  const connections = (names: string[]) => Object.fromEntries(names.map(name => [name, destination(name)]))
  // The provider permits larger inputs than retrieval, so it cannot mask a
  // missing preflight by refusing the query before transport itself.
  const configuration = {...teiConfiguration, model: {...teiConfiguration.model, max_input_bytes: 65536}}
  await writeFile(declaration, stringify({packages: {"berry/retained-index": {version: "2"}, "berry/tei": {version: "1", config: configuration}}, entry: null, permissions,
    limits: {calls: 32, steps: 96, concurrency: 2, timeout: 20000}}))
  const bytes = await buildAssembly(declaration), requests: {input: string[]}[] = []
  let fail = false, duringInference: (() => Promise<void>) | undefined
  const send: typeof fetch = async (url, options) => {
    if (String(url).endsWith('/info')) return Response.json(teiInfo)
    const body = JSON.parse(options!.body as string) as {input: string[]}; requests.push(body)
    if (fail) throw new Error('Controlled connection loss after submission')
    if (duringInference) {const edit = duringInference; duringInference = undefined; await edit()}
    return Response.json({object: 'list', model: teiInfo.served_model_name, data: body.input.map((text, index) => ({object: 'embedding', index,
      embedding: text.includes('invoice') ? [0, 1] : [1, 0]})), usage: {prompt_tokens: 7, total_tokens: 7}})
  }
  let storage = new MemoryStore()
  const open = async () => {
    const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
    return {host, ...await openAssembly(storage, bytes, host, {}, send, host.code)}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close(); await rm(directory, {recursive: true, force: true})})
  const reopen = async () => {
    const records = await Array.fromAsync(storage.read()); await owner.host.close(); await owner.machine.close()
    storage = new MemoryStore(records); owner = await open()
  }
  const library = await buildFile(fileURLToPath(new URL('../bundles/recall/package.yaml', import.meta.url)), symbolic)
  const semanticLibrary = await buildFile(fileURLToPath(new URL('../bundles/recall/semantic/package.yaml', import.meta.url)), symbolic)
  const indexingLibrary = await buildFile(fileURLToPath(new URL('../bundles/recall/indexing/package.yaml', import.meta.url)), symbolic)
  const indexingGrants = ['index.inspect', 'index.page', 'index.update', 'vectors-embedding']
  const root = await owner.machine.prepare(indexingLibrary, indexingGrants.map(destination), connections(indexingGrants))
  const edit = buildComposition([{path: 'edit.md', content: '---\nname: edit\ndescription: Update explicit test passages\nlanguage: javascript\ntools: [index.update]\n---\nexport default (input, tools) => tools["index.update"](input)'}], 'edit', [], ['index.update'])
  const editRoot = await owner.machine.prepare(edit, ['retained-index.update'], connections(['index.update']))
  const run = async (preparation: string, entry: string, input: Json) => {
    const execution = await owner.machine.invoke(preparation, entry, input, {calls: 32, steps: 96, concurrency: 2, deadline: Date.now() + 20000})
    return {id: execution, outcome: await owner.machine.run(execution)}
  }
  const passages = [{id: 'release', text: 'The release password is cranberry.'}, {id: 'invoice', text: 'The invoice code is sapphire.'}]
  const initial = await run(editRoot, 'edit', {version: 0, upsert: passages.map(passage => ({passage}))})
  assert.equal(initial.outcome.status, 'completed', JSON.stringify(initial))
  assert.equal(requests.length, 0)
  const embedding = owner.assembly.catalog.resolve({provider: 'tei', id: teiConfiguration.model.id}, {operation: 'embedding'}).resource.descriptor.embedding
  const indexed = await run(root, 'index_semantic', {space: embedding.space, dimensions: embedding.dimensions, normalization: embedding.normalization})
  assert.equal(indexed.outcome.status, 'completed', JSON.stringify(indexed))
  assert.equal(requests.length, 2)
  assert.deepEqual(requests.map(request => request.input), passages.map(passage => ['document: ' + passage.text]))
  let selected = indexed.outcome.content as CorpusView
  const executions: string[] = [], preparations: string[] = []
  for (const [name, operation] of [['assistant', 'recall'], ['researcher', 'recall_semantic']] as const) {
    const agent = packageBundle(buildComposition([{path: name + '.md', content:
      `---\nname: ${name}\ndescription: Reuse the Recall library\nlanguage: javascript\ntools: [find_note]\n---\nexport default (input, tools) => tools.find_note(input)`}], name, [], [],
      [{name: 'find_note', bundle: operation === 'recall' ? library : semanticLibrary, export: operation}]), {name: 'test/' + name, version: '1'}, {[name]: {title: name, description: 'Controlled Recall consumer', entry: name}})
    const grants = ['index.inspect', 'index.search', ...(operation === 'recall_semantic' ? ['vectors-embedding'] : [])]
    const prepared = await owner.machine.prepare(agent, grants.map(destination), connections(grants)); preparations.push(prepared)
    const completed = await run(prepared, name, {query: 'release', limit: 1}); executions.push(completed.id)
    assert.equal(completed.outcome.status, 'completed', JSON.stringify(completed))
    const result = completed.outcome.content as RetrievalResult
    assert.equal(result.hits[0]!.text, passages[0]!.text)
    assert.equal(result.corpus.root, selected.root)
    assert.equal(result.coverage, 'explicit-corpus')
    assert.equal(result.mode, operation === 'recall' ? 'lexical' : 'semantic')
  }
  assert.equal(requests.length, 3)
  assert.equal((await owner.assembly.usage.read() as {completed: number}).completed, 3)
  const embeddingCalls = (root: string) => owner.machine.executions.filter(view => view.rootId === root)
    .flatMap(view => view.calls).filter(call => call.target?.id === 'tei-embedding')
  assert.equal(embeddingCalls(executions[1]!).length, 1)
  for (const query of ['\ud800', 'a'.repeat(8193), '🫐'.repeat(2049)]) {
    const rejected = await run(preparations[1]!, 'researcher', {query})
    assert.notEqual(rejected.outcome.status, 'completed')
    assert.equal(embeddingCalls(rejected.id).length, 0, 'Preflight must precede even model-call admission')
    assert.equal(requests.length, 3, 'Invalid retrieval input is refused before any query embedding')
  }
  const outcomes = await Promise.all(executions.map(id => owner.machine.outcome(owner.machine.inspect(id).outcome!)))
  await reopen()
  assert.equal(requests.length, 3, 'Restoration does not recompute document embeddings')
  assert.deepEqual(await Promise.all(executions.map(id => owner.machine.outcome(owner.machine.inspect(id).outcome!))), outcomes)
  assert.equal((await run(preparations[0]!, 'assistant', {query: 'invoice'})).outcome.status, 'completed')
  assert.equal(requests.length, 3)
  await assert.rejects(owner.machine.prepare(indexingLibrary, ['retained-index.inspect', 'retained-index.page', 'tei-embedding'], connections(indexingGrants)), /not granted/)
  const selection = {space: embedding.space, dimensions: embedding.dimensions, normalization: embedding.normalization}
  const unchanged = await run(root, 'index_semantic', selection)
  assert.equal(unchanged.outcome.status, 'completed')
  assert.deepEqual(unchanged.outcome.content, selected, 'A read-only indexing pass retains the exact selection')
  assert.equal(requests.length, 3, 'Unchanged indexing performs zero inference')
  assert.equal(embeddingCalls(unchanged.id).length, 0)
  const wrongSpace = await run(root, 'index_semantic', {...selection, space: embedding.space + ':wrong'})
  assert.notEqual(wrongSpace.outcome.status, 'completed')
  assert.equal(embeddingCalls(wrongSpace.id).length, 0, 'Space mismatch refuses before model-call admission')
  assert.equal(requests.length, 3)
  const revised = {...passages[1]!, text: 'The invoice code is amber.'}
  const changed = await run(editRoot, 'edit', {version: selected.version, upsert: [{passage: revised}]})
  assert.equal(changed.outcome.status, 'completed')
  selected = changed.outcome.content as CorpusView
  assert.equal(selected.indexed, 1); assert.equal(selected.missing, 1)
  const incomplete = await run(preparations[1]!, 'researcher', {query: 'invoice'})
  assert.notEqual(incomplete.outcome.status, 'completed')
  assert.equal(embeddingCalls(incomplete.id).length, 0, 'Incomplete corpus refuses before query inference')
  const incremental = await run(root, 'index_semantic', selection)
  assert.equal(incremental.outcome.status, 'completed', JSON.stringify(incremental))
  selected = incremental.outcome.content as CorpusView
  assert.equal(selected.missing, 0); assert.equal(selected.indexed, 2)
  assert.equal(requests.length, 4, 'Only the changed passage is reembedded')
  assert.deepEqual(requests[3]!.input, ['document: ' + revised.text])
  assert.equal(embeddingCalls(incremental.id).length, 1)

  const next = {...revised, text: 'The invoice code is emerald.'}
  const pending = await run(editRoot, 'edit', {version: selected.version, upsert: [{passage: next}]})
  assert.equal(pending.outcome.status, 'completed'); selected = pending.outcome.content as CorpusView
  const competing = {...revised, text: 'The invoice code is ruby.'}
  duringInference = async () => {
    const result = await run(editRoot, 'edit', {version: selected.version, upsert: [{passage: competing}]})
    assert.equal(result.outcome.status, 'completed', JSON.stringify(result)); selected = result.outcome.content as CorpusView
  }
  const conflict = await run(root, 'index_semantic', selection)
  assert.notEqual(conflict.outcome.status, 'completed')
  assert.equal(requests.length, 5, 'A concurrent source edit never retries the already completed derivation')
  assert.equal(embeddingCalls(conflict.id).length, 1)
  const conflictUpdates = owner.machine.executions.filter(view => view.rootId === conflict.id)
    .flatMap(view => view.calls).filter(call => call.target?.id === 'retained-index.update')
  assert.equal(conflictUpdates.length, 1, 'The stale conditional update is attempted once')
  assert.match(JSON.stringify(await owner.machine.outcome(conflictUpdates[0]!.outcome!)), /Corpus version conflict/, 'The refusal must be the actual compared-version conflict')
  const afterConflict = await run(preparations[0]!, 'assistant', {query: 'ruby'})
  assert.equal(afterConflict.outcome.status, 'completed')
  assert.equal((afterConflict.outcome.content as RetrievalResult).hits[0]!.text, competing.text)
  assert.equal((afterConflict.outcome.content as RetrievalResult).corpus.root, selected.root)
  assert.equal(selected.missing, 1)
  const repaired = await run(root, 'index_semantic', selection)
  assert.equal(repaired.outcome.status, 'completed'); selected = repaired.outcome.content as CorpusView
  assert.equal(requests.length, 6)
  const beforeLoss = await run(editRoot, 'edit', {version: selected.version,
    upsert: [{passage: {...competing, text: 'The invoice code is opal.'}}]})
  assert.equal(beforeLoss.outcome.status, 'completed'); selected = beforeLoss.outcome.content as CorpusView
  fail = true
  const lost = await run(root, 'index_semantic', {space: embedding.space, dimensions: embedding.dimensions, normalization: embedding.normalization})
  assert.notEqual(lost.outcome.status, 'completed')
  assert.equal(requests.length, 7, 'No later document or corpus update is dispatched after loss')
  await reopen()
  assert.equal(requests.length, 7)
  assert.equal((await owner.assembly.usage.read() as {outstanding: number}).outstanding, 1)
  const afterLoss = await run(preparations[0]!, 'assistant', {query: 'release'})
  assert.equal((afterLoss.outcome.content as RetrievalResult).corpus.root, selected.root)
  assert.ok(owner.machine.targets.find(target => target.id === 'retained-index.search'))
  const management = owner.host.channels(owner.machine).find(channel => channel.name === 'components')!
  const record = (await management.read(AbortSignal.timeout(10000)) as ComponentSnapshot).selections.find(record => record.id === 'retained-index')!
  assert.equal(record.selection!.package.presentation!.name, 'Berry Retained Index')
  await management.send({id: record.id, version: record.version, selection: null}, AbortSignal.timeout(10000))
  await reopen()
  // Exact historical Targets remain discoverable as unavailable; removal must
  // withdraw executable access, not erase their accepted identities.
  for (const root of preparations) {
    const retained = owner.machine.installations.find(item => item.root === root)!
    assert.equal(retained.available, true, 'Missing finite capabilities warn without invalidating accepted agent code')
    assert.match(retained.reason!, /Unavailable resources:.*retained-index\./)
  }
  assert.notEqual((await run(preparations[0]!, 'assistant', {query: 'release'})).outcome.status, 'completed')
  assert.deepEqual(await Promise.all(executions.map(id => owner.machine.outcome(owner.machine.inspect(id).outcome!))), outcomes)
  assert.equal(requests.length, 7)
})

test('indexing pages all 96 originals and derives only one changed final passage', {timeout: 120000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-recall-paging-')), declaration = join(directory, 'assembly.yaml')
  const symbols = ['index.inspect', 'index.page', 'index.update', 'index.search', 'vectors-embedding']
  const connections = Object.fromEntries(symbols.map(name => [name, name.replace(/^index\./, 'retained-index.').replace('vectors-embedding', 'tei-embedding')]))
  const permissions = Object.values(connections)
  await writeFile(declaration, stringify({packages: {"berry/retained-index": {version: "2"}, "berry/tei": {version: "1", config: teiConfiguration}}, entry: null, permissions,
    limits: {calls: 320, steps: 1000, concurrency: 2, timeout: 60000}}))
  const requests: string[] = [], bytes = await buildAssembly(declaration)
  const send: typeof fetch = async (url, options) => {
    if (String(url).endsWith('/info')) return Response.json(teiInfo)
    const body = JSON.parse(options!.body as string) as {input: string[]}; requests.push(...body.input)
    return Response.json({object: 'list', model: teiInfo.served_model_name,
      data: body.input.map((_, index) => ({object: 'embedding', index, embedding: [1, 0]})), usage: {prompt_tokens: 7, total_tokens: 7}})
  }
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
  const {machine, assembly} = await openAssembly(new MemoryStore(), bytes, host, {}, send, host.code)
  t.after(async () => {await host.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  const run = async (root: string, entry: string, input: Json) => {
    const id = await machine.invoke(root, entry, input, {calls: 320, steps: 1000, concurrency: 2, deadline: Date.now() + 60000})
    return {id, outcome: await machine.run(id)}
  }
  const edit = buildComposition([{path: 'edit.md', content: '---\nname: edit\ndescription: Update an explicit bounded passage set\nlanguage: javascript\ntools: [index.update]\n---\nexport default (input, tools) => tools["index.update"](input)'}], 'edit', [], ['index.update'])
  const editRoot = await machine.prepare(edit, ['retained-index.update'], {'index.update': 'retained-index.update'})
  const passages = Array.from({length: 96}, (_, index) => ({id: 'note-' + index, text: 'Original passage ' + index + ' with its exact marker mark' + index + '.'}))
  const first = await run(editRoot, 'edit', {version: 0, upsert: passages.slice(0, 64).map(passage => ({passage}))})
  assert.equal(first.outcome.status, 'completed', JSON.stringify(first))
  const second = await run(editRoot, 'edit', {version: (first.outcome.content as CorpusView).version, upsert: passages.slice(64).map(passage => ({passage}))})
  assert.equal(second.outcome.status, 'completed', JSON.stringify(second))
  const library = await buildFile(fileURLToPath(new URL('../bundles/recall/indexing/package.yaml', import.meta.url)), permissions)
  const root = await machine.prepare(library, ['retained-index.inspect', 'retained-index.page', 'retained-index.update', 'tei-embedding'], Object.fromEntries(Object.entries(connections).filter(([name]) => name !== 'index.search')))
  const embedding = assembly.catalog.resolve({provider: 'tei', id: teiConfiguration.model.id}, {operation: 'embedding'}).resource.descriptor.embedding
  const selection = {space: embedding.space, dimensions: embedding.dimensions, normalization: embedding.normalization}
  const indexed = await run(root, 'index_semantic', selection)
  assert.equal(indexed.outcome.status, 'completed', JSON.stringify(indexed))
  assert.equal((indexed.outcome.content as CorpusView).indexed, 96)
  assert.deepEqual(requests, passages.map(passage => 'document: ' + passage.text))
  const pages = machine.executions.filter(view => view.rootId === indexed.id).flatMap(view => view.calls).filter(call => call.target?.id === 'retained-index.page')
  assert.ok(pages.length >= 6, 'The composition visits every bounded page, not only the first update-sized batch')
  const lexical = await buildFile(fileURLToPath(new URL('../bundles/recall/package.yaml', import.meta.url)), permissions)
  const consumer = await machine.prepare(lexical, ['retained-index.inspect', 'retained-index.search'], {'index.inspect': 'retained-index.inspect', 'index.search': 'retained-index.search'})
  const found = await run(consumer, 'recall', {query: 'mark95', limit: 1})
  assert.equal(found.outcome.status, 'completed')
  assert.equal((found.outcome.content as RetrievalResult).hits[0]!.text, passages[95]!.text)
  const revised = {...passages[95]!, text: 'Only the final source changed; its new exact marker is after95.'}
  const editLast = await run(editRoot, 'edit', {version: (indexed.outcome.content as CorpusView).version, upsert: [{passage: revised}]})
  assert.equal(editLast.outcome.status, 'completed')
  const incremental = await run(root, 'index_semantic', selection)
  assert.equal(incremental.outcome.status, 'completed', JSON.stringify(incremental))
  assert.equal((incremental.outcome.content as CorpusView).indexed, 96)
  assert.equal(requests.length, 97); assert.equal(requests[96], 'document: ' + revised.text)
})
