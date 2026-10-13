import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Memory} from './memory.ts'
import {Retained} from './retained.ts'
import {retainDocument, readDocument} from './document.ts'
import {encode, type Json} from './value.ts'

test('exact request documents share growing prefixes and preserve business JSON', async () => {
  const memory = new Memory(), messages: Json[] = []
  let bytes = 0, halfway = 0
  for (let index = 0; index < 256; index++) {
    messages.push({role: 'user', content: `${index}:` + 'evidence'.repeat(256)})
    const request = {body: {messages, model: 'fixture', tools: [{name: 'echo', schema: {type: 'string'}}]}, retry: null}
    const scope = new Retained(async ref => memory.get(ref), ref => memory.has(ref), [])
    const root = retainDocument(request, scope.memory)
    bytes += scope.values.reduce<number>((sum, value) => sum + Buffer.byteLength(encode(value)), 0)
    memory.prepare(scope.values).publish()
    if (index === 127) halfway = bytes
    if (index === 255) {
      assert.deepEqual(await readDocument(root, {get: async ref => memory.get(ref)}), request)
      assert.ok(bytes < halfway * 2.6, `Storage grew from ${halfway} to ${bytes} bytes`)
      assert.ok(bytes < 1600000, `Retained ${bytes} bytes for 512 KiB of unique evidence`)
    }
  }
})

test('document expansion distinguishes graph syntax, preserves references and supports large arrays', async () => {
  const memory = new Memory(), ref = memory.put('retained content')
  const scope = new Retained(async ref => memory.get(ref), ref => memory.has(ref), [ref])
  const input: Json = {value: {$ref: ref}, object: [['__proto__', 'business data']], array: [0, null, false, '', {}],
    concat: Array.from({length: 100000}, (_, i) => i)}
  const root = retainDocument(input, scope.memory)
  assert.deepEqual(retainDocument(Object.fromEntries(Object.entries(input).reverse()), scope.memory), root)
  assert.throws(() => retainDocument({bad: undefined} as unknown as Json, scope.memory), /Expected a JSON value/)
  memory.prepare(scope.values).publish()
  assert.deepEqual(await readDocument(root, {get: async ref => memory.get(ref)}), input)
  await assert.rejects(readDocument({$ref: ref}, {get: async ref => memory.get(ref)}), /Invalid retained document node/)
})

test('retained readers expose only captured operands and explicitly traversed content', async () => {
  const memory = new Memory(), hidden = memory.put('unrelated'), child = memory.put('child'), root = memory.put({child: {$ref: child}})
  const scope = new Retained(async ref => memory.get(ref), ref => memory.has(ref), [root])
  assert.deepEqual(Object.keys(scope.reader), ['get'])
  await assert.rejects(scope.reader.get(hidden), /outside the captured computation/)
  await assert.rejects(scope.reader.get(child), /outside the captured computation/)
  await scope.reader.get(root)
  assert.equal(await scope.reader.get(child), 'child')
  const proposed = scope.memory.put({new: 'private proposal'})
  assert.equal(memory.has(proposed.$ref), false)
})

test('growing keyed maps share pages and have subquadratic retained byte growth', async () => {
  const memory = new Memory(), value: Record<string, Json> = {}
  let bytes = 0, halfway = 0
  for (let n = 1; n <= 512; n++) {
    value['item-' + n] = {text: n + ':' + 'x'.repeat(2048)}
    const scope = new Retained(async ref => memory.get(ref), ref => memory.has(ref), [])
    const root = retainDocument(value, scope.memory)
    bytes += scope.values.reduce<number>((sum, value) => sum + Buffer.byteLength(encode(value)), 0)
    memory.prepare(scope.values).publish()
    if (n === 256) halfway = bytes
    if (n === 512) assert.deepEqual(await readDocument(root, {get: async ref => memory.get(ref)}), value)
  }
  assert.ok(bytes < halfway * 2.7, `Keyed map grew from ${halfway} to ${bytes} bytes`)
  assert.ok(bytes < 4_000_000, `Retained ${bytes} bytes for about 1 MiB of source`)
})

test('object and sequence edits share structure independently of insertion order', async () => {
  const memory = new Memory()
  const retain = (value: Json) => {
    const scope = new Retained(async ref => memory.get(ref), ref => memory.has(ref), [])
    const root = retainDocument(value, scope.memory)
    const bytes = scope.values.reduce<number>((sum, value) => sum + Buffer.byteLength(encode(value)), 0)
    memory.prepare(scope.values).publish()
    return {root, bytes}
  }
  const items = Array.from({length: 4096}, (_, i) => ({id: i, text: 'entry-' + i + '-' + 'x'.repeat(128)}))
  const array = retain(items), object = retain(Object.fromEntries(items.map(item => [String(item.id), item])))
  for (const changed of [[{id: -1, text: 'new'}, ...items], [...items.slice(0, 1777), ...items.slice(1778)],
    Object.fromEntries([...items].reverse().filter(item => item.id !== 1777).map(item => [String(item.id), item]))]) {
    const result = retain(changed)
    assert.deepEqual(await readDocument(result.root, {get: async ref => memory.get(ref)}), changed)
    assert.ok(result.bytes < (array.bytes + object.bytes) / 10, `One edit retained ${result.bytes} bytes`)
  }
})

test('document bounds count materialized occurrences, escaped strings and malformed members', async () => {
  const memory = new Memory(), writer = {get: async (ref: string) => memory.get(ref), put: (value: Json) => ({$ref: memory.put(value)})}
  let root = writer.put({kind: 'array', items: [[0, 'small']]})
  for (let depth = 0; depth < 12; depth++) root = writer.put({kind: 'array', parts: [root, root]})
  await assert.rejects(readDocument(root, writer, {bytes: 65536, nodes: 10000, entries: 64}), /entry limit/)
  await assert.rejects(readDocument(root, writer, {bytes: 65536, nodes: 8, entries: 10000}), /node limit/)
  const text = retainDocument('"'.repeat(10000), writer)
  await assert.rejects(readDocument(text, writer, {bytes: 15000, nodes: 1000, entries: 1000}), /byte limit/)
  assert.throws(() => retainDocument('"'.repeat(10000), writer, {bytes: 15000, nodes: 1000, entries: 1000}), /byte limit/)
  const duplicate = writer.put({kind: 'object', items: [[[0, 'same'], [0, 1]], [[0, 'same'], [0, 2]]]})
  await assert.rejects(readDocument(duplicate, writer), /member/)
  const old = writer.put({array: [[0, 'old format']]})
  await assert.rejects(readDocument(old, writer), /Invalid retained document/)
})

test('large object keys are content too and never create an oversized index leaf', async () => {
  const memory = new Memory(), scope = new Retained(async ref => memory.get(ref), ref => memory.has(ref), [])
  const input = {['key'.repeat(20000)]: 'value'}
  const root = retainDocument(input, scope.memory)
  assert.ok(scope.values.every(value => Buffer.byteLength(encode(value)) <= 32768))
  memory.prepare(scope.values).publish()
  assert.deepEqual(await readDocument(root, {get: async ref => memory.get(ref)}), input)
})
