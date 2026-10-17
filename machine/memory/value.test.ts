import {test} from 'node:test'
import assert from 'node:assert/strict'
import {address, append, encode, immutable, EncodedValue, type Json} from './value.ts'

test('encoded values bind an owned snapshot to canonical identity and UTF-8 size without retaining payload encodings', () => {
  const source = {text: '🍓\n"exact"', nested: [{a: 1}]}, prepared = new EncodedValue(source)
  const original = encode(source)
  source.text = 'changed'; source.nested[0]!.a = 2
  assert.equal(encode(prepared.value), original)
  assert.equal(prepared.ref, address(JSON.parse(original)))
  assert.equal(prepared.bytes, Buffer.byteLength(original))
  assert.deepEqual(Object.keys(prepared), [])
  assert.throws(() => Object.defineProperty(prepared, 'bytes', {value: 0}), TypeError)
  assert.throws(() => {(prepared.value as any).nested[0].a = 3}, TypeError)
  const restored = EncodedValue.parse(original)
  assert.equal(restored.ref, prepared.ref)
  assert.equal(restored.bytes, prepared.bytes)
  assert.deepEqual(restored.value, prepared.value)
  for (const text of ['{"z":1,"a":2}', '1.0', '-0', '[1, 2]', '{"duplicate":1,"duplicate":2}'])
    assert.throws(() => EncodedValue.parse(text), /canonical/)
  assert.throws(() => EncodedValue.parse('{"n":1e400}'), /finite/)
  assert.throws(() => new EncodedValue({value: undefined}), /JSON value/)
})

test('snapshots reuse owned descendants while isolating untrusted and caller-frozen data', () => {
  const source = {nested: [{text: 'original'}]}, held = immutable(source)
  const next = immutable({previous: held.nested, added: source.nested})
  assert.equal(next.previous, held.nested)
  assert.notEqual(next.added, source.nested)
  source.nested[0]!.text = 'changed'
  assert.equal(next.added[0]!.text, 'original')
  assert.throws(() => { next.previous[0]!.text = 'changed' }, TypeError)
  const frozen = Object.freeze({nested: {text: 'caller-owned'}}), copy = immutable({frozen})
  frozen.nested.text = 'changed'
  assert.equal(copy.frozen.nested.text, 'caller-owned')
  assert.notEqual(copy.frozen, frozen)
})

test('snapshot sharing preserves canonical values, hostile property checks and the full depth limit', () => {
  const values: unknown[] = [null, true, false, -0, 1e25, 'quoted\ntext', [], {},
    JSON.parse('{"__proto__":{"ordinary":true},"a":[1,null,false]}')]
  for (const value of values) assert.deepEqual(immutable(value), JSON.parse(encode(value)))
  let deep: Json = null
  for (let i = 0; i < 128; i++) deep = [deep]
  const held = immutable(deep)
  assert.equal(immutable(held), held)
  assert.throws(() => immutable([held]), /nesting exceeds 128/)
  const cycle: unknown[] = []
  cycle.push(cycle)
  const getter = {get unsafe() {throw Error('Getter must not execute')}}
  const symbol = {[Symbol('hidden')]: 1}
  const hidden = Object.defineProperty({}, 'hidden', {value: 1})
  const sparse = Array(2)
  const extra = Object.assign([1], {extra: true})
  for (const value of [undefined, NaN, Infinity, 1n, () => {}, new Date(), cycle, getter, symbol, hidden, sparse, extra]) {
    assert.throws(() => encode(value))
    assert.throws(() => immutable(value))
    assert.throws(() => immutable({held, value}))
  }
})

test('appending to a snapshot array equals snapshotting the extended array without walking its prefix again', () => {
  const held: readonly Json[] = immutable([{a: 1}, 'b']), item = {z: 1, a: [2]}
  const appended = append(held, item)
  item.a.push(3)
  assert.deepEqual(appended, [{a: 1}, 'b', {z: 1, a: [2]}], 'The element is snapshotted as it was appended')
  assert.ok(Object.isFrozen(appended) && Object.isFrozen(appended[2]))
  assert.equal(immutable(appended), appended, 'The extension is an owned snapshot')
  assert.equal(encode(appended), '[{"a":1},"b",{"a":[2],"z":1}]')
  assert.deepEqual(held, [{a: 1}, 'b'], 'The prefix is unchanged')
  assert.deepEqual(append([1], 2), [1, 2], 'An array this codec did not snapshot is validated whole')
  let deep: Json = null
  for (let i = 0; i < 127; i++) deep = [deep]
  assert.equal(append(immutable([]), deep).length, 1)
  assert.throws(() => append(immutable([]), [deep]), /nesting exceeds 128/)
})
