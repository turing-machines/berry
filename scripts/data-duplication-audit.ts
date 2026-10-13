import {readFile, writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {Retained} from '../machine/memory/retained.ts'
import {retainDocument, readDocument} from '../machine/memory/document.ts'
import {encode, type Json} from '../machine/memory/value.ts'
import type {SurfaceReference} from '../machine/ui/content.ts'
import type {Binding} from '../machine/control/step.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {compose} from '../composition/compose.ts'
import {UIHost} from '../composition/ui-host.ts'
import {RetainedIndexResource} from '../components/retained-index/resource.ts'
import type {BindingContext} from '../components/contracts.ts'
import {retainFile, fileLimits} from '../machine/files.ts'

// Read-only archive analysis and disposable owner-level growth witnesses.
// Reports contain sizes/addresses, never original values, text or credentials.
class MeteredStore extends MemoryStore {
  bytes = 0
  valueBytes = 0
  values = 0
  counts = new Map<string, number>()
  override async append(sequence: number, record: string): Promise<void> {
    await super.append(sequence, record)
    this.bytes += Buffer.byteLength(record)
    const values = (JSON.parse(record) as {values: Record<string, Json>}).values
    for (const [ref, value] of Object.entries(values)) {
      this.values++
      this.valueBytes += Buffer.byteLength(encode(value))
      this.counts.set(ref, (this.counts.get(ref) ?? 0) + 1)
    }
  }
  observation(n: number) {return {n, journalBytes: this.bytes, valueBytes: this.valueBytes, values: this.values}}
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
    let root = reference(memory.put({array: [[0, 'x'.repeat(128)]]}))
    for (let level = 0; level < depth; level++) root = reference(memory.put({concat: [root, root]}))
    const retained = [...memory.closure(root.$ref)]
    const decoded = await readDocument(root, {get: async ref => memory.get(ref)})
    assert.ok(Array.isArray(decoded)); assert.equal(decoded.length, 2 ** depth)
    samples.push({depth, retainedNodes: retained.length,
      retainedBytes: retained.reduce((sum, ref) => sum + Buffer.byteLength(encode(memory.get(ref))), 0),
      expandedEntries: decoded.length, expandedBytes: Buffer.byteLength(encode(decoded))})
  }
  return samples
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
if (!output) throw new Error('Usage: data-duplication-audit.ts <new-report.json> [read-only-history.bundle]')
const report = {version: 1, at: new Date().toISOString(),
  identical: await identical(), fixedPublications: await publications(false), growingPublications: await publications(true),
  corpus: await corpus(), sharedDocuments: await documents(), flatObjectDocuments: await documents(true), files: await files(),
  documentExpansion: await expansion(),
  ...(source ? {archive: await archive(source)} : {})}
await writeFile(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx', mode: 0o600})
process.stdout.write(JSON.stringify({output, completed: true, witnesses: 8}) + '\n')
