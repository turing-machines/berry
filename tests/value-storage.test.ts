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

test('both stores return only selected canonical pages and preserve all logical JSON types', async t => {
  for (const kind of ['memory', 'sqlite']) await t.test(kind, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'berry-value-read-'))
    const opened: History[] = []
    t.after(async () => {for (const history of opened) await history.close(); await rm(directory, {recursive: true, force: true})})
    const store = kind === 'memory' ? new MemoryStore() : new FileStore(join(directory, 'history.sqlite'))
    const history = await History.open(store, () => 'value-read', { cacheBytes: 0 })
    opened.push(history)
    const values: Json[] = [null, true, false, 0, -1, 1.5, 1e21, 1e-7, Number.MIN_VALUE, Number.MAX_VALUE,
      -Number.MAX_VALUE, Number.MAX_SAFE_INTEGER, '', 'null', 'true', '0', '\u0000\b\n\t"\\\ufeff\ud800',
      [], {}, ['plain', false, null, 0], { z: ['text', null], a: { '"\\': 0, ['__proto__']: 'data' } }]
    let nested: Json = 'leaf'
    for (let i = 0; i < 126; i++) nested = { nested }
    values.push(nested)
    await history.commit(history.revision, [{ type: 'types' }], values)
    for (const value of values) {
      const ref = address(value)
      assert.deepEqual(await history.value(ref), value)
    }
    const record = JSON.parse((await Array.fromAsync(store.read()))[1]!) as {blocks: Record<string, Json>}
    const blocks = Object.entries(record.blocks)
    for (let offset = 0; offset < blocks.length; offset += 32) {
      const selected = blocks.slice(offset, offset + 32)
      assert.deepEqual(await store.get(selected.map(([ref]) => ({sequence: 1, ref}))), selected.map(([, block]) => encode(block)),
        'The worker must not return surrounding record data or coerce JSON types')
    }
    const ref = blocks[0]![0]
    assert.deepEqual(await store.get([{sequence: 1, ref: address('absent')}, {sequence: 99, ref}, {sequence: 0, ref}]), [undefined, undefined, undefined])
    for (const ref of ['$.commit', '__proto__', 'sha256:"', `sha256:${'0'.repeat(64)}" OR 1=1`]) {
      await assert.rejects(store.get([{sequence: 1, ref}]), /reference/)
    }
    for (const sequence of [-1, NaN, 0.5]) await assert.rejects(store.get([{sequence, ref}]), /sequence/)
    for (const batch of [[], Array(33).fill({sequence: 1, ref})]) await assert.rejects(store.get(batch), /batch/)
    assert.equal(history.available, true)
  })
})

test('a packed content admission sends only selected payloads across the worker and preserves closure bytes after reopening', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-packed-read-'))
  const opened: History[] = []
  t.after(async () => {for (const history of opened) await history.close(); await rm(directory, {recursive: true, force: true})})
  const path = join(directory, 'history.sqlite'), store = new FileStore(path)
  const first = await History.open(store, () => 'packed-read', { cacheBytes: 0 })
  opened.push(first)
  const values = Array.from({ length: 32 }, (_, i) => ({ raw: Buffer.alloc(8192, i).toString('base64'), mediaType: 'application/octet-stream' }))
  const root = { resources: values.map(value => reference(address(value))) }
  await first.commit(1, [{ type: 'packed' }], [...values, root])
  const record = JSON.parse((await Array.fromAsync(store.read()))[1]!) as {blocks: Record<string, Json>}
  const blocks = Object.entries(record.blocks), firstPage = blocks[0]![0]
  let transferred = 0
  for (let offset = 0; offset < blocks.length; offset += 32) {
    const selected = blocks.slice(offset, offset + 32)
    const encoded = await store.get(selected.map(([ref]) => ({sequence: 1, ref})))
    assert.deepEqual(encoded, selected.map(([, value]) => encode(value)))
    transferred += encoded.reduce<number>((sum, value) => sum + Buffer.byteLength(value!), 0)
  }
  assert.equal(transferred, blocks.reduce((size, [, value]) => size + Buffer.byteLength(encode(value)), 0))
  assert.ok(transferred < [...values, root].reduce((size, value) => size + Buffer.byteLength(encode(value)), 0))
  const bundle = await first.export(address(root))
  await first.close()
  const restoredStore = new FileStore(path)
  const next = await History.open(restoredStore, () => 'unused', { cacheBytes: 0 })
  opened.push(next)
  assert.deepEqual(await next.export(address(root)), bundle)
  assert.deepEqual(await next.value(address(root)), root)
  await next.reset(next.generation)
  assert.deepEqual(await restoredStore.get([{sequence: 1, ref: firstPage}]), [undefined], 'Erased data cannot survive in a connection read window')
  await next.commit(next.revision, [{ type: 'replacement' }], ['new'])
  assert.equal(await next.value(address('new')), 'new')
  await assert.rejects(next.value(address(values[0])), /Unknown/)
})
