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
