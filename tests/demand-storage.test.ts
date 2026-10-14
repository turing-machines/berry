import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { History } from '../machine/history/history.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { ValueCache } from '../machine/memory/cache.ts'
import {address, encode, EncodedValue, type Json} from '../machine/memory/value.ts'
import { reference } from '../machine/memory/memory.ts'
import { limits, program, tool, TestClock, flush } from './helpers.ts'

class ObservedStore extends MemoryStore {
  readonly reads: number[] = []
  rewrite: ((record: string) => string | undefined) | undefined
  gate: { entered: () => void; resume: Promise<void> } | undefined
  closed = false
  pause() {
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
    this.gate = { entered: entered.resolve, resume: resume.promise }
    return { entered: entered.promise, resume: resume.resolve }
  }
  override async get(locations: Parameters<MemoryStore['get']>[0]) {
    this.reads.push(...locations.map(item => item.sequence))
    const gate = this.gate
    if (gate) { this.gate = undefined; gate.entered(); await gate.resume }
    const values = await super.get(locations)
    return values.map(value => value === undefined || !this.rewrite ? value : this.rewrite(value))
  }
  override async close(): Promise<void> { this.closed = true; await super.close() }
}

test('value cache owns immutable data, evicts least recently read entries and bounds bytes and entry overhead', () => {
  const cache = new ValueCache(16), mutable = { a: 1 }
  const a = new EncodedValue(mutable), b = new EncodedValue('bbbb'), c = new EncodedValue('cccc')
  cache.put(a)
  assert.throws(() => cache.put({ref: a.ref, value: {a: 2}, bytes: 0} as unknown as EncodedValue), /encoded immutable value/)
  mutable.a = 2
  assert.deepEqual(cache.get(a.ref), {a: 1})
  assert.throws(() => { (cache.get(a.ref) as {a: number}).a = 3 }, TypeError)
  cache.put(b)
  cache.get(a.ref)
  cache.put(c)
  assert.equal(cache.get(b.ref), undefined)
  assert.deepEqual(cache.get(a.ref), {a: 1})
  const oversized = new EncodedValue('x'.repeat(32))
  cache.put(oversized)
  assert.equal(cache.get(oversized.ref), undefined)
  assert.ok(cache.bytes <= 16)
  cache.clear()
  assert.deepEqual([cache.bytes, cache.size], [0, 0])
  const entries = new ValueCache(100_000)
  for (let i = 0; i < 1100; i++) entries.put(new EncodedValue(i))
  assert.equal(entries.size, 1024)
  assert.equal(entries.get(address(0)), undefined)
  const disabled = new ValueCache(0)
  disabled.put(new EncodedValue(1))
  assert.equal(disabled.size, 0)
})

test('reopening indexes large payloads without fetching them; shared reads and cache eviction preserve exact values', async t => {
  const store = new ObservedStore(), first = await History.open(store, () => 'demand')
  const large = 'payload'.repeat(10_000), a = { a: 1 }, b = { b: 2 }
  await first.commit(1, [{ type: 'data' }], [large, a, b])
  const records = await Array.fromAsync(store.read())
  await first.close()
  const reopenedStore = new ObservedStore(records)
  const history = await History.open(reopenedStore, () => 'unused', { cacheBytes: 10 })
  t.after(() => history.close())
  assert.deepEqual(history.cache, { bytes: 0, values: 0 })
  assert.deepEqual(reopenedStore.reads, [])
  assert.equal(history.has(address(large)), true)
  const gate = reopenedStore.pause()
  t.after(() => gate.resume())
  const one = history.value(address(a)), two = history.value(address(a))
  await gate.entered
  assert.deepEqual(reopenedStore.reads, [1])
  gate.resume()
  assert.deepEqual(await Promise.all([one, two]), [a, a])
  await history.value(address(a))
  assert.equal(reopenedStore.reads.length, 1)
  await history.value(address(b))
  await history.value(address(a))
  assert.equal(reopenedStore.reads.length, 3)
  let prior = reopenedStore.reads.length
  for (let i = 0; i < 2; i++) {
    assert.equal(await history.value(address(large)), large)
    assert.ok(reopenedStore.reads.length > prior, 'An oversized value must read its pages again instead of surviving in the cache')
    prior = reopenedStore.reads.length
  }
  assert.ok(history.cache.bytes <= 10)
})

test('cold reads reject changed or missing committed values and stop further admission', async t => {
  for (const missing of [false, true]) await t.test(String(missing), async t => {
    const store = new ObservedStore(), history = await History.open(store, () => 'corrupt-read', { cacheBytes: 0 })
    t.after(() => history.close())
    const ref = address('original')
    await history.commit(1, [{ type: 'data' }], ['original'])
    store.rewrite = () => missing ? undefined : encode('modified')
    await assert.rejects(history.value(ref), /missing|immutable/)
    assert.equal(history.available, false)
    assert.deepEqual(history.cache, { bytes: 0, values: 0 })
    await assert.rejects(history.commit(history.revision, [{ type: 'must-not-commit' }]), /unavailable/)
  })
})

test('read capacity rejects overload without poisoning history; close joins the admitted read', { timeout: 5000 }, async t => {
  const store = new ObservedStore(), history = await History.open(store, () => 'read-capacity', { capacity: 1, cacheBytes: 0 })
  await history.commit(1, [{ type: 'data' }], ['one', 'two'])
  const gate = store.pause()
  t.after(() => { gate.resume(); return history.close() })
  const reading = history.value(address('one'))
  await gate.entered
  await assert.rejects(history.value(address('two')), /capacity/)
  assert.equal(history.available, true)
  const closing = history.close()
  await flush()
  assert.equal(store.closed, false)
  await assert.rejects(history.value(address('two')), /unavailable/)
  gate.resume()
  assert.equal(await reading, 'one')
  await closing
  assert.equal(store.closed, true)
})

test('reset joins old reads, rejects new reads during replacement, and invalidates a pinned export', { timeout: 5000 }, async t => {
  const store = new ObservedStore(), history = await History.open(store, () => 'read-reset', { cacheBytes: 0 })
  await history.commit(1, [{ type: 'data' }], ['one'])
  const stream = history.exportStream()
  await stream.next()
  const gate = store.pause()
  t.after(() => { gate.resume(); return history.close() })
  const reading = history.value(address('one'))
  await gate.entered
  const resetting = history.reset(history.generation)
  await flush()
  await assert.rejects(history.value(address('one')), /unavailable/)
  gate.resume()
  assert.equal(await reading, 'one')
  await resetting
  await assert.rejects(stream.next(), /generation changed/)
  assert.equal(history.has(address('one')), false)
  assert.equal(history.available, true)
  assert.deepEqual(history.cache, { bytes: 0, values: 0 })
  await history.commit(history.revision, [{ type: 'new-data' }], ['two'])
  assert.equal(await history.value(address('two')), 'two')
})

test('Control reconstruction checks input and state references without hydrating their payloads', async t => {
  const source = new ObservedStore(), history = await History.open(source, () => 'replay-demand')
  const binding = program(({ input }) => ({ state: input!, consume: [], calls: [], result: { status: 'completed', content: [] } }))
  const first = await Control.open(history, new Bindings([binding]), new TestClock(), 1)
  const input = 'large'.repeat(20_000), id = await first.start('main', input, [], limits)
  await first.run(id)
  const records = await Array.fromAsync(source.read()), expected = first.view(id)
  const inputSequence = history.commits.find(commit => commit.values.some(ref => ref.$ref === address(input)))!.sequence
  await first.close()
  const store = new ObservedStore(records), restored = await History.open(store, () => 'unused', { cacheBytes: 0 })
  const control = await Control.open(restored, new Bindings([binding]), new TestClock(), 1)
  t.after(() => control.close())
  assert.deepEqual(control.view(id), expected)
  assert.equal(store.reads.includes(inputSequence), false)
  assert.deepEqual(await control.value(expected.state!), input)
  assert.equal(store.reads.includes(inputSequence), true)
})

test('cancellation, deadline and shutdown during argument loading cannot start a Tool', { timeout: 5000 }, async t => {
  for (const action of ['cancel', 'deadline', 'close']) await t.test(action, async t => {
    const store = new ObservedStore(), history = await History.open(store, () => 'loading-call', { cacheBytes: 0 })
    const clock = new TestClock()
    let effects = 0
    const bindings = new Bindings([program(() => ({ state: true, consume: [], calls: [{ target: 'echo', args: 'cold arguments' }] })),
      tool(async () => { effects++; return { isError: false, content: 'effect' } })])
    const control = await Control.open(history, bindings, clock, 1)
    const id = await control.start('main', undefined, ['echo'], limits)
    const gate = store.pause()
    t.after(() => { gate.resume(); return control.close() })
    const pumping = control.pump()
    const stopped = action === 'close' ? assert.rejects(pumping, /closed|unavailable/) : pumping
    await gate.entered
    if (action === 'cancel') await control.cancel(id)
    if (action === 'deadline') clock.time = limits.deadline + 1
    const closing = action === 'close' ? control.close() : undefined
    gate.resume()
    await stopped
    await closing
    assert.equal(effects, 0)
    assert.equal(control.view(id).calls[0]!.dispatched, false)
  })
})

test('SQLite point reads reproduce the same closure after restart with an empty cache', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-cold-values-'))
  const opened: History[] = []
  t.after(async () => {for (const history of opened) await history.close(); await rm(directory, {recursive: true, force: true})})
  const path = join(directory, 'history.sqlite'), history = await History.open(new FileStore(path), () => 'sqlite-values')
  opened.push(history)
  const payload = { text: 'cold data'.repeat(5000) }, root: Json = { payload: reference(address(payload)) }
  await history.commit(1, [{ type: 'data' }], [payload, root])
  const bytes = await history.export()
  await history.close()
  const next = await History.open(new FileStore(path), () => 'unused', { cacheBytes: 0 })
  opened.push(next)
  assert.deepEqual(next.cache, { bytes: 0, values: 0 })
  assert.deepEqual(await next.export(), bytes)
  assert.deepEqual((await next.load(address(root))).get(address(payload)), payload)
  assert.deepEqual(next.cache, { bytes: 0, values: 0 })
})

test('invalid cache configuration closes the supplied storage owner', async () => {
  const store = new ObservedStore()
  await assert.rejects(History.open(store, () => 'unused', { cacheBytes: -1 }), /capacity/)
  assert.equal(store.closed, true)
})
