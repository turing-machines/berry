import {test} from 'node:test'
import assert from 'node:assert/strict'
import {utf8Length} from './utf8.ts'

test('allocation-free UTF-8 sizes agree with independent platform encoders, including broken UTF-16', () => {
  const encoder = new TextEncoder()
  const values = ['', 'ASCII', 'Привет', '日本語', '😀🍓', '\ud800', '\udfff', 'a\ud800b\udfff', '\ud800\ud800\udfff', '\ufeff\u0000']
  for (let point = 0; point <= 0xffff; point++) values.push(String.fromCharCode(point))
  for (let point = 0x10000; point <= 0x10ffff; point += 1021) values.push(String.fromCodePoint(point))
  for (const value of values) {
    assert.equal(utf8Length(value), encoder.encode(value).length)
    assert.equal(utf8Length(value), Buffer.byteLength(value, 'utf8'))
  }
})
