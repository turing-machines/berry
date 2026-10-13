import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {RetainedIndexResource} from '../components/retained-index/resource.ts'
import {retrievalLimits, type Passage, type CorpusUpdate, type CorpusView, type CorpusPage} from '../machine/retrieval.ts'
import {validateDefinition} from '../machine/control/tool-definition.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {reference} from '../machine/memory/memory.ts'
import type {BindingContext} from '../components/contracts.ts'
import {HostComponents} from '../composition/components.ts'
import {Host} from '../composition/host.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Api} from '../clients/shared/api.ts'
import type {ComponentSnapshot} from '../machine/components.ts'

const signal = () => AbortSignal.timeout(30000)
function access(history: History, state = new State(history)): BindingContext {
  return {machineId: history.machineId, content: {retain: value => history.retain(value), value: ref => history.value(ref),
    admit: bytes => history.admit(bytes), export: root => history.export(root)},
  state: {get: (collection, key) => state.get(collection, key), set: (collection, key, version, value, signal) => state.set(collection, key, version, value, signal),
    keys: (collection, prefix, after, limit) => state.keys(collection, prefix, after, limit)},
  inputs: {async authorize() {throw new Error('Unexpected input authority')}, async accept() {throw new Error('Unexpected input admission')}}}
}
const space = {space: 'controlled-space', dimensions: 2, normalization: 'l2' as const}
const passages: Passage[] = [{id: 'deployment', text: 'The deployment code is amber. Original emoji: 🫐.', origin: 'caller note'},
  {id: 'billing', text: 'The billing code is violet.'}]
const initial = {version: 0, upsert: passages.map((passage, i) => ({passage, vector: i ? [0, 1] : [1, 0]})), space}

test('bounded declared metadata preserves original copies and vectors while retained v2 rejects its new update spelling', async t => {
  const history = await History.open(new MemoryStore(), () => 'metadata-recall'), context = access(history)
  t.after(() => history.close())
  const current = new RetainedIndexResource('index', context, 'notes'), old = new RetainedIndexResource('index', context, 'notes', undefined, false)
  const input = {version: 0, space, upsert: Array.from({length: 16}, (_, i) => ({passage: {id: 'passage-' + i, text: 'Original strawberry passage ' + i,
    metadata: {label: 'x'.repeat(4000), source: {history: {execution: 'claimed-instance'}}}}, vector: [1, 0]}))}
  const legacy = old.bindings.find(binding => binding.id === 'index.update')!
  assert.ok('tool' in legacy)
  assert.equal((await legacy.tool.execute(input, {id: 'legacy', signal: signal()})).isError, true)
  assert.equal((await current.inspect(signal())).passages, 0)
  const first = await current.update(input, signal())
  const selected = await current.page({version: first.version, limit: 64}, signal())
  assert.ok(selected.next !== null)
  const result = await current.search({version: first.version, query: 'strawberry', mode: 'lexical', limit: 16}, signal())
  assert.ok(result.omitted > 0)
  assert.ok(result.hits.reduce((sum, hit) => sum + Buffer.byteLength(hit.text) + Buffer.byteLength(JSON.stringify(hit.metadata)), 0) <= retrievalLimits.resultBytes)
  const changed = await current.update({version: first.version, upsert: [{passage: {...input.upsert[0]!.passage, metadata: {source: 'a changed caller declaration'}}}]}, signal())
  assert.equal(changed.indexed, 16, 'Metadata changes do not invalidate embeddings of unchanged text')
  assert.deepEqual(await history.value(selected.items[0]!.source), selected.items[0]!.passage)
  await assert.rejects(current.update({version: changed.version, upsert: [{passage: {id: 'oversized', text: 'Original', metadata: {label: 'x'.repeat(4097)}}}]}, signal()), /metadata exceeds/)
})

async function original(history: History, context: BindingContext, index: RetainedIndexResource, corpus = 'notes', supplied: readonly Passage[] = passages) {
  const entries = []
  for (const [i, passage] of supplied.entries()) entries.push({source: reference(await history.retain(passage)), vector: i ? [0, 1] : [1, 0]})
  const value = {format: 'berry.retained-index/1', scope: index.identity, space, entries}
  const root = await history.retain(value)
  const state = await context.state.set('retrieval', corpus, 0, reference(root))
  return {root, version: state.version, value}
}

test('paged retrieval retains exact sources and vectors, restores without inference and removes membership without rewriting evidence', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'recall-machine'), context = access(history)
  t.after(() => history.close())
  const index = new RetainedIndexResource('index', context, 'notes')
  for (const binding of index.bindings) {assert.ok('tool' in binding); validateDefinition(binding.tool.definition)}
  assert.deepEqual(index.bindings.map(binding => binding.id).sort(), ['index.inspect', 'index.page', 'index.search', 'index.update'])
  assert.equal((await index.inspect(signal())).root, null)
  const head = await index.update(initial, signal())
  assert.deepEqual({indexed: head.indexed, missing: head.missing, limits: head.limits}, {indexed: 2, missing: 0, limits: retrievalLimits})
  const result = await index.search({version: head.version, mode: 'semantic', query: 'deploy code', space: space.space, vector: [1, 0], limit: 1}, signal())
  assert.equal(result.hits[0]!.text, passages[0]!.text)
  assert.equal(result.hits[0]!.source, address(passages[0]))
  assert.equal(result.hits[0]!.contentHash, address(passages[0]!.text))
  assert.deepEqual(await history.value(result.hits[0]!.source), passages[0])
  assert.equal(result.hits[0]!.endByte, Buffer.byteLength(passages[0]!.text)); assert.equal(result.omitted, 1)
  assert.equal((await index.search({version: head.version, mode: 'lexical', query: 'VIOLET'}, signal())).hits[0]!.id, 'billing')
  await assert.rejects(index.search({version: head.version, mode: 'semantic', query: 'code', space: 'same-shape-different-pipeline', vector: [1, 0]}, signal()), /space differs/)
  await assert.rejects(index.update({version: 0, remove: ['billing']}, signal()), /version conflict/)
  index.close(); await assert.rejects(index.inspect(signal()), /closed/)
  const restoredHistory = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => {throw new Error('Unexpected new machine')})
  t.after(() => restoredHistory.close())
  const restored = new RetainedIndexResource('index', access(restoredHistory), 'notes')
  assert.deepEqual(await restored.inspect(signal()), head)
  assert.deepEqual(await restored.search({version: head.version, mode: 'semantic', query: 'deploy code', space: space.space, vector: [1, 0], limit: 1}, signal()), result)
  const other = new RetainedIndexResource('index', context, 'other')
  assert.notEqual(other.bindings[0]!.version, index.bindings[0]!.version)
  assert.equal((await other.inspect(signal())).passages, 0)
  const cleared = await restored.update({version: head.version, remove: passages.map(p => p.id)}, signal())
  assert.equal(cleared.passages, 0)
  assert.deepEqual(await restoredHistory.value(result.hits[0]!.source), passages[0])
})

test('incremental publication reuses exact vectors, invalidates changed text and refuses partial semantic results or implicit space changes', async t => {
  const history = await History.open(new MemoryStore(), () => 'incremental-recall'), context = access(history)
  t.after(() => history.close())
  const writes: Json[] = []
  const index = new RetainedIndexResource('index', {...context, content: {...context.content, async retain(value) {writes.push(value); return context.content.retain!(value)}}}, 'notes')
  let head = await index.update(initial, signal())
  const originalRoot = await history.value(head.root!) as {entries: {source: {$ref: string}; vector: {$ref: string}}[]}
  writes.length = 0
  const before = history.revision
  assert.deepEqual(await index.update({version: head.version, upsert: [{passage: passages[0]!}]}, signal()), head)
  assert.equal(history.revision, before); assert.equal(writes.length, 0)
  const relabeled = {...passages[0]!, origin: 'Revised source label'}
  head = await index.update({version: head.version, upsert: [{passage: relabeled}]}, signal())
  const relabeledRoot = await history.value(head.root!) as typeof originalRoot
  assert.equal(relabeledRoot.entries[0]!.vector.$ref, originalRoot.entries[0]!.vector.$ref)
  assert.equal(relabeledRoot.entries[1]!.source.$ref, originalRoot.entries[1]!.source.$ref)
  assert.equal(writes.length, 2, 'Only changed source and selected snapshot are retained')
  const changed = {...relabeled, text: 'The deployment code changed to gold.'}
  head = await index.update({version: head.version, upsert: [{passage: changed}]}, signal())
  assert.equal(head.indexed, 1); assert.equal(head.missing, 1)
  await assert.rejects(index.search({version: head.version, mode: 'semantic', query: 'code', space: space.space, vector: [1, 0]}, signal()), /incomplete/)
  assert.equal((await index.search({version: head.version, mode: 'lexical', query: 'gold'}, signal())).hits[0]!.text, changed.text)
  const page = await index.page({version: head.version}, signal())
  assert.deepEqual(page.items.map(p => p.indexed), [false, true]); assert.ok(page.items.every(p => !('vector' in p)))
  head = await index.update({version: head.version, upsert: [{passage: changed, vector: [1, 0]}]}, signal())
  assert.equal(head.missing, 0)
  const nextSpace = {...space, space: 'new-pipeline'}
  await assert.rejects(index.update({version: head.version, space: nextSpace}, signal()), /resetSpace:true/)
  head = await index.update({version: head.version, space: nextSpace, resetSpace: true}, signal())
  assert.equal(head.indexed, 0); assert.equal(head.passages, 2)
  await assert.rejects(index.update({version: head.version, space: null}, signal()), /resetSpace:true/)
  head = await index.update({version: head.version, space: null, resetSpace: true}, signal())
  assert.equal(head.space, null)
})

test('input and resulting corpus bounds fail before retention; original Unicode, page limits and corrupt evidence are not shortened or hidden', async t => {
  const history = await History.open(new MemoryStore(), () => 'bounded-recall'), context = access(history)
  t.after(() => history.close())
  const index = new RetainedIndexResource('index', context, 'notes'), before = history.revision
  const malformed: CorpusUpdate[] = [
    {version: 0, upsert: [{passage: passages[0]!}, {passage: passages[0]!}]},
    {version: 0, upsert: [{passage: passages[0]!}], remove: [passages[0]!.id]},
    {version: 0, upsert: [{passage: {id: 'large', text: '🫐'.repeat(2049)}}]},
    {version: 0, upsert: [{passage: {id: 'broken', text: '\ud800'}}]},
    {version: 0, upsert: [{passage: passages[0]!, vector: [1, 1]}], space},
    {version: 0, upsert: [{passage: passages[0]!, vector: [0, 0]}], space: {...space, normalization: 'none'}},
    {version: 0, upsert: [{passage: {...passages[0]!, provenance: {document: 'file', revision: 'rev', startByte: 0, endByte: 1}}}]},
    {version: 0, remove: Array.from({length: 65}, (_, i) => String(i))},
  ]
  for (const input of malformed) await assert.rejects(index.update(input, signal()))
  assert.equal(history.revision, before)
  const large = Array.from({length: 8}, (_, i) => ({id: String(i), text: 'word ' + 'x'.repeat(8187)}))
  const head = await index.update({version: 0, upsert: large.map(passage => ({passage}))}, signal())
  const result = await index.search({version: head.version, mode: 'lexical', query: 'word', limit: 16}, signal())
  assert.equal(result.hits.length, 4); assert.equal(result.omitted, 4)
  const page = await index.page({version: head.version, limit: 64}, signal())
  assert.equal(page.items.length, 4); assert.equal(page.next, 4)
  assert.deepEqual((await index.page({version: head.version, after: page.next!, limit: 64}, signal())).items.map(p => p.passage), large.slice(4))
  assert.ok(result.hits.every(hit => hit.endByte === 8192 && hit.text.length === 8192))
  const corrupt = new RetainedIndexResource('index', {...context, content: {...context.content, async value(ref) {
    return ref === address(large[0]) ? {...large[0], text: 'forged preview'} : context.content.value(ref)
  }}}, 'notes')
  await assert.rejects(corrupt.search({version: head.version, mode: 'lexical', query: 'word'}, signal()), /does not match/)
})

test('the corpus can grow beyond 64 through bounded updates and exact-version pages, without exposing unbounded text or vectors', async t => {
  const history = await History.open(new MemoryStore(), () => 'larger-recall'), context = access(history)
  t.after(() => history.close())
  const index = new RetainedIndexResource('index', context, 'notes')
  let head = await index.inspect(signal())
  for (let offset = 0; offset < retrievalLimits.passages; offset += 64) head = await index.update({version: head.version,
    upsert: Array.from({length: 64}, (_, i) => ({passage: {id: 'note-' + (offset + i), text: 'Original note number ' + (offset + i)}}))}, signal())
  assert.equal(head.passages, 1024)
  const ids: string[] = []; let after = 0
  for (;;) {
    const page = await index.page({version: head.version, after, limit: 64}, signal())
    assert.ok(page.items.length <= 64)
    assert.ok(page.items.reduce((n, p) => n + Buffer.byteLength(p.passage.text), 0) <= head.limits.pageBytes)
    ids.push(...page.items.map(p => p.passage.id))
    if (page.next === null) break
    assert.ok(page.next > after); after = page.next
  }
  assert.equal(new Set(ids).size, 1024)
  const before = history.revision
  await assert.rejects(index.update({version: head.version, upsert: [{passage: {id: 'too-many', text: 'overflow'}}]}, signal()), /1024/)
  await assert.rejects(index.update({version: head.version, space: {space: 'oversized', dimensions: 4096, normalization: 'none'}}, signal()), /vector-value allowance/)
  assert.equal(history.revision, before)
  const previous = head.version
  head = await index.update({version: head.version, remove: ['note-0']}, signal())
  await assert.rejects(index.page({version: previous, after: 64}, signal()), /version conflict/)
  assert.equal(head.passages, 1023)
})

test('obsolete corpus forms are refused without converting their retained selection or bytes', async t => {
  const history = await History.open(new MemoryStore(), () => 'old-recall'), context = access(history)
  t.after(() => history.close())
  const index = new RetainedIndexResource('index', context, 'notes'), old = await original(history, context, index)
  const before = history.revision, selected = await context.state.get('retrieval', 'notes')
  await assert.rejects(index.inspect(signal()), /Incompatible retained corpus snapshot/)
  await assert.rejects(index.page({version: old.version}, signal()), /Incompatible retained corpus snapshot/)
  await assert.rejects(index.update({version: old.version}, signal()), /Incompatible retained corpus snapshot/)
  assert.equal(history.revision, before)
  assert.deepEqual(await context.state.get('retrieval', 'notes'), selected)
  assert.deepEqual(await history.value(old.root), old.value)
})

test('concurrent publication uses one State CAS; closing during retention cannot select a partial corpus and read races refuse', async t => {
  const history = await History.open(new MemoryStore(), () => 'racing-recall'), context = access(history)
  t.after(() => history.close())
  const index = new RetainedIndexResource('index', context, 'notes')
  const results = await Promise.allSettled(passages.map(passage => index.update({version: 0, upsert: [{passage}]}, signal())))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const current = await index.inspect(signal())
  assert.equal(current.passages, 1)
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  const closing = new RetainedIndexResource('index', {...context, content: {...context.content, async retain(value) {
    entered.resolve(); await resume.promise; return context.content.retain!(value)
  }}}, 'notes')
  const pending = closing.update({version: current.version, upsert: [{passage: {id: 'new', text: 'New original text'}}]}, signal())
  await entered.promise; closing.close(); resume.resolve()
  await assert.rejects(pending, /closed/)
  assert.deepEqual(await index.inspect(signal()), current)
  const currentSource = (await index.page({version: current.version}, signal())).items[0]!
  let changed = false
  const racing = new RetainedIndexResource('index', {...context, content: {...context.content, async value(ref) {
    const result = await context.content.value(ref)
    if (!changed && ref === currentSource.source) {changed = true; await index.update({version: current.version, remove: [currentSource.passage.id]}, signal())}
    return result
  }}}, 'notes')
  await assert.rejects(racing.search({version: current.version, mode: 'lexical', query: 'code'}, signal()), /changed during retrieval/)
})

test('lost acknowledgement stays unknown; State retains publication and no automatic write retry exists', async t => {
  const history = await History.open(new MemoryStore(), () => 'lost-recall'), context = access(history)
  t.after(() => history.close())
  let writes = 0
  const index = new RetainedIndexResource('index', {...context, state: {...context.state, async set(...args) {
    writes++; await context.state.set(...args); throw new Error('Controlled lost publication acknowledgement')
  }}}, 'notes')
  const binding = index.bindings.find(binding => binding.id === 'index.update')!; assert.ok('tool' in binding)
  assert.equal(binding.tool.recover, undefined)
  await assert.rejects(binding.tool.execute(initial, {id: 'lost', signal: signal()}), /lost publication/)
  assert.equal(writes, 1)
  const current = await new RetainedIndexResource('index', context, 'notes').inspect(signal())
  assert.equal(current.passages, 2)
  const refused = await binding.tool.execute(initial, {id: 'stale', signal: signal()})
  assert.equal(refused.isError, true); assert.equal(writes, 1)
  const forgedRoot = await history.retain({format: 'berry.retained-index/2', scope: 'different-scope', space: null, entries: []})
  await context.state.set('retrieval', 'notes', current.version, reference(forgedRoot))
  await assert.rejects(index.inspect(signal()), /Incompatible/)
})

test('withdrawal or cancellation during State observation cannot return corpus data', async t => {
  const history = await History.open(new MemoryStore(), () => 'closing-read-recall'), context = access(history)
  t.after(() => history.close())
  for (const operation of ['inspect', 'page', 'search'] as const) for (const reason of ['withdrawal', 'cancellation'] as const) {
    const corpus = operation + '-' + reason, controller = new AbortController()
    const head = operation === 'search' ? await new RetainedIndexResource('index', context, corpus).update(initial, signal()) : null
    let reads = 0
    const index = new RetainedIndexResource('index', {...context, state: {...context.state, async get(...args) {
      const result = await context.state.get(...args)
      if (++reads === (operation === 'search' ? 2 : 1)) {
        if (reason === 'withdrawal') index.close()
        else controller.abort(new Error('Controlled cancellation'))
      }
      return result
    }}}, corpus)
    const pending = operation === 'search' ? index.search({version: head!.version, mode: 'lexical', query: 'code'}, controller.signal)
      : operation === 'page' ? index.page({version: 0}, controller.signal) : index.inspect(controller.signal)
    await assert.rejects(pending, /closed|Controlled cancellation/)
  }
})

test('the authenticated component channel shares the resource CAS, rejects invalid actions and closes bounded observers', async t => {
  const history = await History.open(new MemoryStore(), () => 'view-recall'), context = access(history)
  t.after(() => history.close())
  const waits: number[] = [], pending = Promise.withResolvers<void>()
  const clock = {now: () => 0, wait: async (ms: number, signal?: AbortSignal) => {
    waits.push(ms); pending.resolve()
    return new Promise<void>((_resolve, reject) => {
      signal?.throwIfAborted()
      signal?.addEventListener('abort', () => reject(signal.reason), {once: true})
    })
  }}
  const index = new RetainedIndexResource('index', context, 'notes', clock)
  assert.equal(index.name, RetainedIndexResource.channelName('index'))
  assert.deepEqual(await index.read(signal()), await index.inspect(signal()))
  const before = history.revision
  for (const value of [{action: 'read', version: 0}, {action: 'page'}, {action: 'page', version: 0, root: 'arbitrary'},
    {action: 'update', version: 0, passages}, {action: 'update', version: 0, remove: ['x'], secret: 'forged'}])
    await assert.rejects(index.send(value, signal()))
  assert.equal(history.revision, before)
  const head = await index.send({action: 'update', ...initial}, signal()) as unknown as {version: number}
  assert.deepEqual(await index.send({action: 'page', version: head.version}, signal()), await index.page({version: head.version}, signal()))
  await assert.rejects(index.send({action: 'update', version: 0, remove: ['deployment']}, signal()), /version conflict/)
  const observers = Array.from({length: 4}, () => index.subscribe(signal())[Symbol.asyncIterator]())
  for (const observer of observers) assert.equal((await observer.next()).done, false)
  await assert.rejects(index.subscribe(signal())[Symbol.asyncIterator]().next(), /four concurrent observers/)
  const waiting = observers[0]!.next(); await pending.promise
  assert.deepEqual(waits, [1000])
  await index.close()
  await assert.rejects(waiting, /closed/)
  for (const observer of observers.slice(1)) await observer.return?.()
  await assert.rejects(index.read(signal()), /closed/)
  await assert.rejects(index.send({action: 'page', version: head.version}, signal()), /closed/)
})

test('verified-root reuse still observes State changes and never shares one caller cancellation with another read', async t => {
  const history = await History.open(new MemoryStore(), () => 'cached-recall'), context = access(history)
  t.after(() => history.close())
  const writer = new RetainedIndexResource('index', context, 'notes'), first = await writer.update(initial, signal())
  let reads = 0
  const observed = {...context, content: {...context.content, async value(ref: string) {reads++; return context.content.value(ref)}}}
  const reader = new RetainedIndexResource('index', observed, 'notes')
  const view = await reader.inspect(signal()), verified = reads
  assert.ok(verified > 0)
  await reader.inspect(signal()); await reader.page({version: first.version}, signal())
  assert.equal(reads, verified, 'Unchanged immutable source and vector bytes need only one verification')
  assert.throws(() => Object.assign(view, {version: 0}), TypeError)
  const next = await writer.update({version: first.version, remove: ['billing']}, signal())
  await assert.rejects(reader.page({version: first.version}, signal()), /version conflict/)
  assert.deepEqual(await reader.inspect(signal()), next); assert.ok(reads > verified)
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>(), cancelled = new AbortController()
  let firstRead = true
  const concurrent = new RetainedIndexResource('index', {...context, content: {...context.content, async value(ref) {
    if (firstRead) {firstRead = false; entered.resolve(); await resume.promise}
    return context.content.value(ref)
  }}}, 'notes')
  const pending = concurrent.inspect(cancelled.signal); await entered.promise
  assert.deepEqual(await concurrent.inspect(signal()), next)
  cancelled.abort(new Error('Only the first reader was cancelled')); resume.resolve()
  await assert.rejects(pending, /first reader was cancelled/)
  assert.deepEqual(await concurrent.inspect(signal()), next)
})

test('configured Recall views construct a real Host and serve authenticated API reads and commands for arbitrary valid installation IDs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-recall-host-')), declaration = join(directory, 'assembly.yaml')
  const ids = ['index', 'Recall.Mixed_name-' + 'long'.repeat(20)]
  await writeFile(declaration, stringify({packages: {'berry/retained-index': {version: '2'}},
    entry: null, permissions: [], limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  // Existing component selections can have arbitrary IDs; authoring uses package names.
  const captured = importBundle(await buildAssembly(declaration))
  const initial = captured.memory.get(captured.root) as Record<string, Json>
  const bytes = exportBundle(captured.memory, captured.memory.put({...initial,
    packages: ids.map(id => ({package: 'berry/retained-index@2', id}))}))
  const components = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
  let host: Host | undefined
  const {machine} = await openAssembly(new MemoryStore(), bytes, components, {}, async () => {throw new Error('Unexpected network')}, components.code)
  t.after(async () => {await host?.close(); await components.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  const token = 'controlled-recall-host-token-0000'
  // Host construction enforces the actual Server route grammar, independently
  // of the direct Resource tests. No route grammar or installation ID is changed.
  host = new Host(machine, {token, limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}, new SystemClock(), components.channels(machine))
  const api = new Api({url: await host.listen(), token}, fetch), snapshot = await api.resource('components', signal()) as ComponentSnapshot
  const routes = []
  for (const id of ids) {
    const view = snapshot.activation.views.find(view => view.owner === id && view.profile === 'retrieval-v2')!
    assert.ok(view?.available); assert.equal(view.resource, RetainedIndexResource.channelName(id))
    routes.push(view.resource)
    const empty = await api.resource(view.resource, signal()) as CorpusView
    assert.equal(empty.passages, 0)
    const selected = await api.resource(view.resource, signal(), {action: 'update', version: empty.version,
      upsert: [{passage: {id: 'original', text: 'Original text for ' + id}}]}) as CorpusView
    const page = await api.resource(view.resource, signal(), {action: 'page', version: selected.version}) as CorpusPage
    assert.equal(page.items[0]!.passage.text, 'Original text for ' + id)
    await assert.rejects(api.resource(view.resource, signal(), {action: 'page'}))
  }
  assert.equal(new Set(routes).size, ids.length)
  assert.notEqual(RetainedIndexResource.channelName('Index'), RetainedIndexResource.channelName('index'))
})
