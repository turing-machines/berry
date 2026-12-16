import {test} from 'node:test'
import assert from 'node:assert/strict'
import {JsonLines} from './json-lines.ts'

test('JSON line limits follow messages across split and coalesced transport chunks', () => {
  const text = '"€"\n'.repeat(3), bytes = Buffer.byteLength('"€"\n')
  for (let split = 0; split <= text.length; split++) {
    const frames = new JsonLines(bytes)
    assert.deepEqual([...frames.push(text.slice(0, split)), ...frames.push(text.slice(split))], ['€', '€', '€'])
    frames.end()
    assert.equal(frames.pending, false)
  }
  for (const text of ['"€€"\n', '"€€']) {
    const frames = new JsonLines(bytes)
    assert.throws(() => [...frames.push(text)], /exceeds/)
  }
  const frames = new JsonLines(bytes)
  assert.deepEqual([...frames.push('"€"')], [])
  assert.throws(() => frames.end(), /incomplete/)
})

test('a valid prefix is observed before a later invalid frame regardless of transport segmentation', () => {
  for (const chunks of [['1\nnope\n'], ['1\n', 'nope\n']]) {
    const frames = new JsonLines(8), observed: unknown[] = []
    assert.throws(() => {for (const chunk of chunks) for (const value of frames.push(chunk)) observed.push(value)}, SyntaxError)
    assert.deepEqual(observed, [1])
  }
})
