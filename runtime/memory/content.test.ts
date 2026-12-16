import {test} from 'node:test'
import assert from 'node:assert/strict'
import {hash} from 'node:crypto'
import {Content} from './content.ts'
import {capture, copyWithSize} from './value.ts'

test('content pins immutable values and has one identity independent of property insertion', () => {
  const input = {last: [{text: 'kept'}], first: -0}
  const content = new Content(input, 512)
  assert.equal(content.ref, new Content({first: 0, last: [{text: 'kept'}]}, 512).ref)
  input.last[0]!.text = 'changed'
  assert.deepEqual(content.value, {first: 0, last: [{text: 'kept'}]})
  assert.throws(() => Object.assign(content, {ref: 'another'}), TypeError)
  assert.throws(() => Object.assign(content.value!, {first: 42}), TypeError)
  const message = structuredClone(content)
  const received = Content.verify(message, content.bytes)
  assert.deepEqual(received, content)
  assert.notEqual(received.value, message.value)
  assert.equal(Content.verify(content, content.bytes), content)
  for (const item of [content, {...message, bytes: 1}]) {
    assert.throws(() => Content.verify(item, content.bytes - 1), RangeError)
    assert.throws(() => Content.verify(item, 0), /Invalid value byte limit/)
    assert.throws(() => Content.verify(item, Infinity), /Invalid value byte limit/)
  }
  assert.throws(() => Content.verify({...message, bytes: 1}, content.bytes), /identity mismatch/)
  assert.throws(() => Content.verify({...message, value: null}, content.bytes), /identity mismatch/)
  const unusual = capture(JSON.parse('{"__proto__":{"safe":true}}'), 512)
  assert.ok(unusual !== null && typeof unusual === 'object')
  assert.equal(Object.getPrototypeOf(unusual), Object.prototype)
  assert.equal(Object.hasOwn(unusual, '__proto__'), true)
  assert.deepEqual(unusual, JSON.parse('{"__proto__":{"safe":true}}'))
  const copy = copyWithSize(unusual, 512).value
  assert.deepEqual(Object.getOwnPropertyDescriptor(copy, '__proto__'),
    {value: {safe: true}, writable: true, enumerable: true, configurable: true})
})

test('value capture refuses non-data and charges encoded bytes before accepting a value', () => {
  let reads = 0
  const accessor = {get data() {reads++; return 'unexpected'}}
  const cyclic: unknown[] = []
  cyclic.push(cyclic)
  for (const input of [accessor, cyclic, [undefined], [NaN], new Date(), new Array(2), {x: Infinity}, {[Symbol()]: 1}])
    assert.throws(() => capture(input, 512))
  assert.equal(reads, 0)
  assert.equal(capture('é', 4), 'é')
  assert.throws(() => capture('é', 3), /byte limit/)
  assert.throws(() => capture({longKey: true}, 5), /byte limit/)
  assert.throws(() => capture(['a'.repeat(200), 'b'.repeat(200)], 300), /byte limit/)
  const mixed = {'10': ['🫐', -0, null, {}], '2': {'é': '\n\u0000"\\', empty: []}}
  const bytes = Buffer.byteLength(JSON.stringify(mixed))
  assert.equal(new Content(mixed, bytes).bytes, bytes)
  assert.throws(() => new Content(mixed, bytes - 1), /byte limit/)
})

test('content hashes lexical JSON for nested index keys and never calls inherited serializers', () => {
  const cases = [
    [{z: {}, a: [true, {c: 3, b: 'x'}]}, '{"a":[true,{"b":"x","c":3}],"z":{}}'],
    [[{2: 'two', 10: 'ten', '!': 0}], '[{"!":0,"10":"ten","2":"two"}]'],
  ] as const
  const verify = () => {
    for (const [input, text] of cases) {
      const content = new Content(input, Buffer.byteLength(text))
      assert.equal(content.ref, 'sha256:' + hash('sha256', text))
      assert.equal(content.bytes, Buffer.byteLength(text))
    }
  }
  verify()
  for (const prototype of [Object.prototype, Array.prototype]) {
    Object.defineProperty(prototype, 'toJSON', {configurable: true, get() {throw new Error('Unexpected serializer lookup')}})
    try {verify()} finally {Reflect.deleteProperty(prototype, 'toJSON')}
  }
})

test('sizing a checkpoint reads each input field once and refuses an oversized prefix', () => {
  const reads: PropertyKey[] = []
  const fields = {a: 'one', b: '雪'.repeat(60), c: []}
  const input = new Proxy(fields, {getOwnPropertyDescriptor(target, key) {
    reads.push(key)
    return Reflect.getOwnPropertyDescriptor(target, key)
  }})
  const text = JSON.stringify(fields)
  const bytes = Buffer.byteLength(text)
  for (const limit of [bytes, bytes * 6]) {
    reads.length = 0
    const content = new Content(input, limit)
    assert.equal(content.bytes, bytes)
    assert.equal(content.ref, 'sha256:' + hash('sha256', text))
    assert.deepEqual(reads, ['a', 'b', 'c'])
  }
  reads.length = 0
  assert.throws(() => new Content(input, 80), RangeError)
  assert.deepEqual(reads, ['a', 'b'])
})
