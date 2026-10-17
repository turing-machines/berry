import {test} from 'node:test'
import assert from 'node:assert/strict'
import {History} from './history.ts'
import {State} from './state.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {address, encode, type Json} from '../memory/value.ts'
import {Memory, reference} from '../memory/memory.ts'
import {exportBundle} from '../memory/bundle.ts'

class ObservedStore extends MemoryStore {
  bytes = 0
  reads = 0
  override async append(sequence: number, record: string) {
    await super.append(sequence, record)
    this.bytes += Buffer.byteLength(record)
  }
  override async get(locations: Parameters<MemoryStore['get']>[0]) {this.reads++; return super.get(locations)}
}

test('ordinary State snapshots share data and reference indexes without an opt-in document helper', async t => {
  const store = new ObservedStore(), history = await History.open(store, () => 'shared-state', {cacheBytes: 0}), state = new State(history)
  t.after(() => history.close())
  const entries: Json[] = []
  let version = 0, halfway = 0
  for (let n = 1; n <= 256; n++) {
    const source = await history.retain({text: n + '-' + 'x'.repeat(1024)})
    entries.push({id: n, source: {$ref: source}})
    version = (await state.set('test', 'entries', version, entries)).version
    if (n === 128) halfway = store.bytes
  }
  assert.ok(store.bytes < halfway * 2.7, `Journal grew from ${halfway} to ${store.bytes} bytes`)
  assert.deepEqual((await state.get('test', 'entries')).value, entries)
  const recovered = new ObservedStore(await Array.fromAsync(store.read()))
  const reopened = await History.open(recovered, () => 'must-not-replace', {cacheBytes: 0})
  t.after(() => reopened.close())
  assert.equal(recovered.reads, 0, 'Reopen validates accepted pages and indexes without materializing historical values')
  assert.deepEqual((await new State(reopened).get('test', 'entries')).value, entries)
  assert.ok(recovered.reads > 0, 'Only the selected value reads payload pages')
})

test('failed and uncertain persistence cannot publish new shared pages or their value roots', async t => {
  class FaultStore extends MemoryStore {
    fail: 'before' | 'after' | undefined
    override async append(sequence: number, record: string) {
      if (this.fail === 'before') throw new Error('Refused write')
      await super.append(sequence, record)
      if (this.fail === 'after') throw new Error('Lost acknowledgment')
    }
  }
  for (const fault of ['before', 'after'] as const) {
    const store = new FaultStore(), history = await History.open(store, () => 'fault-' + fault)
    t.after(() => history.close())
    const original = {text: 'original'.repeat(4000)}, changed = {...original, addition: 'changed'}
    await history.commit(history.revision, [{type: 'test'}], [original])
    store.fail = fault
    await assert.rejects(history.commit(history.revision, [{type: 'test'}], [changed]), /Refused write|Lost acknowledgment/)
    assert.equal(history.has(address(changed)), false)
    assert.equal(history.available, false)
    const reopened = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'must-not-replace')
    t.after(() => reopened.close())
    assert.deepEqual(await reopened.value(address(original)), original)
    assert.equal(reopened.has(address(changed)), fault === 'after')
    if (fault === 'after') assert.deepEqual(await reopened.value(address(changed)), changed)
  }
})

test('storage-page corruption is refused and reset releases only the old generation', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'page-integrity', {cacheBytes: 0})
  t.after(() => history.close())
  const value = {text: 'exact source'.repeat(4000)}, ref = await history.retain(value)
  const records = await Array.fromAsync(store.read())
  const corrupted = JSON.parse(records[1]!) as {blocks: Record<string, Json>}
  const key = Object.keys(corrupted.blocks)[0]!
  corrupted.blocks[key] = {text: 'tampered'}
  await assert.rejects(History.open(new MemoryStore([records[0]!, encode(corrupted)]), () => 'must-not-open'), /Invalid retained content block/)
  await history.reset(history.generation)
  assert.equal(history.has(ref), false)
  const same = await history.retain(value)
  assert.equal(same, ref)
  assert.deepEqual(await history.value(ref), value)
  const reopened = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'must-not-replace', {cacheBytes: 0})
  t.after(() => reopened.close())
  assert.deepEqual(await reopened.value(ref), value)
})

test('admitting shared snapshots transfers their packed pages once and remains idempotent across reopening', async t => {
  const memory = new Memory(), refs: string[] = [], text = 'accepted source\n'.repeat(4096)
  for (let revision = 0; revision < 128; revision++) refs.push(memory.put({text, revision}))
  const root = memory.put(refs.map(reference)), bundle = exportBundle(memory, root)
  const store = new ObservedStore(), history = await History.open(store, () => 'packed-admission', {cacheBytes: 0})
  t.after(() => history.close())
  assert.equal(await history.admit(bundle), root)
  const before = {revision: history.revision, bytes: store.bytes}
  assert.equal(await history.admit(bundle), root)
  assert.deepEqual({revision: history.revision, bytes: store.bytes}, before)
  assert.ok(store.bytes < Buffer.byteLength(text) * 6, 'Admission must retain shared pages, not all expanded snapshots')
  const reopened = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'must-not-replace', {cacheBytes: 0})
  t.after(() => reopened.close())
  for (const revision of [0, 63, 127]) assert.deepEqual(await reopened.value(refs[revision]!), {text, revision})
  assert.deepEqual(await reopened.export(root), bundle)
})
