import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Memory, reference} from './memory.ts'
import {retainText, readText, chunkLimits} from './chunks.ts'
import {encode, type Json} from './value.ts'

function fixture() {
  const memory = new Memory()
  let storedBytes = 0
  return {memory, get bytes() {return storedBytes}, writer: {put(value: Json) {
    const before = memory.size, ref = memory.put(value)
    if (memory.size !== before) storedBytes += Buffer.byteLength(encode(value))
    return reference(ref)
  }}, reader: {get: async (ref: string) => memory.get(ref)}}
}

test('content trees preserve exact text and deterministically share earlier chunks', async () => {
  const f = fixture()
  for (const text of ['', 'small', '🍓\u0000\n"\\'.repeat(5000), '\ud800'.repeat(5000)]) {
    const root = retainText(text, f.writer), before = f.bytes
    assert.deepEqual(retainText(text, f.writer), root)
    assert.equal(f.bytes, before)
    assert.equal(await readText(root, f.reader), text)
  }
})

test('edits at either end and in the middle do not retain another whole document', async () => {
  const f = fixture()
  const rows = Array.from({length: 4000}, (_, i) => `${i}: ${Math.imul(i, 2654435761) >>> 0} ${'immutable '.repeat(10)}\n`)
  const original = rows.join(''), root = retainText(original, f.writer), before = f.bytes
  for (const text of ['prefix\n' + original, original + 'suffix\n', original.slice(0, 12345) + 'inserted' + original.slice(12345)]) {
    const changed = retainText(text, f.writer)
    assert.equal(await readText(changed, f.reader), text)
  }
  assert.equal(await readText(root, f.reader), original)
  assert.ok(f.bytes - before < before / 2, `Edits retained ${f.bytes - before} bytes beside ${before} original bytes`)
})

test('expanded output and work are bounded before shared graphs can explode', async () => {
  const f = fixture()
  let root = f.writer.put({text: 'x'.repeat(1024)}), bytes = 1024
  for (let depth = 0; depth < 16; depth++) {
    bytes *= 2
    root = f.writer.put({parts: [root, root], bytes})
  }
  let reads = 0
  await assert.rejects(readText(root, {async get(ref) {reads++; return f.memory.get(ref)}}, {bytes: 4096, nodes: 100}), /byte limit/)
  assert.equal(reads, 1)
  const lying = f.writer.put({parts: [root, root], bytes: 1})
  await assert.rejects(readText(lying, f.reader, {bytes: 4096, nodes: 100}), /byte limit/)
  const empty = f.writer.put({text: ''})
  const emptyBranch = f.writer.put({parts: Array(32).fill(empty), bytes: 1})
  await assert.rejects(readText(emptyBranch, f.reader, {bytes: 4096, nodes: 8}), /node limit/)
})

test('malformed, cyclic, oversized and incomplete trees refuse without a fallback format', async () => {
  const f = fixture(), leaf = f.writer.put({text: 'one'})
  for (const node of [{parts: [leaf], bytes: 2}, {text: 'x'.repeat(chunkLimits.leafBytes + 1)},
    {parts: [], bytes: 1}, {parts: [leaf], bytes: -1}, {text: 'one', extra: true}, {concat: [leaf]}]) {
    const root = f.writer.put(node)
    await assert.rejects(readText(root, f.reader), /Invalid content|leaf limit/)
  }
  await assert.rejects(readText(leaf, {async get() {return {parts: [leaf], bytes: 3}}}), /Invalid content graph/)
  await assert.rejects(readText(leaf, {async get() {throw new Error('Missing block')}}), /Missing block/)
  assert.throws(() => retainText('oversized', f.writer, {bytes: 2, nodes: 100}), /byte limit/)
})
