import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasKeys, isObject, mergeConfiguration } from './object.ts'

test('field comparisons preserve key identity, including delimiters and prototype names', () => {
  assert.equal(hasKeys({ 'a,b': 1 }, ['a', 'b']), false)
  assert.equal(hasKeys({ a: 1, 'b,c': 2 }, ['a,b', 'c']), false)
  assert.equal(hasKeys({ b: 1, a: 2 }, ['a', 'b']), true)
  assert.equal(hasKeys(Object.create({ a: 1 }), ['a']), false)
  assert.equal(hasKeys(JSON.parse('{"__proto__":1}'), ['__proto__']), true)
  for (const value of [null, undefined, [], 'text', 1, true]) {
    assert.equal(isObject(value), false)
    assert.equal(hasKeys(value, []), false)
  }
})

test('configuration merges own prototype-named fields while a null override replaces its defaults', () => {
  const defaults = JSON.parse('{"constructor":"factory","toString":"label","settings":{"obsolete":true},"nested":{"__proto__":{"enabled":true}}}')
  const overrides = JSON.parse('{"settings":null,"nested":{"__proto__":{"enabled":false}}}')
  const result = mergeConfiguration(defaults, overrides)
  assert.deepEqual(result, JSON.parse('{"constructor":"factory","toString":"label","settings":null,"nested":{"__proto__":{"enabled":false}}}'))
  assert.equal(Object.getPrototypeOf(result), Object.prototype)
  assert.equal(Object.getPrototypeOf(result.nested), Object.prototype)
  assert.equal(Object.hasOwn({}, 'enabled'), false)
})
