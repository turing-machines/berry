import assert from 'node:assert/strict'
import test from 'node:test'

import { TextBridge } from '../../adapters/computer/text-bridge.ts'

test('TextBridge projects complete UTF-8 JSON and preserves undecodable bytes', () => {
  const bridge = new TextBridge()
  assert.deepEqual(bridge.accept({
    kind: 'stdout',
    bytes: new TextEncoder().encode('{"ok":true}'),
  }), [{ stream: 'stdout', part: { kind: 'json', value: { ok: true } } }])
  const bytes = Uint8Array.from([0xff, 0xfe])
  const binary = bridge.accept({ kind: 'stderr', bytes })
  assert.equal(binary[0]?.part.kind, 'bytes')
  if (binary[0]?.part.kind === 'bytes') assert.deepEqual(binary[0].part.bytes, bytes)
  assert.deepEqual(bridge.finish(), [])
})

test('TextBridge decodes a chunked blob frame without changing its bytes', () => {
  const bridge = new TextBridge()
  const source = Uint8Array.from([0, 1, 2, 10, 255])
  const header = new TextEncoder().encode(`\0berry-blob-v1:${source.byteLength}\n`)
  assert.deepEqual(bridge.accept({ kind: 'stdout', bytes: header.slice(0, 5) }), [])
  assert.deepEqual(bridge.accept({ kind: 'stdout', bytes: header.slice(5) }), [])
  const frames = bridge.accept({ kind: 'stdout', bytes: source })
  assert.equal(frames.length, 1)
  assert.equal(frames[0]?.part.kind, 'bytes')
  if (frames[0]?.part.kind === 'bytes') assert.deepEqual(frames[0].part.bytes, source)
  assert.deepEqual(bridge.finish(), [])
})
