import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BLOCKS, MESSAGES, PIPELINE, pass, run, upTo } from './passes.js'

const tape = () => [
  { type: 'assistant', payload: 'older than the floor' },
  { type: 'user', payload: 'the floor block', floor: true },
  { type: 'user', payload: 'a stale one', stale: true },
  { type: 'data', name: 'notes.txt', size: 12, blob: '#a' },
  { type: 'data', name: 'later.txt', size: 34, blob: '#b' },
  { type: 'assistant', payload: 'my key is sk-abcdef123456 and it is long enough to be clipped away' },
]

test('the pipeline is DATA — printable, sliceable, bisectable', () => {
  assert.deepEqual(
    PIPELINE.map((p) => p.name),
    ['floor', 'drop-stale', 'to-messages', 'quote', 'admit-bytes', 'clip', 'redact', 'measure'],
  )
})

test('each pass does one job, provable by running the prefix', () => {
  const afterFloor = run(upTo(PIPELINE, 'floor'), tape())
  assert.equal(afterFloor.length, 5, 'the floor pass drops what is below the floor and nothing else')
  const afterStale = run(upTo(PIPELINE, 'drop-stale'), tape())
  assert.equal(afterStale.length, 4)
  assert.ok(afterStale.every((b) => !b.stale))
})

test('a shape violation names the PASS, not a stack trace 200 frames deep', () => {
  const broken = [...PIPELINE.slice(0, 2), pass('bad', BLOCKS, MESSAGES, () => 'not an array')]
  assert.throws(() => run(broken, tape()), /pass "bad" produced something that is not messages\[\]/)
  const misfed = [pass('needs-messages', MESSAGES, MESSAGES, (x) => x)]
  assert.throws(() => run(misfed, tape()), /pass "needs-messages" was handed something that is not messages\[\]/)
})

test('the whole pipeline produces a measured context', () => {
  const ctx = run(PIPELINE, tape())
  assert.ok(ctx.bytes > 0)
  assert.equal(ctx.messages.length, 4)
  assert.match(ctx.messages.at(-1).text, /clipped/)
})

test('BISECTING a bad output: run prefixes until the wrong thing appears', () => {
  const badAt = (name) => run(upTo(PIPELINE, name), tape())
  assert.ok(badAt('to-messages').every((m) => m.role))
  const admitted = badAt('admit-bytes').filter((m) => m.blob)
  assert.equal(admitted.length, 1, 'exactly one data block keeps its bytes — and we know WHICH pass decided')
  assert.equal(admitted[0].text, '[later.txt: 34 bytes]')
})

test('the redact pass counts what it scrubbed — evidence, never a placeholder', () => {
  const only = [...PIPELINE.slice(0, 3), PIPELINE.find((p) => p.name === 'redact')]
  const out = run(only, tape())
  assert.match(out.at(-1).text, /\[secret: 15 chars redacted\]/)
})

test('a trace records every intermediate shape — the reviewer reads the film', () => {
  const { steps } = run(PIPELINE, tape(), { trace: true })
  assert.equal(steps.length, PIPELINE.length)
  assert.deepEqual(
    steps.map((s) => s.pass),
    PIPELINE.map((p) => p.name),
  )
})

test('adding a requirement adds a PASS, it does not edit one', () => {
  const withBanner = [
    ...upTo(PIPELINE, 'redact'),
    pass('banner', MESSAGES, MESSAGES, (ms) => [{ role: 'user', text: '[mail] answer the standing ask' }, ...ms]),
    PIPELINE.at(-1),
  ]
  const ctx = run(withBanner, tape())
  assert.match(ctx.messages[0].text, /\[mail\]/)
  assert.equal(PIPELINE.length, 8, 'and the original pipeline was not touched')
})
