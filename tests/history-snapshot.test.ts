import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Machine} from '../machine/machine.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {decodeSnapshot, encodeSnapshot} from '../machine/history/snapshot.ts'
import {address} from '../machine/memory/value.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import type {Snapshot} from '../machine/history/store.ts'
import type {Binding} from '../machine/control/step.ts'
import {flush, limits, program, setup, tool} from './helpers.ts'

const port = {input: true, output: true, limits: {messages: 256, bytes: 1 << 20, pending: 8}}
const resident: Binding = {...program(({state, messages}) => ({state: [...(state ?? []) as string[], ...messages.map(item => String(item.content))],
  consume: [], consumeMessages: messages.map(item => item.id), calls: [], wait: true,
  updates: messages.map(item => ({kind: 'message' as const, content: 'Answered ' + String(item.content)}))})), port, resume: ({state}) => state}
const caller = program(({calls, results}) => !calls.length ? {state: null, consume: [], calls: [{target: 'echo', args: {text: 'hi'}}]}
  : {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}, 'caller')
const bindings = () => [resident, caller, tool(async args => ({isError: false, content: [String((args as {text: string}).text)]}))]
type Setup = Awaited<ReturnType<typeof setup>>

// Opens a machine the way composition does: History from its snapshot, State
// and Control from their sections, and History hydrated only when they need it.
async function open(records: readonly string[], clock: Setup['clock'], snapshot?: Snapshot) {
  const store = new MemoryStore(records)
  if (snapshot) await store.saveSnapshot(snapshot)
  const history = await History.open(store, () => 'test-machine', {snapshot: true})
  if (!State.restore(history, history.takeSection('state'))) await history.hydrate()
  new State(history)
  const control = await Control.open(history, new Bindings(bindings()), clock, 4, undefined, history.takeSection('control'))
  history.evict()
  return {history, control, store}
}

async function observe({history, control}: Awaited<ReturnType<typeof open>>) {
  const commits = await history.read(Array.from({length: history.revision - history.generation}, (_, offset) => history.generation + offset))
  const values = commits.flatMap(commit => commit.values.map(value => [value.$ref, history.has(value.$ref), history.size(value.$ref)]))
  const contents = await Promise.all(commits.slice(-8).flatMap(commit => commit.values.map(value => history.value(value.$ref))))
  return {revision: history.revision, generation: history.generation, machineId: history.machineId, roots: history.roots,
    commits, values, contents, state: new TextDecoder().decode(State.section(history).bytes),
    control: new TextDecoder().decode(control.checkpoint().bytes), bundle: Buffer.from(await history.export()).toString('base64')}
}

// Sessions, a spawned thread, a Tool call, port traffic, a cancellation, a
// continuation and a closed session, with a snapshot saved between each.
async function varied() {
  const f = await setup(bindings())
  const machine = new Machine(f.control), snapshots: Snapshot[] = []
  const settle = async () => {for (let i = 0; i < 20; i++) {await f.control.pump(); await flush()}}
  const save = async () => {
    await settle()
    assert.equal(await f.history.saveSnapshot(new Map([['state', State.section(f.history)], ['control', f.control.checkpoint()]])), true)
    snapshots.push((await f.store.loadSnapshot())!)
  }
  const session = await machine.start('main', undefined, [], limits)
  await settle()
  await new State(f.history).setBatch([{namespace: 'notes', key: 'first', version: 0, value: {text: 'one'}}])
  await save()
  await machine.send(session, {id: 'first', content: 'Hello'})
  const thread = await machine.spawn(session, 'thread')
  await save()
  const call = await machine.start('caller', undefined, ['echo'], limits)
  await f.history.retain({kind: 'note', text: 'retained content'})
  await save()
  await machine.cancel(thread)
  await machine.sendThread(thread, {id: 'more', content: 'More', source: {execution: session, thread: session, call: 'send'}}, limits)
  await save()
  await machine.closeThread(session)
  await settle()
  assert.equal(machine.inspect(call).outcome?.status, 'completed')
  await machine.close()
  return {...f, snapshots, records: await Array.fromAsync(f.store.read())}
}

test('a machine opened from a snapshot and its suffix equals the full replay of its History', async () => {
  const f = await varied()
  const full = await open(f.records, f.clock), expected = await observe(full)
  await full.control.close()
  for (const snapshot of f.snapshots) {
    const opened = await open(f.records, f.clock, snapshot)
    assert.ok(opened.history.snapshotted === snapshot.revision && snapshot.revision < expected.revision)
    assert.throws(() => opened.history.at(opened.history.generation), /not resident/)
    assert.deepEqual(await observe(opened), expected, `Snapshot at revision ${snapshot.revision} restores the full fold`)
    await opened.control.close()
  }
})

test('a snapshot that does not apply is discarded and History is replayed in full', async () => {
  const f = await varied(), snapshot = f.snapshots.at(-1)!
  const full = await open(f.records, f.clock), expected = await observe(full)
  await full.control.close()
  const store = new MemoryStore(f.records)
  await assert.rejects(store.saveSnapshot({...snapshot, head: snapshot.head.replace(/.$/, c => c === '0' ? '1' : '0')}), /head/)
  for (const bytes of [new Uint8Array([1, 2, 3]), encodeSnapshot(new Map([['history', {revision: snapshot.revision, fold: 'another', bytes: new Uint8Array()}]]))]) {
    const opened = await open(f.records, f.clock, {...snapshot, bytes})
    assert.equal(opened.history.snapshotted, opened.history.generation)
    assert.deepEqual(await observe(opened), expected)
    await opened.control.close()
  }
})

test('closing a machine saves a snapshot once its suffix outgrows the threshold, and the next opening folds only the suffix', async () => {
  const f = await setup(bindings())
  const machine = new Machine(f.control), settle = async () => {for (let i = 0; i < 20; i++) {await f.control.pump(); await flush()}}
  const session = await machine.start('main', undefined, [], {...limits, steps: 200})
  for (let index = 0; index < 40; index++) {await machine.send(session, {id: 'm' + index, content: 'Message ' + index}); await settle()}
  const revision = f.history.revision
  assert.ok(revision >= 64)
  await machine.close()
  const snapshot = (await f.store.loadSnapshot())!
  assert.ok(snapshot && snapshot.revision <= revision && snapshot.revision > revision - 4)
  const records = await Array.fromAsync(f.store.read())
  const full = await open(records, f.clock), expected = await observe(full)
  await full.control.close()
  const opened = await open(records, f.clock, snapshot)
  assert.equal(opened.history.snapshotted, snapshot.revision)
  assert.deepEqual(await observe(opened), expected)
  // The reopened machine keeps working and a later snapshot covers its new commits.
  const reopened = new Machine(opened.control)
  await reopened.send(session, {id: 'after', content: 'After the snapshot'})
  for (let i = 0; i < 20; i++) {await opened.control.pump(); await flush()}
  assert.equal(reopened.inspect(session).ports[session]!.records.at(-1)!.direction, 'output')
  await reopened.close()
})

test('a shared journal keeps the snapshot a closing machine saves and opens the next History from it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-snapshot-journal-')), pool = new FileStorePool(1, root), path = join(root, 'machine.sqlite')
  t.after(async () => {await pool.close(); await rm(root, {recursive: true, force: true})})
  const f = await setup(bindings(), new FileStore(path, {}, pool))
  const machine = new Machine(f.control), settle = async () => {for (let i = 0; i < 20; i++) {await f.control.pump(); await flush()}}
  const session = await machine.start('main', undefined, [], {...limits, steps: 200})
  for (let index = 0; index < 40; index++) {await machine.send(session, {id: 'm' + index, content: 'Message ' + index}); await settle()}
  const revision = f.history.revision
  await machine.close()
  const history = await History.open(new FileStore(path, {}, pool), () => 'test-machine', {snapshot: true})
  try {
    assert.ok(history.snapshotted > revision - 4 && history.snapshotted <= revision)
    assert.equal(history.revision, revision)
    assert.ok(history.takeSection('control') && history.takeSection('state'))
  } finally {await history.close()}
})

test('evicting a large fully opened History merges its index into runs that answer as the full index did', async () => {
  const store = new MemoryStore(), history = await History.open(store, () => 'large-index')
  for (let batch = 0; batch < 6; batch++)
    await history.commit(history.revision, [{type: 'note', batch}], Array.from({length: 1000}, (_, index) => ({batch, index, text: 'value ' + batch + '.' + index})))
  const records = await Array.fromAsync(store.read())
  await history.close()
  const full = await History.open(new MemoryStore(records), () => 'large-index'), evicted = await History.open(new MemoryStore(records), () => 'large-index')
  evicted.evict()
  try {
    assert.throws(() => evicted.at(evicted.revision - 1), /not resident/)
    for (const commit of full.commits) for (const {$ref} of commit.values) {
      assert.equal(evicted.has($ref), true)
      assert.equal(evicted.size($ref), full.size($ref))
    }
    const sample = full.commits.at(-1)!.values.slice(0, 20).map(value => value.$ref)
    assert.deepEqual(await Promise.all(sample.map(ref => evicted.value(ref))), await Promise.all(sample.map(ref => full.value(ref))))
    assert.deepEqual(await evicted.read([1, 3]), [full.at(1), full.at(3)])
    assert.deepEqual(Buffer.from(await evicted.export()), Buffer.from(await full.export()))
    await evicted.commit(evicted.revision, [{type: 'after'}], [{text: 'after eviction'}])
    assert.equal(evicted.has(address({text: 'after eviction'})), true)
  } finally {await full.close(); await evicted.close()}
})

test('an owner that replays History instead of its section saves a snapshot it opens from next time', async () => {
  const f = await setup(bindings())
  const machine = new Machine(f.control), settle = async () => {for (let i = 0; i < 20; i++) {await f.control.pump(); await flush()}}
  const session = await machine.start('main', undefined, [], {...limits, steps: 200})
  for (let index = 0; index < 4; index++) {await machine.send(session, {id: 'm' + index, content: 'Message ' + index}); await settle()}
  await machine.close()
  const saved = (await f.store.loadSnapshot())!, records = await Array.fromAsync(f.store.read())
  assert.ok(saved, 'A machine that never opened from a snapshot saves one at close, however short its History')
  const sections = new Map(decodeSnapshot(saved.bytes))
  sections.set('control', {...sections.get('control')!, fold: 'an earlier fold'})
  const opened = await open(records, f.clock, {...saved, bytes: encodeSnapshot(sections)})
  await opened.control.close()
  const refreshed = decodeSnapshot((await opened.store.loadSnapshot())!.bytes)
  assert.equal(refreshed.get('control')!.fold, Control.fold)
  const again = await open(records, f.clock, (await opened.store.loadSnapshot())!)
  try {assert.equal(again.history.snapshotted, again.history.revision)} finally {await again.control.close()}
})
