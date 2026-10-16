import {readFile, writeFile, mkdtemp, readdir, stat, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {performance} from 'node:perf_hooks'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {BundleStore} from '../adapters/stores/bundle.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {Retained} from '../machine/memory/retained.ts'
import {retainDocument, readDocument} from '../machine/memory/document.ts'
import {address, encode, type Json} from '../machine/memory/value.ts'
import {Services, type ServiceDriver} from '../machine/services.ts'
import type {SurfaceReference} from '../machine/ui/content.ts'
import type {Binding} from '../machine/control/step.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {compose} from '../composition/compose.ts'
import {UIHost} from '../composition/ui-host.ts'
import {RetainedIndexResource} from '../components/retained-index/resource.ts'
import type {BindingContext} from '../components/contracts.ts'
import {retainFile, fileBytes, fileLimits} from '../machine/files.ts'
const clock = new SystemClock()

// Read-only archive analysis and disposable owner-level growth witnesses.
// Reports contain sizes/addresses, never original values, text or credentials.
class MeteredStore extends MemoryStore {
  bytes = 0
  valueBytes = 0
  blockBytes = 0
  blocks = 0
  values = 0
  counts = new Map<string, number>()
  override async append(sequence: number, record: string): Promise<void> {
    await super.append(sequence, record)
    this.bytes += Buffer.byteLength(record)
    const {values, blocks} = JSON.parse(record) as {values: Record<string, Json>; blocks: Record<string, Json>}
    for (const [ref, value] of Object.entries(values)) {
      this.values++
      this.valueBytes += Buffer.byteLength(encode(value))
      this.counts.set(ref, (this.counts.get(ref) ?? 0) + 1)
    }
    this.blocks += Object.keys(blocks).length
    this.blockBytes += Object.values(blocks).reduce<number>((sum, block) => sum + Buffer.byteLength(encode(block)), 0)
  }
  observation(n: number) {return {n, journalBytes: this.bytes, descriptorBytes: this.valueBytes, blockBytes: this.blockBytes, values: this.values, blocks: this.blocks}}
}

async function fixture(name: string) {
  const store = new MeteredStore(), history = await History.open(store, () => name)
  return {store, history, state: new State(history)}
}

async function identical() {
  const {store, history, state} = await fixture('identical'), samples = []
  try {
    const payload = {text: 'x'.repeat(65536)}
    let version = 0
    for (let n = 1; n <= 256; n++) {
      version = (await state.set('audit', 'value', version, payload)).version
      if ([64, 128, 256].includes(n)) samples.push(store.observation(n))
    }
    assert.equal(store.values, 1)
    assert.equal(Math.max(...store.counts.values()), 1)
    return samples
  } finally {await history.close()}
}

async function publications(growing: boolean) {
  const store = new MeteredStore(), clock = new SystemClock(), samples: ReturnType<MeteredStore['observation']>[] = []
  const marks = growing ? [32, 64, 128] : [16, 32, 64]
  const rows: string[] = [], constant = 'x'.repeat(256 * 1024)
  let ui!: UIHost, first: SurfaceReference | undefined
  const publisher: Binding = {id: 'audit.publisher', version: '1',
    definition: {name: 'audit.publisher', description: 'Controlled UI publication growth', input: {type: 'null'}, output: {type: 'null'}},
    port: {input: false, output: true, limits: {messages: 256, bytes: 1048576, pending: 8}},
    step({state, results}) {
      const n = state === null ? 0 : Number(state)
      const previous = results[0]?.outcome.content as SurfaceReference | undefined
      if (n) {
        assert.equal(results[0]?.outcome.status, 'completed', JSON.stringify(results[0]?.outcome))
        assert.equal(previous?.revision, n)
        first ??= previous
        if (marks.includes(n)) samples.push(store.observation(n))
      }
      if (n === marks[2]) return {state: n, consume: results.map(item => item.id), calls: [], result: {status: 'completed', content: null}}
      rows.push(`<p>${n + 1}:` + 'x'.repeat(2048) + '</p>')
      const document = '<!doctype html><html><body>' + (growing ? rows.join('') : `<p>${constant}</p><p>${n + 1}</p>`) + '</body></html>'
      return {state: n + 1, consume: results.map(item => item.id), calls: [{target: 'machine.ui.publish', output: true, args: {
        format: 'html', document, title: 'Audit', fallback: '', ...(previous ? {previous} : {})}}]}
    }}
  const machine = await compose(store, machine => {ui = new UIHost(machine, clock); return [publisher, ...ui.bindings]}, 1)
  try {
    const id = await machine.start('audit.publisher', null, ['machine.ui.publish'],
      {calls: 256, steps: 1024, concurrency: 1, deadline: clock.now() + 120000})
    const outcome = await machine.run(id)
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    // Two State names for one publication do not store it twice.
    assert.equal(Math.max(...store.counts.values()), 1)
    assert.equal((await ui.surfaces.resolve(first!)).revision, 1)
    return samples
  } finally {await ui.close(); await machine.close()}
}

async function corpus() {
  const {store, history, state} = await fixture('corpus'), samples = []
  const access: BindingContext = {machineId: history.machineId,
    content: {retain: value => history.retain(value), value: ref => history.value(ref),
      admit: bytes => history.admit(bytes), export: root => history.export(root)},
    state: {get: (scope, key) => state.get(scope, key),
      set: (scope, key, version, value, signal) => state.set(scope, key, version, value, signal),
      keys: (scope, prefix, after, limit) => state.keys(scope, prefix, after, limit)},
    inputs: {async authorize() {throw new Error('No input')}, async accept() {throw new Error('No input')}}}
  const index = new RetainedIndexResource('audit', access, 'notes'), signal = AbortSignal.timeout(120000)
  try {
    let version = 0
    for (let n = 1; n <= 512; n++) {
      version = (await index.update({version, upsert: [{passage: {id: `item-${n}`, text: `Original passage ${n}`}}]}, signal)).version
      if ([128, 256, 512].includes(n)) samples.push(store.observation(n))
    }
    const before = store.observation(512)
    await index.update({version, upsert: [{passage: {id: 'item-512', text: 'Original passage 512'}}]}, signal)
    assert.deepEqual(store.observation(512), before)
    return {samples, unchangedUpdateAddsBytes: 0}
  } finally {await index.close(); await history.close()}
}

async function documents(object = false) {
  const memory = new Memory(), rows: Json[] = [], samples = []
  let valueBytes = 0, values = 0
  for (let n = 1; n <= 512; n++) {
    rows.push({text: `${n}:` + 'x'.repeat(2048)})
    const scope = new Retained(async ref => memory.get(ref), ref => memory.has(ref), [])
    const input = {instructions: 'Fixed instructions', rows: object ? Object.fromEntries(rows.map((value, i) => [`item-${i}`, value])) : rows}
    const root = retainDocument(input, scope.memory)
    values += scope.values.length
    valueBytes += scope.values.reduce<number>((sum, value) => sum + Buffer.byteLength(encode(value)), 0)
    memory.prepare(scope.values).publish()
    if ([128, 256, 512].includes(n)) {
      assert.deepEqual(await readDocument(root, {get: async ref => memory.get(ref)}), input)
      samples.push({n, valueBytes, values})
    }
  }
  return samples
}

async function files() {
  const {store, history} = await fixture('files')
  try {
    const bytes = new Uint8Array(fileLimits.chunkBytes * 2 + 1234)
    bytes.fill(42)
    const retain = async (filename: string) => retainFile(value => history.retain(value), (async function* () {yield bytes})(),
      {filename, mediaType: 'application/octet-stream'}, AbortSignal.timeout(30000))
    const first = await retain('one.bin'), before = store.observation(1)
    const repeated = await retain('one.bin'), after = store.observation(2)
    const renamed = await retain('two.bin'), renamedAfter = store.observation(3)
    assert.deepEqual(first.file, repeated.file)
    assert.equal(after.journalBytes, before.journalBytes)
    assert.deepEqual(renamed.manifest.chunks, first.manifest.chunks)
    return {before, after, renamed: renamedAfter, identicalUploadAddsBytes: 0,
      renamedUploadAddsBytes: renamedAfter.journalBytes - after.journalBytes,
      sameChunks: true, distinctChunks: new Set(first.manifest.chunks.map(ref => ref.$ref)).size}
  } finally {await history.close()}
}

async function expansion() {
  const samples = []
  for (const depth of [8, 10, 12]) {
    const memory = new Memory()
    let root = reference(memory.put({kind: 'array', items: [[0, 'x'.repeat(64)]]}))
    for (let level = 0; level < depth; level++) root = reference(memory.put({kind: 'array', parts: [root, root]}))
    const retained = [...memory.closure(root.$ref)]
    let reads = 0
    await assert.rejects(readDocument(root, {get: async ref => {reads++; return memory.get(ref)}},
      {bytes: 4096, entries: 64, nodes: 1000}), /Document (byte|entry|node) limit/)
    samples.push({depth, retainedNodes: retained.length,
      retainedBytes: retained.reduce((sum, ref) => sum + Buffer.byteLength(encode(memory.get(ref))), 0),
      boundedRefusal: true, reads})
  }
  return samples
}

async function storageProfile() {
  const directory = await mkdtemp(join(tmpdir(), 'berry-content-profile-')), path = join(directory, 'history.sqlite')
  const disk = async () => Object.fromEntries(await Promise.all((await readdir(directory)).map(async name => [name, (await stat(join(directory, name))).size])))
  const payload = Array.from({length: 1024}, (_, n) => createHash('sha256').update(String(n)).digest('hex')).join('')
  const roots: string[] = [], samples = []
  let history = await History.open(new FileStore(path), () => 'physical-growth', {cacheBytes: 0}), state = new State(history)
  const started = performance.now(), cpu = process.cpuUsage()
  try {
    for (let n = 1; n <= 256; n++) {
      const value = {payload, revision: n}
      roots.push(address(value))
      await state.set('profile', 'value', n - 1, value)
      if ([64, 128, 256].includes(n)) {
        const before = performance.now(), bytes = await history.export()
        samples.push({n, archiveBytes: bytes.length, exportMs: performance.now() - before,
          elapsedMs: performance.now() - started, cpu: process.cpuUsage(cpu), files: await disk(), memory: process.memoryUsage()})
      }
    }
    const expected = history.commits, revision = history.revision, archive = await history.export()
    await history.close()
    const closedFiles = await disk(), reopenStarted = performance.now()
    history = await History.open(new FileStore(path), () => 'must-not-replace', {cacheBytes: 0})
    const reopenMs = performance.now() - reopenStarted
    state = new State(history)
    assert.deepEqual(history.commits, expected)
    const readStarted = performance.now()
    for (const n of [1, 128, 256]) assert.deepEqual(await history.value(roots[n - 1]!), {payload, revision: n})
    const readsMs = performance.now() - readStarted
    const restoredStarted = performance.now()
    const restored = await History.open(await BundleStore.open((async function* () {
      for (let offset = 0; offset < archive.length; offset += 4096) yield archive.subarray(offset, offset + 4096)
    })()), () => 'must-not-replace', {cacheBytes: 0})
    const archiveOpenMs = performance.now() - restoredStarted
    try {
      assert.deepEqual(restored.commits, expected)
      for (const n of [1, 128, 256]) assert.deepEqual(await restored.value(roots[n - 1]!), {payload, revision: n})
    } finally {await restored.close()}
    const resetStarted = performance.now()
    await history.reset(history.generation)
    const resetMs = performance.now() - resetStarted
    assert.equal(history.revision, revision + 1)
    assert.equal((await new State(history).get('profile', 'value')).value, null)
    assert.equal(history.has(roots[0]!), false)
    await history.close()
    return {samples, closedFiles, reopenMs, readsMs, archiveOpenMs, resetMs, resetFiles: await disk(),
      processPeakRssBytes: process.resourceUsage().maxRSS * 1024,
      limits: 'Local SQLite and disk-backed archive; no paid effects. Timings include this process and filesystem cache. RSS is the whole process peak, not cache payload size.'}
  } finally {await history.close(); await rm(directory, {recursive: true, force: true})}
}

async function serviceCollections() {
  const {store, history, state} = await fixture('service-growth'), samples = []
  let started = 0, closed = 0
  const driver: ServiceDriver = {name: 'controlled', version: '1', validate: async () => {},
    start: async () => {started++; return {read: () => null, close: async () => {closed++}}}}
  const services = new Services(state, [driver], clock), configuration = {source: 'exact source\n'.repeat(2048)}
  try {
    for (let n = 1; n <= 32; n++) {
      const item = await services.start('Service ' + n, 'controlled', configuration, 'request-' + n)
      await services.stop(item.id)
      if ([8, 16, 32].includes(n)) samples.push(store.observation(n))
    }
    const before = store.bytes
    await services.start('Service 32', 'controlled', configuration, 'request-32')
    assert.equal(store.bytes, before)
    await services.close()
    assert.equal(started, 32); assert.equal(closed, 32)
    const records = await Array.fromAsync(store.read())
    const restored = await History.open(new MemoryStore(records), () => 'must-not-replace')
    const recovered = new Services(new State(restored), [driver], clock)
    try {
      await recovered.open()
      assert.equal((await recovered.list() as Json[]).length, 32)
      assert.equal(started, 32, 'Restoring retained stopped intent cannot repeat an effect')
    } finally {await recovered.close(); await restored.close()}
    return {samples, afterClose: store.observation(32), sameRequestAddsBytes: 0, starts: started, closes: closed}
  } finally {await services.close(); await history.close()}
}

async function fileProfile() {
  const directory = await mkdtemp(join(tmpdir(), 'berry-content-files-')), path = join(directory, 'history.sqlite')
  const bytes = Buffer.alloc(2 * fileLimits.chunkBytes + 137)
  for (let offset = 0; offset < bytes.length; offset += 32) createHash('sha256').update(String(offset)).digest().copy(bytes, offset)
  let history = await History.open(new FileStore(path), () => 'physical-files')
  class ObservedFileStore extends FileStore {
    reads = 0; pages = 0; bytes = 0
    override async get(locations: Parameters<FileStore['get']>[0]) {
      const values = await super.get(locations)
      this.reads++; this.pages += locations.length
      this.bytes += values.reduce<number>((sum, value) => sum + (value === undefined ? 0 : Buffer.byteLength(value)), 0)
      return values
    }
  }
  try {
    const started = performance.now()
    const file = await retainFile(value => history.retain(value), (async function* () {yield bytes})(),
      {filename: 'original.bin', mediaType: 'application/octet-stream'})
    const retainMs = performance.now() - started
    await history.close()
    const diskBytes = (await stat(path)).size, store = new ObservedFileStore(path)
    history = await History.open(store, () => 'must-not-replace')
    const reader = {get: (ref: string) => history.value(ref)}, coldStarted = performance.now()
    const hash = createHash('sha256')
    for await (const chunk of fileBytes(reader, file.manifest)) hash.update(chunk)
    assert.equal(hash.digest('hex'), createHash('sha256').update(bytes).digest('hex'))
    const coldReadMs = performance.now() - coldStarted, reads = store.reads, readBytes = store.bytes
    const range = Buffer.concat(await Array.fromAsync(fileBytes(reader, file.manifest, fileLimits.chunkBytes + 15, 32)))
    assert.deepEqual(range, bytes.subarray(fileLimits.chunkBytes + 15, fileLimits.chunkBytes + 47))
    return {fileBytes: bytes.length, diskBytes, retainMs, coldReadMs, physicalReads: store.pages, readBatches: reads, physicalReadBytes: readBytes,
      warmRangeAdditionalReads: store.reads - reads, exactBytes: true}
  } finally {await history.close(); await rm(directory, {recursive: true, force: true})}
}

async function archive(path: string) {
  const raw = await readFile(path), bundle = JSON.parse(raw.toString()) as {version: number; values: Json[]}
  if (bundle.version !== 1 || !Array.isArray(bundle.values)) throw new Error('Expected a v1 History export')
  type Group = {bytes: number; occurrences: number; roots: Set<number>; paths: string[]}
  const groups = new Map<string, Group>(), categories = new Map<string, {values: number; bytes: number}>()
  let valueBytes = 0
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')
  const whole = new Set<string>()
  for (const [root, value] of bundle.values.entries()) {
    const encoded = encode(value), bytes = Buffer.byteLength(encoded)
    const fingerprint = hash(encoded)
    assert.ok(!whole.has(fingerprint), 'Archive has duplicate top-level values')
    whole.add(fingerprint); valueBytes += bytes
    const record = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, Json>
    const kind = typeof record['implementation'] === 'string' ? record['implementation']
      : typeof record['format'] === 'string' ? record['format']
      : 'machineId' in record && 'sequence' in record ? 'history-commit'
      : 'object' in record || 'array' in record || 'concat' in record ? 'document-node'
      : typeof value
    const category = categories.get(kind) ?? {values: 0, bytes: 0}
    category.values++; category.bytes += bytes; categories.set(kind, category)
    function visit(item: Json, path: string, depth: number) {
      const text = encode(item), size = Buffer.byteLength(text)
      if (size < 16384) return
      if (depth > 0) {
        const id = hash(text), group = groups.get(id) ?? {bytes: size, occurrences: 0, roots: new Set(), paths: []}
        group.occurrences++; group.roots.add(root)
        if (group.paths.length < 4 && !group.paths.includes(path)) group.paths.push(path)
        groups.set(id, group)
      }
      if (item && typeof item === 'object') for (const [key, child] of Object.entries(item))
        visit(child, `${path}/${Array.isArray(item) ? '*' : key}`, depth + 1)
    }
    visit(value, '', 0)
  }
  return {archiveSha256: createHash('sha256').update(raw).digest('hex'), archiveBytes: raw.length, values: bundle.values.length, valueBytes, wholeValueDuplicates: 0,
    categories: [...categories].map(([kind, value]) => ({kind, ...value})).sort((a, b) => b.bytes - a.bytes),
    repeatedSubtrees: [...groups].filter(([, group]) => group.occurrences > 1).map(([sha256, group]) => ({sha256,
      bytes: group.bytes, occurrences: group.occurrences, containingValues: group.roots.size, paths: group.paths,
      repeatedBytes: group.bytes * (group.occurrences - 1)})).sort((a, b) => b.repeatedBytes - a.repeatedBytes).slice(0, 30),
    limits: 'Subtrees overlap; repeatedBytes must not be summed. Encoded payload bytes exclude SQLite pages and JS object overhead. Historical captures remain exact.'}
}

const [output, source] = process.argv.slice(2)
if (!output) throw new Error('Usage: data-duplication-audit.ts <new-report.json> [--profile | read-only-history.bundle]')
const report = source === '--profile' ? {version: 3, at: new Date().toISOString(), storage: await storageProfile(), services: await serviceCollections(), files: await fileProfile()} : {version: 3, at: new Date().toISOString(),
  identical: await identical(), fixedPublications: await publications(false), growingPublications: await publications(true),
  corpus: await corpus(), sharedDocuments: await documents(), flatObjectDocuments: await documents(true), files: await files(),
  documentExpansion: await expansion(),
  ...(source ? {archive: await archive(source)} : {})}
await writeFile(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx', mode: 0o600})
process.stdout.write(JSON.stringify({output, completed: true}) + '\n')
