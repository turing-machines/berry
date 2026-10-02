import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {jsonCodec} from './json.ts'

test('the portable codec has no host closure and preserves the same lossless JSON law', () => {
  const host = jsonCodec()
  // The guest adapter evaluates this exact closed factory in a separate realm.
  // A future dependency on a host import/cache must fail this witness.
  for (const source of ['null', 'true', '-0', '"Text"', '[1, false, null]', '({z:1,a:{n:2}})']) {
    const portable = runInNewContext(`(${jsonCodec.toString()})().encode(${source})`)
    assert.equal(portable, host.encode(JSON.parse(portable)))
  }
  for (const source of ['undefined', 'NaN', 'Infinity', '1n', '[,]', '({a:undefined})',
    '({get a(){return 1}})', 'new Date()', '(()=>{const a={};a.self=a;return a})()',
    '(()=>{let a=null;for(let i=0;i<130;i++)a=[a];return a})()']) {
    assert.throws(() => runInNewContext(`(${jsonCodec.toString()})().encode(${source})`), source)
  }
})

test('owned JSON parsing freezes complete trees without weakening the value boundary', () => {
  const codec = jsonCodec(), source = '{"z":[1,{"a":"exact"}],"__proto__":{"data":true}}'
  const value = codec.parse(source)
  assert.equal(codec.encode(value), codec.encode(JSON.parse(source)))
  assert.equal(codec.immutable(value), value)
  assert.throws(() => { (value as any).z[1].a = 'changed' }, TypeError)
  assert.throws(() => codec.parse('{"overflow":1e400}'), /finite JSON number/)
  assert.throws(() => codec.parse('['.repeat(129) + '0' + ']'.repeat(129)), /nesting/)
  assert.throws(() => codec.parse('{'))
  assert.equal(runInNewContext(`(${jsonCodec.toString()})().encode((${jsonCodec.toString()})().parse('${source}'))`), codec.encode(value))
})

test('fast encoding preserves lexical numeric keys and ignores inherited serialization hooks', () => {
  const codec = jsonCodec()
  for (const input of [{z: 1, a: {2: 'two', 10: 'ten'}}, {toJSON: 'ordinary data', a: [1, {z: 3, b: 2}]}]) {
    const expected = codec.encode(input)
    assert.equal(codec.encode(codec.immutable(input)), expected)
    assert.equal(codec.encode(codec.parse(JSON.stringify(input))), expected)
  }
  const held = codec.immutable({a: [1, 2]})
  Object.defineProperty(Object.prototype, 'toJSON', {configurable: true, value() {throw new Error('Must not run')}})
  try {assert.equal(codec.encode(held), '{"a":[1,2]}')}
  finally {delete (Object.prototype as {toJSON?: unknown}).toJSON}
})
