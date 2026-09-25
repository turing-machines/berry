import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Memory, reference, references } from './memory.ts'
import { exportBundle, importBundle } from './bundle.ts'
import { address, encode, type Json } from './value.ts'

const bytes = (value: unknown) => new TextEncoder().encode(encode(value))

test('memory publishes closed immutable batches and follows only explicit content references', () => {
  const memory = new Memory(), leaf = { text: 'shared' }, leafRef = address(leaf)
  const parent = { dependency: reference(leafRef) }
  const prepared = memory.prepare([parent, leaf])
  leaf.text = 'changed'
  assert.equal(memory.size, 0)
  prepared.publish()
  assert.equal(memory.size, 2)
  assert.deepEqual(memory.get(leafRef), { text: 'shared' })
  assert.throws(() => { (memory.get(leafRef) as { text: string }).text = 'mutated' }, TypeError)
  const missing = address('missing')
  assert.throws(() => memory.prepare(['must not leak', reference(missing)]), /Unresolved/)
  assert.equal(memory.has(address('must not leak')), false)
  const ordinary = { text: missing, schema: { $ref: '#/$defs/Thing' }, description: { $ref: missing, name: 'literal' } }
  assert.deepEqual(references(ordinary), [])
  assert.deepEqual(memory.closure(memory.put(ordinary)), [address(ordinary)])
  assert.deepEqual(memory.closure(address(parent)), [leafRef, address(parent)])
  assert.throws(() => reference('unaddressed'), /Invalid/)
})

test('a bundle is exactly its root closure, reproducible across insertion orders', () => {
  const first = new Memory(), second = new Memory()
  const leaf = 'shared content', leafRef = address(leaf)
  const left = { left: reference(leafRef) }, right = { right: reference(leafRef) }
  const root = { children: [reference(address(left)), reference(address(right))] }
  first.prepare([leaf, left, right, root, 'unrelated private content']).publish()
  second.prepare([root, right, left, leaf]).publish()
  const bundle = exportBundle(first, address(root))
  assert.deepEqual(bundle, exportBundle(second, address(root)))
  assert.equal(new TextDecoder().decode(bundle).includes('private'), false)
  const imported = importBundle(bundle)
  assert.equal(imported.root, address(root))
  assert.equal(imported.memory.size, 4)
  assert.deepEqual(exportBundle(imported.memory, imported.root), bundle)
  assert.deepEqual(imported.memory.get(leafRef), leaf)
})

test('bundle admission rejects corruption, missing content, extras, duplicates and noncanonical framing', () => {
  const memory = new Memory(), leaf = memory.put('content'), root = memory.put({ dependency: reference(leaf) })
  const bundle = exportBundle(memory, root)
  const value = JSON.parse(new TextDecoder().decode(bundle)) as { version: number; root: string; values: Json[] }
  for (const invalid of [
    { ...value, version: 2 }, { ...value, root: address('absent') }, { ...value, unknown: true },
    { ...value, values: value.values.slice(1) }, { ...value, values: ['modified', value.values[1]!] },
    { ...value, values: [...value.values, 'unreachable'] }, { ...value, values: [...value.values, value.values[0]!] },
    { ...value, values: [...value.values].reverse() }, { ...value, values: [] },
  ]) assert.throws(() => importBundle(bytes(invalid)))
  assert.throws(() => importBundle(new TextEncoder().encode(JSON.stringify(value, null, 2))), /canonical/)
  assert.throws(() => importBundle(bundle.slice(0, -1)))
  assert.throws(() => importBundle(Uint8Array.of(0xff)))
  assert.throws(() => importBundle(bundle, { bytes: bundle.length - 1, values: 2 }), /byte limit/)
  assert.throws(() => importBundle(bundle, { bytes: bundle.length, values: 1 }), /canonical/)
  assert.throws(() => exportBundle(memory, root, { bytes: bundle.length, values: 1 }), /value limit/)
  assert.throws(() => exportBundle(memory, root, { bytes: bundle.length - 1, values: 2 }), /byte limit/)
  assert.throws(() => importBundle(bundle, { bytes: Infinity, values: 2 }), /limits/)
})

test('closure traversal handles long graphs and framing preserves the full value depth allowance', () => {
  const memory = new Memory()
  let root = memory.put(null)
  for (let index = 0; index < 4096; index++) root = memory.put({ previous: reference(root) })
  const bundle = exportBundle(memory, root)
  assert.equal(importBundle(bundle).memory.size, 4097)
  let deep: Json = null
  for (let index = 0; index < 128; index++) deep = [deep]
  const ref = memory.put(deep), imported = importBundle(exportBundle(memory, ref))
  assert.deepEqual(imported.memory.get(ref), deep)
})
