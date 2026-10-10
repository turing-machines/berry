import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {scriptValue} from './html.ts'

test('script data preserves JSON values without introducing HTML delimiters or literal line separators', () => {
  const original = {text: '</script><script>unexpected()</script>\u2028\u2029', other: 'Привет 😀 & " \\'}
  const encoded = scriptValue(original)
  assert.doesNotMatch(encoded, /[<\u2028\u2029]/)
  assert.deepEqual(JSON.parse(encoded), original)
  assert.equal(runInNewContext(`JSON.stringify(${encoded})`), JSON.stringify(original))
})
