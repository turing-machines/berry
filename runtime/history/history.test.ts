import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm, readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {DatabaseSync} from 'node:sqlite'
import {SQLiteStore} from '../../adapters/storage/sqlite.ts'
import {concurrentState, lostReceipt, recordPages, releaseStorage, sessionNames} from '../../tests/fixtures/store-contract.ts'
import {History} from './history.ts'
import {State} from './state.ts'
import {Journal, type Retain} from './journal.ts'
import {Content} from '../memory/content.ts'
import {filePageBytes} from '../memory/file.ts'
import type {Value} from '../memory/value.ts'
import {collectDehydratedDeps, dehydratePosition, dehydrateGenerationInput, hydratePosition, hydrateGenerationInput} from '../models/turn-refs.ts'
import type {GenerationInput} from '../models/generation.ts'
import {Logger, type LogRecord} from '../../utils/log.ts'

const limits = {entries: 8, valueBytes: 4096}
const options = {...limits, pending: 8, timeoutMs: 5000}

async function storage(t: TestContext, settings = options) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-state-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'state.db')
  const store = await SQLiteStore.open(path, settings)
  t.after(() => store.close())
  const history = new History('runtime', store, settings)
  return {store, path, history, state: new State(history, 'scope')}
}

test('session names retain their identity and order across storage pages', async t => {
  const {store} = await storage(t)
  await sessionNames(store, t.signal)
})

test('only the original receipt reconciles an acknowledged write with a mismatched reply', async t => {
  const {store, state} = await storage(t)
  const commit = store.commit.bind(store), lookup = store.receipt.bind(store)
  store.commit = async write => ({...await commit(write), request: 'unrelated'})
  const write = {request: 'original', expected: 0, changes: [{key: 'effect', version: 0, value: 42}]}
  await assert.rejects(state.write(write), /another request/)
  store.receipt = async (scope, request) => {
    const receipt = await lookup(scope, request)
    return receipt && {...receipt, request: 'unrelated'}
  }
  await assert.rejects(state.receipt('original'), /another request/)
  await assert.rejects(state.write({...write, request: 'replacement'}), /Reconcile/)
  store.receipt = lookup
  store.commit = commit
  const accepted = await state.receipt('original')
  assert.deepEqual(accepted, {request: 'original', revision: 1, input: null})
  assert.deepEqual(await state.write(write), accepted)
  assert.equal((await state.read(['effect'])).revision, 1)
})

test('event order and revision limits hold across storage pages', async t => {
  const {store, path} = await storage(t)
  const reader = await SQLiteStore.open(path, {...options, readOnly: true, entries: 4})
  t.after(() => reader.close())
  await recordPages(store, reader, t.signal)
})

test('file handles can share a declared root and replay in any order', async t => {
  const {history} = await storage(t), journal = {kind: 'session' as const, id: 'files'}
  const prepare = (text: string) => history.prepareFile(journal, (async function* () {yield Buffer.from(text)})(),
    {filename: text, mediaType: 'text/plain'}, t.signal)
  const [a, b, anotherA] = await Promise.all([prepare('a'), prepare('b'), prepare('a')])
  const write = {request: 'publish', generation: 0, expected: 0, claim: true, frames: [], states: [],
    content: [b.content, a.content], files: [a, b, anotherA].map(file => ({root: file.content.ref, handle: file.handle!}))}
  try {
    await assert.rejects(history.accept(journal, {...write, content: [a.content], input: b.content}), /outside the accepted content/)
    assert.equal(await history.receipt(journal, write.request), null)
    const accepted = await history.accept(journal, write)
    assert.deepEqual(await history.accept(journal, {...write, content: write.content.toReversed(), files: write.files.toReversed()}), accepted)
    assert.equal((await history.admissionReceipt(journal))?.revision, 1)
  } finally {await Promise.all([a.discard(), b.discard(), anotherA.discard()])}
})

test('a journal reuses a retained body supplied by its claim or prior commit', async t => {
  const body = new Content('repeated'.repeat(1024), 16384)
  const {history} = await storage(t, {...options, entries: 2, valueBytes: 16384})
  const scope = {kind: 'session' as const, id: 'input'}
  const journal = new Journal(scope.id, Date.now, {pending: 4, receipts: 4}, history, 0, 0, 'writer')
  const input = {...body}, replacement = new Content('later', 64)
  const port = (id: string) => (retain: Retain) => {
    Object.assign(input, replacement)
    return {entity: 'port' as const, id, status: null, deadline: null, content: new Content(retain({value: body.value}), 256)}
  }
  const {receipt} = await journal.claim(() => ({frames: [port('in')], apply() {}}), input)
  assert.equal(receipt.input, body.ref)
  await journal.accept(() => ({frames: [port('in'), port('out')], apply() {}}))
  const cp = await history.checkpoint(scope, 2, [{entity: 'port', id: 'in'}, {entity: 'port', id: 'out'}])
  assert.equal(cp.frames[0]!.content.value, body.ref)
  assert.deepEqual((await history.contentByRef(scope, [body.ref])).get(body.ref), body)
})

test('turn dehydration eliminates duplicate model responses, full and partial tool outcomes, tools and instructions', () => {
  const modelOut = {status: 'completed' as const, value: {content: 'answer', calls: [{id: 't1', binding: 'read', input: {path: 'a.ts'}}, {id: 't2', binding: 'exec', input: {cmd: 'ls'}}], usage: null, state: {opaque: 'R'.repeat(4000)}}}
  const toolOut = {status: 'completed' as const, value: {text: 'F'.repeat(8000)}}
  const fullExecOut = {status: 'completed' as const, value: {stdout: 'X'.repeat(20000)}}
  const partialExecOut = {status: 'completed' as const, partial: true as const, value: {call: 'c/tool/2', bytes: 20000, preview: 'X'.repeat(7000), next: 7000}}
  const outcomes = new Map<string, typeof modelOut | typeof toolOut | typeof fullExecOut>([['c/model/1', modelOut], ['c/tool/1', toolOut], ['c/tool/2', fullExecOut]])
  const blobs = new Map<string, Content>()
  const retain = (v: Value) => {
    const c = new Content(v, 65536)
    blobs.set(c.ref, c)
    return c.ref
  }
  const full: GenerationInput = {
    instructions: 'I'.repeat(3000),
    input: 'user request',
    turns: [{id: 'c/model/1', response: modelOut.value as any, results: [
      {id: 'c/tool/1', outcome: toolOut},
      {id: 'c/tool/2', outcome: partialExecOut},
    ], notifications: []}],
    notifications: [],
    tools: [{id: 'read', description: 'read file', input: {type: 'object'}, output: {}}],
    output: {},
    config: {},
  }
  const dehydrated = dehydrateGenerationInput(full, id => outcomes.get(id) ?? null, retain)
  assert.ok(Buffer.byteLength(JSON.stringify(dehydrated)) < 700, 'Dehydrated GenerationInput including partial previews must be compact')
  const depBlobs = new Set<string>(), depCalls = new Set<string>()
  collectDehydratedDeps(dehydrated, depBlobs, depCalls)
  assert.equal(depBlobs.size, 3, 'instructionsRef + toolsRef + partial outcomeRef must all be collected')
  assert.deepEqual(hydrateGenerationInput(dehydrated, ref => blobs.get(ref), id => outcomes.get(id) ?? null), full)

  // Continuation frames must also dehydrate partial tool outcomes to the exact same content-addressed blob.
  const blobCountBefore = blobs.size
  const continuation = {position: 'generation', state: {turns: full.turns, notifications: []}}
  const compactCont = dehydratePosition(continuation as unknown as Value, id => outcomes.get(id) ?? null, retain)
  assert.ok(Buffer.byteLength(JSON.stringify(compactCont)) < 400, 'Dehydrated continuation must stay O(1) per partial result')
  assert.equal(blobs.size, blobCountBefore, 'Partial outcome blob must be deduplicated across model.request and continuation')
  assert.deepEqual(hydratePosition(compactCont, ref => blobs.get(ref), id => outcomes.get(id) ?? null), continuation)
})

test('releasing session roots collects only unheld file bytes and preserves independent State', async t => {
  const {store, path} = await storage(t)
  const digest = await releaseStorage(store, t.signal)
  const db = new DatabaseSync(path, {readOnly: true})
  try {
    assert.equal(db.prepare('SELECT 1 FROM file_assets WHERE digest=?').get(Buffer.from(digest.slice(7), 'hex')), undefined)
    assert.equal(db.prepare('SELECT 1 FROM blobs WHERE codec=2 LIMIT 1').get(), undefined)
  } finally {db.close()}
  await store.close()
  const inspected = await SQLiteStore.open(path, {...options, readOnly: 'immutable'})
  try {assert.deepEqual(await inspected.inventory('retention'), {journals: 0, records: 0})} finally {await inspected.close()}
})

test('closing a SQLite writer releases its unfinished file and preserves another writer’s shared pages', async t => {
  const {history, store, path} = await storage(t)
  const peer = await SQLiteStore.open(path, options)
  t.after(() => peer.close())
  const other = new History('peer', peer, limits), journal = {kind: 'session' as const, id: 'original'}
  const metadata = {filename: 'sample', mediaType: 'application/octet-stream'}
  const shared = Buffer.alloc(filePageBytes, 7)
  const saved = await other.prepareFile(journal, (async function* () {yield shared})(), metadata, t.signal)
  const unused = await history.prepareFile(journal, (async function* () {
    for (let i = 0; i < 5; i++) yield shared
    yield Uint8Array.of(9)
  })(), metadata, t.signal)
  await store.close()
  await unused.discard()
  const db = new DatabaseSync(path, {readOnly: true})
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM staged_chunks WHERE handle=?').get(unused.handle!)!.n, 0)
    assert.equal(db.prepare('SELECT count(*) n FROM blobs WHERE codec=2').get()!.n, 1)
  } finally {db.close()}
  try {
    await other.accept(journal, {request: 'save', expected: 0, generation: 0, claim: true, frames: [], states: [], content: [saved.content],
      files: [{root: saved.content.ref, handle: saved.handle!}]})
    const reader = await other.file(journal, saved.content.ref, () => {})
    assert.deepEqual(Buffer.concat(await Array.fromAsync(reader.read(0, shared.length, t.signal))), shared)
  } finally {await saved.discard()}
})

test('atomic State acceptance retains facts and receipts while current reads use typed projections', {timeout: 10000}, async t => {
  const {state, path} = await storage(t)
  const original = {request: 'first', expected: 0, changes: [
    {key: 'a', version: 0, value: {count: 1}}, {key: 'b', version: 0, value: null},
  ]}
  const fault = new DatabaseSync(path)
  try {
    fault.exec("CREATE TRIGGER reject_projection BEFORE INSERT ON state WHEN NEW.key = 'b' BEGIN SELECT RAISE(ABORT, 'Injected projection failure'); END")
    await assert.rejects(state.write(original), /Injected projection failure/)
    assert.deepEqual((await state.read(['a', 'b'])).entries.map(entry => entry.version), [0, 0])
    assert.equal(await state.receipt('first'), null)
    assert.equal(fault.prepare('SELECT count(*) AS count FROM blobs').get()!.count, 0)
  } finally {fault.exec('DROP TRIGGER reject_projection'); fault.close()}
  const accepting = state.write(original)
  original.changes[0]!.value!.count = 99
  assert.deepEqual(await accepting, {request: 'first', revision: 1, input: null})
  assert.deepEqual(await state.read(['b', 'absent', 'a']), {revision: 1, next: null, entries: [
    {key: 'b', version: 1, value: null}, {key: 'absent', version: 0, value: null}, {key: 'a', version: 1, value: {count: 1}},
  ]})
  await assert.rejects(state.write({request: 'conflict', expected: null, changes: [
    {key: 'a', version: 1, value: 'must not appear'}, {key: 'b', version: 0, remove: true},
  ]}), /version conflict/)
  assert.equal(await state.receipt('conflict'), null)
  assert.equal((await state.read(['a'])).revision, 1)
  const duplicate = {...original, changes: [{key: 'b', version: 0, value: null}, {key: 'a', version: 0, value: {count: 1}}]}
  assert.deepEqual(await state.write(duplicate), {request: 'first', revision: 1, input: null}, 'Identity does not depend on change order')
  await assert.rejects(state.write(original), /different payload/)
  assert.deepEqual(await state.write({request: 'delete', expected: 1, changes: [{key: 'a', version: 1, remove: true}]}),
    {request: 'delete', revision: 2, input: null})
  assert.equal((await state.read(['a'])).entries[0]!.version, 0)
  await state.write({request: 'recreate', expected: 2, changes: [{key: 'a', version: 0, value: {count: 1}}]})
  assert.equal((await state.read(['a'])).entries[0]!.version, 3, 'Returning to identical bytes cannot restore an old version')
  assert.equal(await state.committedVersion('a', 3, t.signal), 3)
  const first = await state.list(null, 1)
  const second = await state.list(first.next, 1)
  assert.deepEqual([...first.entries, ...second.entries].map(entry => entry.key), ['a', 'b'])
  assert.deepEqual((await state.list(second.next, 1)).entries, [])
  assert.ok(Object.isFrozen((await state.read(['a'])).entries[0]!.value))
})

test('independent connections enforce current namespace/key predicates without sharing revision counters', {timeout: 10000}, async t => {
  const {store, path} = await storage(t)
  using writer = new DatabaseSync(path)
  writer.exec('BEGIN IMMEDIATE')
  const other = await SQLiteStore.open(path, options)
  t.after(() => other.close())
  writer.exec('ROLLBACK')
  await concurrentState(store, other)
})

test('lost commit replies block dependent writes until the original receipt is reconciled', {timeout: 10000}, async t => {
  const {store} = await storage(t)
  await lostReceipt(store)
})

test('a refused timestamp leaves its journal available for the next request', async t => {
  const {history} = await storage(t)
  const journal = {kind: 'session' as const, id: 'timestamp'}
  const write = {expected: 0, generation: 0, claim: true, states: [], frames: [], content: []}
  await assert.rejects(history.accept(journal, {...write, request: 'invalid', session: {updatedAt: -1}}), /Invalid storage revision/)
  assert.equal((await history.accept(journal, {...write, request: 'valid', session: {updatedAt: 0}})).revision, 1)
  assert.equal(await history.receipt(journal, 'invalid'), null)
})

test('storage bounds reject before acceptance without retaining refused work', {timeout: 10000}, async t => {
  const {state, path, store} = await storage(t)
  await assert.rejects(state.write({request: 'large', expected: null, changes: [{key: 'a', version: 0, value: 'x'.repeat(4096)}]}), /byte limit/)
  await assert.rejects(state.read(Array.from({length: 9}, (_, index) => `${index}`)), /entry limit/)
  assert.equal(await state.receipt('large'), null)
  const proposal = state.prepare({expected: 0, changes: [{key: 'a', version: 0, value: 'too large'}]})
  const strict = new History('strict', store, {...limits, valueBytes: 4})
  const journal = {kind: 'runtime' as const, id: strict.runtimeId}
  await assert.rejects(strict.accept(journal, {request: 'transfer', expected: null, generation: 0, claim: false,
    states: [proposal], frames: [], content: []}), /byte limit/)
  assert.equal(await strict.receipt(journal, 'transfer'), null)
  const bounded = await SQLiteStore.open(path, {...options, pending: 1})
  t.after(() => bounded.close())
  const limited = new State(new History('runtime', bounded, limits), 'bounded')
  const first = limited.write({request: 'one', expected: 0, changes: [{key: 'a', version: 0, value: 1}]})
  await assert.rejects(limited.write({request: 'two', expected: 0, changes: [{key: 'b', version: 0, value: 2}]}), /revision conflict/)
  await first
  assert.equal((await limited.read(['a'])).revision, 1)
})

test('session journals atomically fence owners and change shared State without reusing journal positions as State versions', {timeout: 10000}, async t => {
  const {history, state, store, path} = await storage(t)
  const journal = {kind: 'session' as const, id: 'original'}
  const base = {request: 'activate', expected: 0, generation: 0, claim: true, states: [], frames: [], content: []}
  await history.accept(journal, base)
  await history.accept(journal, {...base, request: 'advance', expected: 1, generation: 1, claim: false})
  const payload = new Content('accepted input', limits.valueBytes)
  const extra = new Content('second blob', limits.valueBytes)
  const write = {...base, request: 'intent', expected: 2, generation: 1, claim: false, content: [payload, extra],
    states: [{namespace: 'scope', expected: 0, changes: [{key: 'budget', version: 0, content: new Content(1, limits.valueBytes)}]}],
    frames: [{entity: 'call' as const, id: 'call', status: 'waiting', deadline: 2000, content: new Content({position: 'input'}, limits.valueBytes)}]}
  const fault = new DatabaseSync(path)
  try {
    fault.exec("CREATE TRIGGER reject_frame BEFORE INSERT ON entities BEGIN SELECT RAISE(ABORT, 'Injected frame failure'); END")
    await assert.rejects(history.accept(journal, write), /Injected frame failure/)
    assert.equal((await state.read(['budget'])).revision, 0, 'A rejected continuation cannot spend State')
    assert.equal((await history.checkpoint(journal, 8)).revision, 2)
    assert.equal(await history.receipt(journal, 'intent'), null)
  } finally {fault.exec('DROP TRIGGER reject_frame'); fault.close()}
  assert.equal((await history.accept(journal, write)).revision, 3)
  assert.equal((await state.read(['budget'])).entries[0]!.version, 1, 'State has its own monotonic namespace version')
  const next = {kind: 'session' as const, id: 'independent'}
  await history.accept(next, {...base, request: 'other', states: [{namespace: 'scope', expected: 1,
    changes: [{key: 'budget', version: 1, content: new Content(2, limits.valueBytes)}]}]})
  assert.equal((await state.read(['budget'])).entries[0]!.version, 2)
  assert.equal(await state.committedVersion('budget', 1, t.signal, next.id), 2)
  await history.accept(journal, {...base, request: 'takeover', expected: 3, generation: 1})
  await assert.rejects(history.accept(journal, {...write, request: 'stale-owner', expected: 4, states: []}), /generation conflict/)
  assert.equal(await history.receipt(journal, 'stale-owner'), null)
  const saved = await history.checkpoint(journal, 8)
  assert.equal(saved.generation, 2)
  assert.equal(saved.frames[0]!.content.value && (saved.frames[0]!.content.value as {position: string}).position, 'input')
  const reader = new History(history.runtimeId, store, {...limits, entries: 2}), selected = {...journal}
  const read = store.content.bind(store)
  t.mock.method(store, 'content', async (...[scope, refs]: Parameters<typeof read>) => {
    const found = await read(scope, refs)
    return found.toSorted((a, b) => refs.indexOf(b.ref) - refs.indexOf(a.ref))
  })
  const reading = reader.contentByRef(selected, [payload.ref, extra.ref, payload.ref], t.signal)
  selected.id = next.id
  assert.deepEqual([...(await reading).keys()], [payload.ref, extra.ref], 'Batches retain journal identity and request order')
  await assert.rejects(history.contentByRef(next, [payload.ref]), /unavailable/, 'Identical runtime scope alone grants no journal content')
})

test('journal revision and activity advance only after the frames can be recorded', async t => {
  const {history} = await storage(t)
  const limits = {receipts: 8, pending: 8, records: history.limits}
  const refused = () => ({frames: [() => {throw new Error('Snapshot refused')}], apply: () => 42})
  const change = () => ({frames: [() => ({entity: 'call' as const, id: 'call', status: null, deadline: null, content: new Content({}, 64)})], apply: () => 42})
  let time = 50
  const volatile = new Journal('live', () => time, limits)
  await assert.rejects(volatile.claim(refused), /Snapshot refused/)
  assert.equal(volatile.revision, 0)
  assert.equal(await volatile.accept(change), 42)
  assert.equal(volatile.revision, 1)
  assert.equal(volatile.updatedAt, 50)
  time = 20
  await volatile.accept(change)
  assert.equal(volatile.updatedAt, 50)
  time = 100
  const frame = change().frames[0]!(), notices: boolean[] = []
  volatile.onChange = callsChanged => notices.push(callsChanged)
  await volatile.accept(() => ({frames: [() => frame], activity: false, apply() {Reflect.set(frame, 'entity', 'port')}}))
  assert.equal(volatile.updatedAt, 50)
  assert.deepEqual(notices, [true])
  await volatile.accept(change)
  assert.equal(volatile.updatedAt, 100)
  const durable = new Journal('saved', Date.now, limits, history, 0, 0, 'writer')
  await assert.rejects(durable.claim(refused), /Snapshot refused/)
  assert.equal(durable.revision, 0)
  assert.equal(durable.updatedAt, null)
  const {receipt} = await durable.claim(() => ({frames: [], apply() {}}))
  assert.equal(receipt.revision, 1)
})

test('journal positions and accepted events survive mutation by the writer and reader in either placement', async t => {
  const {history} = await storage(t)
  const scope = {kind: 'session' as const, id: 'session'}
  const key = {entity: 'call' as const, id: '\u{10000}'}
  const original = new Content('accepted', limits.valueBytes), changed = new Content('later', limits.valueBytes)
  for (const store of [undefined, history]) {
    const journal = new Journal(scope.id, Date.now, {pending: 4, receipts: 4, records: limits}, store, 0, 0, 'owner')
    const reader = journal.readable
    const input = {...key, status: null, deadline: null, content: original}
    const peer = {...input, id: '\ue000'}
    await journal.claim(() => ({
      frames: [() => input, () => peer],
      events: [() => ({kind: 'io.output', call: 'c1', thread: 't1', parent: null, primaryIo: true, body: {content: 'accepted'}})],
      apply() {},
    }))
    input.content = changed
    const snapshot = await reader.checkpoint(scope, 2, [key, peer])
    assert.deepEqual(snapshot.frames.map(frame => frame.id), [peer.id, key.id])
    Reflect.set(snapshot.frames[1]!, 'content', changed)
    assert.deepEqual((await reader.checkpoint(scope, 1, [key])).frames[0]!.content, original)
    const ev = await reader.events(scope, {throughRevision: 1, descending: false, limit: 2})
    assert.deepEqual(ev.events.map(e => e.body), [{content: 'accepted'}])
  }
})

test('retained operands read the accepted body and file ranges honor the opening lifetime', async t => {
  const {history} = await storage(t)
  const scope = {kind: 'session' as const, id: 'operands'}, value = new Content({label: 'kept'}, limits.valueBytes)
  for (const store of [undefined, history]) {
    const journal = new Journal(scope.id, Date.now, {pending: 4, receipts: 4, contentBytes: 4096, records: limits}, store, 0, 0, 'owner')
    const file = await journal.prepareFile((async function* () {yield Buffer.from('abcdef')})(), {filename: 'sample.txt', mediaType: 'text/plain'}, t.signal)
    try {await journal.claim(() => ({frames: [], retained: [value, file], apply() {}}))}
    finally {await file.discard()}
    assert.deepEqual(await journal.operand(value.ref), (await journal.readable.contentByRef(scope, [value.ref])).get(value.ref))
    let active = true
    const reader = await journal.file(file.content.ref, () => {if (!active) throw new Error('revoked')})
    assert.equal(Buffer.concat(await Array.fromAsync(reader.read(1, 3, t.signal))).toString(), 'bcd')
    active = false
    await assert.rejects(Array.fromAsync(reader.read(0, 1, t.signal)), /revoked/)
  }
})

test('session State commits the result with the edit and rejects stale revisions and displaced writers', async t => {
  const {history} = await storage(t)
  const journal = {kind: 'session' as const, id: 'work'}
  const owner = new Journal(journal.id, Date.now, {receipts: 8, pending: 8}, history, 0, 0, 'first')
  const empty = () => ({frames: [], apply() {}})
  await owner.claim(empty)
  await owner.state('work', true, {key: 'project', version: 0, value: 'first'}, limits.valueBytes, result => ({
    frames: [() => ({entity: 'call', id: 'edit', status: 'completed', deadline: 10, content: new Content(result, limits.valueBytes)})], apply() {},
  }))
  assert.equal(await history.stateVersion(journal, 2, 'work', 'project'), 1)
  assert.deepEqual((await history.checkpoint(journal, 8)).frames.map(f => f.id), ['edit'])
  await assert.rejects(owner.state('work', true, {key: 'project', version: 0, value: 'lost'}, limits.valueBytes, empty), /version conflict/)
  await assert.rejects(owner.state('work', false, {key: 'project', version: 1, value: 'ro'}, limits.valueBytes, empty), /read-only/)
  const successor = new Journal(journal.id, Date.now, {receipts: 8, pending: 8}, history, owner.revision, owner.generation, 'second')
  await successor.claim(empty)
  await assert.rejects(owner.state('work', true, {key: 'project', version: 1, value: 'stale writer'}, limits.valueBytes, empty), /conflict/)
  let observed
  await successor.state('work', true, {key: 'project'}, limits.valueBytes, value => ({frames: [], apply() {observed = value}}))
  assert.deepEqual(observed, {key: 'project', version: 1, value: 'first'})
  await successor.state('work', true, {key: 'project', version: 1, value: 'new owner'}, limits.valueBytes, empty)
  const other = new Journal('other', Date.now, {receipts: 8, pending: 8}, history, 0, 0, 'separate')
  await other.claim(empty)
  await other.state('other', true, {key: 'project'}, limits.valueBytes, value => ({frames: [], apply() {observed = value}}))
  assert.deepEqual(observed, {key: 'project', version: 0, value: null})
})

test('a supplied State capability runs through Control and survives abrupt process loss', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-state-crash-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'state.db')
  const source = `
    import {assembleControl} from ${JSON.stringify(new URL('../runtime.ts', import.meta.url).href)}
    import {History} from ${JSON.stringify(new URL('./history.ts', import.meta.url).href)}
    import {State} from ${JSON.stringify(new URL('./state.ts', import.meta.url).href)}
    import {SQLiteStore} from ${JSON.stringify(new URL('../../adapters/storage/sqlite.ts', import.meta.url).href)}
    import {setTimeout as wait} from 'node:timers/promises'
    import {randomUUID} from 'node:crypto'
    const store = await SQLiteStore.open(${JSON.stringify(path)}, ${JSON.stringify(options)})
    const state = new State(new History('embedded', store, ${JSON.stringify(limits)}), 'result')
    const release = async () => {}
    const runtime = assembleControl({id: 'embedded', identify: randomUUID, clock: {now: Date.now, wait: (ms, signal) => wait(ms, undefined, {signal})},
      limits: {receipts: 64, sessions: 1, calls: 2, dispatches: 4, cleanupMs: 100, valueBytes: 4096, io: {messages: 2, bytes: 4096}},
      bindings: [{id: 'entry', body: null, imports: {'result.save': 'result.save'}, executor: {release, execute: async ctx => (await ctx.call('result.save', ctx.input * 2)).wait()}},
        {id: 'result.save', body: null, executor: {release, execute: async ctx => {
          const receipt = await state.write({request: 'original', expected: 0, changes: [{key: 'answer', version: 0, value: ctx.input}]})
          return {status: 'completed', value: receipt}
        }}}]})
    const result = await ((await runtime.start('entry', 21, {permissions: ['entry', 'result.save'], deadline: Date.now() + 10000})).attachment).done
    await runtime.close()
    process.send({result, state: await state.read(['answer'])})
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {stdio: ['ignore', 'ignore', 'pipe', 'ipc']})
  let errors = ''
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {errors = (errors + chunk).slice(-8192)})
  const exited = once(child, 'exit')
  t.after(async () => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited})
  const message = await Promise.race([once(child, 'message'), exited.then(() => {throw new Error(errors || 'Writer exited before acceptance')})])
  const accepted = message[0] as {result: {id: string; persist: boolean; thread: {call: {outcome: {status: string; value: unknown}}}}; state: {entries: {value: number}[]}}
  assert.equal(accepted.result.persist, false)
  assert.deepEqual(accepted.result.thread.call.outcome, {status: 'completed', value: {request: 'original', revision: 1, input: null}})
  assert.equal(accepted.state.entries[0]!.value, 42)
  child.kill('SIGKILL')
  await exited
  const store = await SQLiteStore.open(path, options)
  t.after(() => store.close())
  const history = new History('embedded', store, limits)
  assert.equal((await history.checkpoint({kind: 'session', id: accepted.result.id}, 1)).revision, 0)
  const restored = new State(history, 'result')
  assert.deepEqual(await restored.read(['answer']), {revision: 1, next: null, entries: [{key: 'answer', version: 1, value: 42}]})
  assert.deepEqual(await restored.write({request: 'original', expected: 0, changes: [{key: 'answer', version: 0, value: 42}]}),
    {request: 'original', revision: 1, input: null})
})

test('History opens beyond the Windows path limit', {timeout: 10000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-long-path-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const directory = join(root, 'p'.repeat(120), 'q'.repeat(120))
  await mkdir(directory, {recursive: true})
  const path = join(directory, 'history #%.sqlite')
  assert.ok(path.length > 260)
  const writer = await SQLiteStore.open(path, options)
  try {
    const state = new State(new History('long-path', writer, limits), 'scope')
    await state.write({request: 'write', expected: 0, changes: [{key: 'value', version: 0, value: 42}]})
  } finally {await writer.close()}
  for (const readOnly of [true, 'immutable'] as const) {
    const store = await SQLiteStore.open(path, {...options, readOnly})
    try {
      const state = new State(new History('long-path', store, limits), 'scope')
      assert.equal((await state.read(['value'])).entries[0]!.value, 42)
    } finally {await store.close()}
  }
})

test('foreign and unknown schemas are refused unchanged and corrupt blobs are rejected', {timeout: 10000}, async t => {
  const {path, history, store} = await storage(t)
  const journal = {kind: 'session' as const, id: 'corrupt'}
  const item = new Content('a'.repeat(3000), limits.valueBytes)
  await history.accept(journal, {request: 'one', expected: 0, generation: 0, claim: true, states: [], frames: [], content: [item]})
  const connection = new DatabaseSync(path)
  connection.exec("UPDATE blobs SET data = x'00'")
  connection.close()
  await assert.rejects(history.contentByRef(journal, [item.ref]), /size mismatch|exceeds|zstd|invalid|corrupt/i)
  await store.close()
  const future = new DatabaseSync(path)
  future.exec('PRAGMA user_version = 2147483647')
  future.close()
  const saved = await readFile(path)
  for (const readOnly of [false, 'immutable'] as const) {
    await assert.rejects(SQLiteStore.open(path, {...options, readOnly}), /Unsupported storage schema/)
    assert.deepEqual(await readFile(path), saved)
  }
  const foreignPath = join(tmpdir(), `berry-foreign-${process.pid}-${Date.now()}.db`)
  t.after(() => rm(foreignPath, {force: true}))
  const foreign = new DatabaseSync(foreignPath)
  foreign.exec("CREATE TABLE sqliteXforeign(value TEXT); INSERT INTO sqliteXforeign VALUES ('preserved')")
  foreign.close()
  const before = await readFile(foreignPath)
  await assert.rejects(SQLiteStore.open(foreignPath, options), /Unsupported storage schema/)
  assert.deepEqual(await readFile(foreignPath), before)
})

test('retained reads need no execution or writer ownership', {timeout: 10000}, async t => {
  const {path, state, history} = await storage(t)
  await state.write({request: 'stored', expected: 0, changes: [{key: 'a', version: 0, value: 42}]})
  const journal = {kind: 'session' as const, id: 'selected'}
  const selected = new Content({result: 42}, limits.valueBytes), unrelated = new Content('u'.repeat(3000), limits.valueBytes)
  await history.accept(journal, {request: 'original', expected: 0, generation: 0, claim: true, states: [], content: [],
    frames: [
      {entity: 'call', id: 'selected', status: 'completed', deadline: null, content: selected},
      {entity: 'call', id: 'unrelated', status: 'completed', deadline: null, content: unrelated},
    ]})
  const writer = new DatabaseSync(path)
  writer.exec("UPDATE blobs SET data = x'00'")
  writer.exec('BEGIN IMMEDIATE')
  try {
    const store = await SQLiteStore.open(path, {...options, readOnly: true})
    try {
      const history = new History('runtime', store, limits)
      const state = new State(history, 'scope')
      assert.equal((await state.read(['a'])).entries[0]!.value, 42)
      const checkpoint = await history.checkpoint(journal, 1, [{entity: 'call', id: 'selected'}])
      assert.equal(checkpoint.revision, 1)
      assert.equal(checkpoint.generation, 1)
      assert.deepEqual(checkpoint.frames.map(frame => frame.content.value), [{result: 42}])
      await assert.rejects(history.checkpoint(journal, 8), /size mismatch|zstd|invalid|corrupt/i)
      assert.equal((await history.checkpoint(journal, 1, [{entity: 'call', id: 'missing'}])).frames.length, 0)
      const foreign = new History('foreign', store, limits)
      assert.equal((await foreign.checkpoint(journal, 1, [{entity: 'call', id: 'selected'}])).revision, 0)
      await assert.rejects(state.write({request: 'denied', expected: 1, changes: [{key: 'a', version: 1, value: 0}]}), /read-only/)
      assert.equal(await state.receipt('denied'), null)
    } finally {await store.close()}
  } finally {writer.exec('ROLLBACK'); writer.close()}
})

test('History diagnostics expose acceptance boundaries without payloads or observer authority', {timeout: 10000}, async t => {
  const {store} = await storage(t)
  const records: LogRecord[] = []
  for (const failed of [false, true]) {
    const log = new Logger({level: 'trace', monotonic: () => performance.now(), timestamp: () => new Date().toISOString(),
      sink: {write: record => {if (failed) throw new Error('Observer failed'); records.push(record)}}})
    const history = new History('observed', store, limits, log)
    const journal = {kind: 'session' as const, id: 'obs-' + String(failed)}
    const payload = new Content('private payload', limits.valueBytes)
    await history.accept(journal, {request: 'secret request', expected: 0, generation: 0, claim: true, states: [], frames: [], content: [payload]})
    assert.equal((await history.contentByRef(journal, [payload.ref])).get(payload.ref)!.value, 'private payload')
    await assert.rejects(history.contentByRef(journal, [payload.ref, 'private missing ref']), /unavailable/)
  }
  assert.ok(records.some(record => record.name === 'history.commit'))
  assert.deepEqual(records.filter(record => record.name === 'history.content').map(record =>
    [record.severityText, record.attributes.outcome, record.attributes.count]), [['trace', 'completed', 1], ['warn', 'failed', 2]])
  assert.doesNotMatch(JSON.stringify(records), /private payload|secret request|private missing ref/)
})

test('Journal coalesces disjoint call-local transitions while serializing conflicts, exclusive writes and failures', async t => {
  const {history, store} = await storage(t, {...options, entries: 16})
  const scope = {kind: 'session' as const, id: 'coalesce'}
  const journal = new Journal(scope.id, Date.now, {pending: 8, receipts: 8}, history, 0, 0, 'writer')
  await journal.claim(() => ({frames: [], apply() {}}))
  let commits = 0
  const rawCommit = store.commit.bind(store)
  store.commit = write => {commits++; return rawCommit(write)}
  const callFrame = (id: string, value: Value) => () => ({
    entity: 'call' as const, id, status: 'completed', deadline: null, content: new Content(value, 256),
  })
  const applied: string[] = []
  // 1. Disjoint coalescable accepts commit in one revision and preserve FIFO apply order.
  const [a, b, c] = await Promise.all([
    journal.accept(() => ({frames: [callFrame('c1', {v: 1})], apply() {applied.push('a'); return 'A'}}), {coalesce: true}),
    journal.accept(() => ({frames: [callFrame('c2', {v: 2})], apply() {applied.push('b'); return 'B'}}), {coalesce: true}),
    journal.accept(() => ({frames: [callFrame('c3', {v: 3})], apply() {applied.push('c'); return 'C'}}), {coalesce: true}),
  ])
  assert.deepEqual([a, b, c], ['A', 'B', 'C'])
  assert.deepEqual(applied, ['a', 'b', 'c'])
  assert.equal(commits, 1)
  assert.equal(journal.revision, 2)

  // 2. Conflicting (entity, id) frames and default exclusive accepts stay serialized across revisions.
  let state = 0
  const [d, e, f] = await Promise.all([
    journal.accept(() => ({frames: [callFrame('c1', {v: state + 1})], apply() {return ++state}}), {coalesce: true}),
    journal.accept(() => ({frames: [callFrame('c1', {v: state + 1})], apply() {return ++state}}), {coalesce: true}),
    journal.accept(() => ({frames: [callFrame('c4', {v: state + 1})], apply() {return ++state}})),
  ])
  assert.deepEqual([d, e, f], [1, 2, 3])
  assert.equal(commits, 4)

  // 3. A failing prepare in a queued coalescable item never aborts earlier coalesced transitions.
  const results = await Promise.allSettled([
    journal.accept(() => ({frames: [callFrame('c5', {v: 5})], apply() {return 'ok-5'}}), {coalesce: true}),
    journal.accept(() => {throw new Error('bad transition')}, {coalesce: true}),
    journal.accept(() => ({frames: [callFrame('c6', {v: 6})], apply() {return 'ok-6'}}), {coalesce: true}),
  ])
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected', 'fulfilled'])
  assert.equal((results[0] as PromiseFulfilledResult<string>).value, 'ok-5')
  assert.match(String((results[1] as PromiseRejectedResult).reason), /bad transition/)
  assert.equal((results[2] as PromiseFulfilledResult<string>).value, 'ok-6')
})
