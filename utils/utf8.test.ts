import {test} from 'node:test'
import assert from 'node:assert/strict'
import {decodeUtf8, utf8Length} from './utf8.ts'

test('UTF-8 size agrees with the native encoder for every UTF-16 code unit and surrogate boundary', () => {
  const encoder = new TextEncoder()
  for (let code = 0; code <= 0xffff; code++) {
    const value = String.fromCharCode(code)
    for (const text of [value, '\ud800' + value, value + '\udc00'])
      assert.equal(utf8Length(text), encoder.encode(text).length, code.toString(16))
  }
})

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

test('retained UTF-8 text keeps every scalar and its BOM while malformed bytes refuse', () => {
  const source = '\ufeff\u0000ASCII\r\n\u00e9\u4e2d\ud83c\udf53'
  assert.equal(decodeUtf8(Buffer.from(source)), source)
  const enclosing = Buffer.from('prefix' + source + 'suffix')
  assert.equal(decodeUtf8(enclosing.subarray(6, enclosing.length - 6)), source)
  for (const bytes of [[0x80], [0xc0, 0xaf], [0xe0, 0x80, 0x80], [0xed, 0xa0, 0x80],
    [0xf4, 0x90, 0x80, 0x80], [0xf0, 0x9f, 0x8d], [0xff]]) {
    assert.throws(() => decodeUtf8(Uint8Array.from(bytes)), TypeError)
    assert.equal(decodeUtf8(Buffer.from('next')), 'next', 'A rejected input cannot poison the next independent decode')
  }
})
