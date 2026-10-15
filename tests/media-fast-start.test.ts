import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fastStart} from '../utils/mp4.ts'
import {ascii, box, chunkOffsets, chunks, concat, full, trailing, types} from './fixtures/mp4.ts'

test('an index after the media data moves ahead of it and every chunk stays addressable', () => {
  for (const wide of [false, true]) {
    const original = trailing(wide), result = fastStart(original)
    assert.deepEqual(types(original), ['ftyp', 'free', 'mdat', 'moov'])
    assert.deepEqual(types(result), ['ftyp', 'moov', 'free', 'mdat'])
    assert.equal(result.length, original.length)
    const before = chunkOffsets(original), after = chunkOffsets(result)
    chunks.forEach((chunk, entry) => {
      assert.deepEqual(original.subarray(before[entry], before[entry]! + chunk.length), chunk)
      assert.deepEqual(result.subarray(after[entry], after[entry]! + chunk.length), chunk)
    })
    assert.deepEqual(fastStart(result), result, 'A fast-start file is already arranged')
  }
})

test('files that are not a rearrangeable progressive MP4 are kept as they are', () => {
  const ready = fastStart(trailing(false))
  const cases = {
    'already fast-start': ready,
    'not an MP4': ascii('plain text, not a box structure'),
    'truncated box': trailing(false).subarray(0, 40),
    'fragmented': concat(trailing(false), box('moof')),
    'auxiliary sample offsets': trailing(false, [full('saio', new Uint8Array(8))]),
  }
  for (const [name, file] of Object.entries(cases)) assert.equal(fastStart(file), file, name)
})
