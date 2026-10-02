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
