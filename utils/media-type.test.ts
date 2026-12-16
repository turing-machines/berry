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

test('data URLs preserve the MIME a real consumer receives, including structured suffixes and quoted parameters', async () => {
  for (const source of ['image/svg+xml', 'application/ld+json', 'Text/Plain; charset=utf-8; label="a; b\\\"c"', 'text/plain; label="a%20b"']) {
    const mime = new MediaType(source), url = mime.dataURL('aGVsbG8=')
    const response = await fetch(url), received = new MIMEType(response.headers.get('content-type')!)
    assert.equal(await response.text(), 'hello')
    assert.equal(received.essence, mime.essence)
    assert.deepEqual([...received.params.entries()], Object.entries(mime.parameters))
  }
  for (const label of ['a,b', 'a#b', 'a?b', 'é', 'a\tb'])
    assert.throws(() => new MediaType(`text/plain; label="${label}"`).dataURL('aGVsbG8='), /byte resource/)
})
