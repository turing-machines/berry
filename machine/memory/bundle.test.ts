import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Memory, reference, references } from './memory.ts'
import { exportBundle, importBundle, streamBundle, BundleReader } from './bundle.ts'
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
  assert.deepEqual([...memory.closure(memory.put(ordinary))], [address(ordinary)])
  assert.deepEqual([...memory.closure(address(parent))], [leafRef, address(parent)])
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
    { ...value, version: 1 }, { ...value, root: address('absent') }, { ...value, unknown: true },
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

test('streaming preserves canonical UTF-8 bytes and stops traversing when its budget is exhausted', () => {
  class ObservedMemory extends Memory {
    reads = 0
    override get(ref: string): Json { this.reads++; return super.get(ref) }
  }
  const memory = new ObservedMemory()
  const leaf = memory.put({ text: 'Document: 🫐 漢字\n\"quoted\"', zero: -0 })
  const root = memory.put({ asset: reference(leaf) })
  const expected = bytes({root, values: [leaf, root].map(ref => {
    const value = memory.get(ref), block = {kind: 'value', value}
    return {ref, root: reference(address(block)), bytes: Buffer.byteLength(encode(value)), blocks: [block]}
  }), version: 2})
  const allowance = { bytes: expected.byteLength, values: 2 }
  assert.deepEqual(Buffer.concat([...streamBundle(memory, root, allowance)]), Buffer.from(expected))
  assert.deepEqual(exportBundle(memory, root, allowance), expected)
  assert.throws(() => [...streamBundle(memory, root, { ...allowance, bytes: allowance.bytes - 1 })], /byte limit/)
  assert.deepEqual(importBundle(expected).memory.get(leaf), memory.get(leaf))
  let chain = root
  for (let i = 0; i < 100; i++) chain = memory.put({ previous: reference(chain) })
  memory.reads = 0
  assert.throws(() => [...streamBundle(memory, chain, { bytes: 1_000_000, values: 5 })], /value limit/)
  assert.ok(memory.reads <= 5, 'A deep closure must stop before reading beyond its value budget')
  memory.reads = 0
  assert.throws(() => [...streamBundle(memory, chain, { bytes: 1, values: 1000 })], /byte limit/)
  assert.equal(memory.reads, 0, 'A rejected frame must not traverse content')
})

test('incremental bundle admission owns incomplete Buffer fragments after each write', () => {
  const memory = new Memory(), value = {text: 'Retained 🫐 evidence'}, root = memory.put(value)
  const bundle = exportBundle(memory, root), reader = new BundleReader(), received: ReturnType<BundleReader['write']>[number][] = []
  const transport = Buffer.alloc(7)
  for (let offset = 0; offset < bundle.length; offset += transport.length) {
    const chunk = bundle.subarray(offset, offset + transport.length)
    transport.set(chunk)
    received.push(...reader.write(transport.subarray(0, chunk.length)))
    transport.fill(0)
  }
  assert.equal(reader.finish(), root)
  const restored = new Memory()
  restored.admitPacked(new Map(received.map(item => [item.ref, item.stored])),
    new Map(received.flatMap(item => item.blocks.map(block => [block.ref, block.value] as const))))
  assert.deepEqual(restored.get(root), value)
})

test('incremental bundle admission preserves byte boundaries and refuses invalid closure or trailing data', () => {
  const memory = new Memory()
  const leaf = memory.put({text: 'Quoted \\\" brackets ]}, and emoji 🫐', data: [true, false, null, 1.25]})
  const root = memory.put({child: reference(leaf)})
  const bundle = exportBundle(memory, root)
  for (const size of [1, 2, 7, 64, bundle.length]) {
    const reader = new BundleReader({bytes: bundle.length, values: 2}), received: ReturnType<BundleReader['write']>[number][] = []
    for (let i = 0; i < bundle.length; i += size) received.push(...reader.write(bundle.subarray(i, i + size)))
    assert.equal(reader.finish(), root)
    const restored = new Memory()
    restored.admitPacked(new Map(received.map(item => [item.ref, item.stored])),
      new Map(received.flatMap(item => item.blocks.map(block => [block.ref, block.value] as const))))
    assert.deepEqual([restored.get(leaf), restored.get(root)], [memory.get(leaf), memory.get(root)])
  }
  for (const source of [bundle.slice(0, -1), Buffer.concat([bundle, Buffer.from(' ')]),
    bytes({root, values: [memory.get(root), memory.get(leaf)], version: 1})]) {
    assert.throws(() => {const reader = new BundleReader(); for (const byte of source) reader.write(Uint8Array.of(byte)); reader.finish()})
  }
})

test('packed archives share unchanged data, preserve every revision and bound expansion work', () => {
  class ObservedMemory extends Memory {
    reads = 0
    override get(ref: string): Json {this.reads++; return super.get(ref)}
  }
  const memory = new ObservedMemory(), snapshots: string[] = []
  const text = Array.from({length: 4096}, (_, n) => `retained-${n.toString(36)}\n`).join('')
  for (let revision = 0; revision < 256; revision++) snapshots.push(memory.put({text, revision}))
  const root = memory.put(snapshots.map(reference)), packed = exportBundle(memory, root)
  assert.equal(memory.reads, 0, 'Export reads stored pages without materializing logical snapshots')
  assert.ok(packed.length < Buffer.byteLength(text) * 12, `Archive repeated the fixed payload: ${packed.length}`)
  const restored = importBundle(packed)
  for (const revision of [0, 127, 255]) assert.deepEqual(restored.memory.get(snapshots[revision]!), {text, revision})
  assert.deepEqual(exportBundle(restored.memory, root), packed)
  assert.throws(() => importBundle(packed, {bytes: packed.length, values: 257, expandedBytes: text.length}), /expanded byte limit/)
  // Even with a valid physical graph and unchanged framing, admission must
  // verify logical identity before any value can become visible.
  const single = new Memory(), ref = single.put({text})
  const forged = JSON.parse(new TextDecoder().decode(exportBundle(single, ref)))
  forged.root = forged.values[0].ref = address('forged address')
  assert.throws(() => importBundle(bytes(forged)), /Invalid immutable value/)
})
