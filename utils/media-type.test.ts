import {test} from 'node:test'
import assert from 'node:assert/strict'
import {MIMEType} from 'node:util'
import {MediaType} from './media-type.ts'
import {validateBase64} from './base64.ts'

test('MIME interpretation accepts standard case, whitespace and quoted parameters without changing the source', () => {
  for (const source of ['text/html; charset=utf-8', ' Text/HTML ; Charset="UTF-8" ', 'application/example;profile="a; b\\\"c"',
    'text/css; charset=utf-8', 'application/javascript; charset=utf-8', 'image/SVG+XML', 'application/x-test; name=""']) {
    const parsed = new MediaType(source), reference = new MIMEType(source)
    assert.equal(parsed.essence, reference.essence)
    assert.deepEqual(Object.entries(parsed.parameters), [...reference.params.entries()])
  }
  assert.equal(new MediaType('text/plain;; charset=utf-8;').parameters.charset, 'utf-8')
  assert.equal(new MediaType('application/x-test; boundary="AaB03x"').parameters.boundary, 'AaB03x')
})

test('ambiguous or malformed MIME is rejected at the named field, independently of payload bytes', () => {
  for (const source of ['', 'text', 'text/', 'text /html', 'text/htmljunk unexpected', '*/*', 'text/plain; charset',
    'text/plain; charset=', 'text/plain; charset="unterminated', 'text/plain; charset=utf-8; CHARSET=latin1',
    'text/plain\r\nX-Injected: yes', 'text/plain; value="\u0000"', null, 17]) {
    assert.throws(() => new MediaType(source, 'resources[2].mimeType'), /resources\[2\]\.mimeType:.*Expected a MIME type/)
  }
  for (const raw of ['?', 'AAA', 'AB==', 'AAB=', 'data:image/png;base64,AAAA', 17]) {
    assert.throws(() => validateBase64(raw, 'resources[2].blob'), /resources\[2\]\.blob/)
  }
  for (const raw of ['', 'AAAA', 'AA==', 'AAA=']) validateBase64(raw)
})

test('data URLs retain MIME parameter values as data rather than URL delimiters', async () => {
  const mime = new MediaType('Text/Plain; charset=utf-8; label="a; b#c?d,é"')
  const url = mime.dataURL('aGVsbG8=')
  assert.equal(new URL(url).hash, '')
  assert.equal(new URL(url).search, '')
  const response = await fetch(url)
  assert.equal(await response.text(), 'hello')
  const received = new MIMEType(response.headers.get('content-type')!)
  assert.equal(received.essence, 'text/plain')
  assert.equal(received.params.get('charset'), 'utf-8')
  assert.equal(decodeURIComponent(received.params.get('label')!), mime.parameters.label)
})
