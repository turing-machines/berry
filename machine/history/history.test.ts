import { test } from 'node:test'
import assert from 'node:assert/strict'
import { History } from './history.ts'
import { address, encode, immutable } from '../memory/value.ts'
import { MemoryStore } from '../../adapters/stores/memory.ts'

test('loading accepted content keeps physical sharing and admission limits without exporting a transport bundle', async t => {
  const history = await History.open(new MemoryStore(), () => 'local-loading')
  t.after(() => history.close())
  const child = {text: 'Shared original content\n'.repeat(2000)}
  const root = {first: {$ref: address(child)}, second: {$ref: address(child)}, text: child.text}
  await history.retain(root, [child])
  t.mock.method(history, 'export', async () => {throw new Error('Local loading cannot serialize and reimport a transport bundle')})
  const memory = await history.load(address(root))
  assert.deepEqual(memory.get(address(root)), root)
  assert.deepEqual(memory.get(address(child)), child)
  assert.equal(memory.size, 2)
  await assert.rejects(history.load(address(root), {bytes: 1, values: 10}), /byte limit/)
  await assert.rejects(history.load(address(root), {bytes: 1048576, values: 1}), /value limit/i)
})

test('local content retention snapshots and commits its closure once without a transport round trip', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'local-content')
  t.after(() => history.close())
  const child = {text: 'original'}, ref = address(child), root = {child: {$ref: ref}}
  const pending = history.retain(root, [child])
  child.text = 'changed'
  assert.equal(await pending, address(root))
  assert.deepEqual(await history.value(ref), {text: 'original'})
  assert.deepEqual(await history.value(address(root)), root)
  const revision = history.revision
  await history.retain(root, [{text: 'original'}])
  assert.equal(history.revision, revision)
  const missing = {child: {$ref: address('missing')}}
  await assert.rejects(history.retain(missing), /Unresolved/)
  assert.equal(history.revision, revision)
  assert.equal(history.has(address(missing)), false)
  const restored = await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused')
  t.after(() => restored.close())
  assert.deepEqual(await restored.value(ref), {text: 'original'})
})

test('canonical immutable values deduplicate without merging commits', async () => {
  const store = new MemoryStore()
  const history = await History.open(store, () => 'history-test')
  const input = { b: [2, 3], a: 1 }
  assert.equal(address(input), address({ a: 1, b: [2, 3] }))
  const first = await history.commit(1, [{ type: 'test', value: address(input) }], [input])
  input.b.push(4)
  assert.deepEqual((await history.value(address({ a: 1, b: [2, 3] }))), { a: 1, b: [2, 3] })
  await assert.rejects(async () => { ((await history.value(address({ a: 1, b: [2, 3] }))) as { a: number }).a = 9 }, TypeError)
  const second = await history.commit(2, [{ type: 'test', value: address({ b: [2, 3], a: 1 }) }], [{ b: [2, 3], a: 1 }])
  assert.equal(first.values.length, 1)
  assert.equal(second.values.length, 0)
  await assert.rejects(async () => await history.commit(1, [{}]), /Stale/)
  const restored = await History.open(new MemoryStore((await Array.fromAsync(store.read()))), () => { throw new Error('Must retain identity') })
  assert.deepEqual(restored.commits, history.commits)
  await history.close()
  await restored.close()
})

test('lossy values, accessors, sparse arrays, cycles and non-finite numbers are rejected', () => {
  const cycle: Record<string, unknown> = {}
  cycle['self'] = cycle
  const accessor = Object.defineProperty({}, 'value', { enumerable: true, get() { throw new Error('Getter must not run') } })
  const array = Object.defineProperty([0], '0', { get() { throw new Error('Getter must not run') } })
  for (const value of [undefined, NaN, Infinity, new Date(), { x: undefined }, [undefined], Array(1), cycle, accessor, array]) {
    assert.throws(() => encode(value))
  }
  assert.equal(encode(-0), '0')
  assert.notEqual(address(null), address(''))
})

test('sharing validated snapshots never trusts a caller-frozen container or retains mutable children', () => {
  const child = { value: 'original' }, input = Object.freeze({ child })
  const held = immutable(input)
  child.value = 'modified'
  assert.equal(held.child.value, 'original')
  assert.throws(() => { held.child.value = 'changed' }, TypeError)
  assert.equal(immutable(held), held)
  const unsafe = Object.freeze({ value: undefined })
  assert.throws(() => immutable(unsafe), /JSON value/)
  const accessor = Object.freeze(Object.defineProperty({}, 'value', { enumerable: true, get() { throw new Error('Getter must not run') } }))
  assert.throws(() => immutable(accessor), /accessors/)
})

test('corrupt committed data and missing records are rejected rather than discarded as a tail', async () => {
  const store = new MemoryStore()
  const history = await History.open(store, () => 'integrity-test')
  await history.commit(1, [{ value: 'original' }])
  await history.commit(2, [{ value: 'next' }])
  const records = await Array.fromAsync(store.read())
  await assert.rejects(async () => await History.open(new MemoryStore([records[0]!, records[1]!.replace('original', 'modified'), records[2]!]), () => 'unused'), /Corrupt/)
  await assert.rejects(async () => await History.open(new MemoryStore([records[0]!, records[2]!]), () => 'unused'), /Corrupt/)
  await assert.rejects(async () => await History.open(new MemoryStore([...records, '{']), () => 'unused'))
  for (const altered of [records[1]!.replace('{', '{ '), records[1]!.replace('"version":1', '"version":1,"version":1')])
    await assert.rejects(History.open(new MemoryStore([records[0]!, altered, records[2]!]), () => 'unused'), /envelope/)
  await history.close()
})

test('export checks the full pinned closure size before reading payloads or emitting bytes', async () => {
  class ObservedStore extends MemoryStore {
    reads = 0
    override async get(locations: Parameters<MemoryStore['get']>[0]) {this.reads++; return super.get(locations)}
  }
  const store = new ObservedStore(), history = await History.open(store, () => 'size-test', {cacheBytes: 0})
  await history.commit(1, [{type: 'test'}], [{text: 'UTF-8 🫐 '.repeat(100)}])
  const expected = await history.export()
  store.reads = 0
  assert.throws(() => history.exportStream(undefined, {bytes: expected.length - 1, values: 100}), /Bundle byte limit exceeded/)
  assert.throws(() => history.exportStream(undefined, {bytes: expected.length, values: 1}), /value limit/)
  assert.equal(store.reads, 0)
  const stream = history.exportStream(undefined, {bytes: expected.length, values: 100})
  await history.commit(2, [{type: 'later'}], ['later'])
  assert.deepEqual(Buffer.concat(await Array.fromAsync(stream)), Buffer.from(expected), 'Admission pins the root despite later commits')
  await history.close()
})
