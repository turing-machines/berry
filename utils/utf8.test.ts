import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createUtf8Decoder, decodeUtf8, fitsUtf8, utf8Length} from './utf8.ts'

test('allocation-free UTF-8 sizes agree with independent platform encoders, including broken UTF-16', () => {
  const encoder = new TextEncoder()
  const values = ['', 'ASCII', 'Γειά σου', '日本語', '😀🍓', '\ud800', '\udfff', 'a\ud800b\udfff', '\ud800\ud800\udfff', '\ufeff\u0000']
  for (let code = 0; code < 128; code++) values.push(String.fromCharCode(code))
  for (const point of [0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xd800, 0xdfff, 0xe000, 0xffff, 0x10000, 0x10ffff])
    values.push(String.fromCodePoint(point))
  for (const value of values) {
    const size = encoder.encode(value).length
    assert.equal(utf8Length(value), size)
    assert.equal(fitsUtf8(value, size - 1), false)
    assert.equal(fitsUtf8(value, size), true)
    assert.equal(fitsUtf8(value, size + 1), true)
    assert.equal(utf8Length(value), Buffer.byteLength(value, 'utf8'))
    assert.equal(utf8Length(value, 'json-string'), Buffer.byteLength(JSON.stringify(value)))
  }
})

test('retained UTF-8 text keeps every scalar and its BOM while malformed bytes refuse', () => {
  const source = '\ufeff\u0000ASCII\r\n\u00e9\u4e2d\ud83c\udf53'
  assert.equal(decodeUtf8(Buffer.from(source)), source)
  const enclosing = Buffer.from('prefix' + source + 'suffix')
  assert.equal(decodeUtf8(enclosing.subarray(6, enclosing.length - 6)), source)
  assert.throws(() => decodeUtf8(Uint8Array.from([0xf0, 0x9f, 0x8d])), TypeError)
  const scalar = Buffer.from('🍓'), a = createUtf8Decoder(), b = createUtf8Decoder()
  assert.equal(a.decode(scalar.subarray(0, 2), {stream: true}), '')
  assert.equal(b.decode(scalar.subarray(0, 1), {stream: true}), '')
  assert.equal(decodeUtf8(Buffer.from(source)), source)
  assert.equal(a.decode(scalar.subarray(2)), '🍓')
  assert.equal(b.decode(scalar.subarray(1)), '🍓')
})
