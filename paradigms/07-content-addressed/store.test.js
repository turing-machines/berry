import assert from 'node:assert/strict'
import { test } from 'node:test'

import { address, canonical, Store } from './store.js'

test('CANONICAL FORM: key order must not change the address', () => {
  assert.equal(canonical({ b: 1, a: 2 }), canonical({ a: 2, b: 1 }))
  assert.equal(address({ type: 'set', key: 'a', value: 1 }), address({ value: 1, key: 'a', type: 'set' }))
})

test('undefined has no canonical form — the ambiguity is refused, not guessed', () => {
  assert.throws(() => canonical(undefined), /no canonical form/)
  assert.equal(canonical({ a: 1, b: undefined }), canonical({ a: 1 }), 'an absent key and an undefined one are one value')
})

test('put is idempotent — dedup is free and provable', () => {
  const s = new Store()
  const a = s.put({ text: 'hello' })
  const b = s.put({ text: 'hello' })
  assert.equal(a, b)
  assert.equal(s.size, 1)
})

test('a merkle node commits to its children', () => {
  const s = new Store()
  const leaf = s.put({ text: 'leaf' })
  const one = s.node('root', [leaf])
  const other = s.put({ text: 'different leaf' })
  const two = s.node('root', [other])
  assert.notEqual(one, two, 'same payload, different children, different address')
})

test('tampering is detected at the read, not discovered later', () => {
  const s = new Store()
  const at = s.put({ text: 'honest' })
  s._corrupt(at, { text: 'forged' })
  assert.throws(() => s.get(at), /TAMPERED/)
})

test('a dangling child is refused at construction', () => {
  const s = new Store()
  assert.throws(() => s.node('root', ['#nothing']), /dangling child/)
})

test('THE TWO LAYERS: a rename is free, and a pin is forever', () => {
  const s = new Store()
  const v1 = s.put({ script: 'echo one' })
  s.bind('bridge', v1)
  assert.deepEqual(s.meaning('bridge'), { script: 'echo one' })

  const v2 = s.put({ script: 'echo two' })
  s.bind('bridge', v2)
  assert.deepEqual(s.meaning('bridge'), { script: 'echo two' }, 're-binding upgrades every reader of the NAME')
  assert.deepEqual(s.pinned(v1), { script: 'echo one' }, 'and the pin still answers the old text, forever')
})

test('a name can never be an identity: two questions, two resolvers', () => {
  const s = new Store()
  const at = s.put({ text: 'x' })
  s.bind('thing', at)
  assert.equal(s.meaning('thing') !== undefined, true, 'meaning() takes a NAME')
  assert.equal(s.pinned('thing'), undefined, 'pinned() takes an ADDRESS and follows nothing')
})

test('the walk verifies every node it yields', () => {
  const s = new Store()
  const a = s.put({ text: 'a' })
  const b = s.put({ text: 'b' })
  const root = s.node('root', [a, b])
  const seen = [...s.walk(root)].map(([at]) => at)
  assert.equal(seen.length, 3)
  s._corrupt(a, { text: 'forged' })
  assert.throws(() => [...s.walk(root)], /TAMPERED/)
})
