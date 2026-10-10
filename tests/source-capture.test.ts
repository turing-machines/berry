import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceCapture, type BuildInput} from '../composition/build.ts'

test('one build capture retains its first bytes independently of readers and provider buffers', async () => {
  const bytes = new TextEncoder().encode('original')
  const input: BuildInput = {read: async () => ({content: bytes}), list: async () => []}
  const capture = new SourceCapture(input)
  const first = await capture.read('main.md')
  bytes.fill(65)
  first.content.fill(66)
  assert.equal(new TextDecoder().decode((await capture.read('main.md')).content), 'original')
})

test('concurrent consumers of one captured path share its original read', async () => {
  const release = Promise.withResolvers<void>()
  let reads = 0
  const input: BuildInput = {read: async () => {
    const number = ++reads
    await release.promise
    return {content: new TextEncoder().encode(String(number))}
  }, list: async () => []}
  const capture = new SourceCapture(input)
  const first = capture.read('main.md'), second = capture.read('./main.md')
  release.resolve()
  const files = await Promise.all([first, second])
  assert.equal(reads, 1)
  assert.deepEqual(files[0], files[1])
})
