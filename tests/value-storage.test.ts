import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { History } from '../machine/history/history.ts'
import { address, encode, type Json } from '../machine/memory/value.ts'
import { reference } from '../machine/memory/memory.ts'

test('both stores return exactly one canonical JSON value, preserving all JSON types and number spelling', async t => {
  for (const kind of ['memory', 'sqlite']) await t.test(kind, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'berry-value-read-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const store = kind === 'memory' ? new MemoryStore() : new FileStore(join(directory, 'history.sqlite'))
    const history = await History.open(store, () => 'value-read', { cacheBytes: 0 })
    t.after(() => history.close())
    const values: Json[] = [null, true, false, 0, -1, 1.5, 1e21, 1e-7, Number.MIN_VALUE, Number.MAX_VALUE,
      -Number.MAX_VALUE, Number.MAX_SAFE_INTEGER, '', 'null', 'true', '0', '\u0000\b\n\t"\\\ufeff\ud800',
      [], {}, ['plain', false, null, 0], { z: ['text', null], a: { '"\\': 0, ['__proto__']: 'data' } }]
    let nested: Json = 'leaf'
    for (let i = 0; i < 126; i++) nested = { nested }
    values.push(nested)
    await history.commit(history.revision, [{ type: 'types' }], values)
    for (const value of values) {
      const ref = address(value)
      assert.equal(await store.get(1, ref), encode(value), 'The worker must not return a record envelope or coerce a JSON type')
      assert.deepEqual(await history.value(ref), value)
    }
    assert.equal(await store.get(1, address('absent')), undefined)
    assert.equal(await store.get(99, address(null)), undefined)
    assert.equal(await store.get(0, address(null)), undefined)
    for (const ref of ['$.commit', '__proto__', 'sha256:"', `sha256:${'0'.repeat(64)}" OR 1=1`]) {
      await assert.rejects(store.get(1, ref), /reference/)
    }
    for (const sequence of [-1, NaN, 0.5]) await assert.rejects(store.get(sequence, address(null)), /sequence/)
    assert.equal(history.available, true)
  })
})

test('a packed content admission sends only selected payloads across the worker and preserves closure bytes after reopening', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-packed-read-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'history.sqlite'), store = new FileStore(path)
  const first = await History.open(store, () => 'packed-read', { cacheBytes: 0 })
  t.after(() => first.close())
  const values = Array.from({ length: 32 }, (_, i) => ({ raw: Buffer.alloc(8192, i).toString('base64'), mediaType: 'application/octet-stream' }))
  const root = { resources: values.map(value => reference(address(value))) }
  await first.commit(1, [{ type: 'packed' }], [...values, root])
  let transferred = 0
  for (const value of [...values, root]) {
    const encoded = await store.get(1, address(value))
    assert.equal(encoded, encode(value))
    transferred += Buffer.byteLength(encoded!)
  }
  assert.equal(transferred, [...values, root].reduce((size, value) => size + Buffer.byteLength(encode(value)), 0))
  const bundle = await first.export(address(root))
  await first.close()
  const restoredStore = new FileStore(path)
  const next = await History.open(restoredStore, () => 'unused', { cacheBytes: 0 })
  t.after(() => next.close())
  assert.deepEqual(await next.export(address(root)), bundle)
  assert.equal(await restoredStore.get(1, address(root)), encode(root))
  await next.reset(next.generation)
  assert.equal(await restoredStore.get(1, address(root)), undefined, 'Erased data cannot survive in a connection read window')
  await next.commit(next.revision, [{ type: 'replacement' }], ['new'])
  assert.equal(await next.value(address('new')), 'new')
  await assert.rejects(next.value(address(values[0])), /Unknown/)
})
