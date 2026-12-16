import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Content} from '../../memory/content.ts'
import {PortWindow} from './port-window.ts'
import {ObservationRefused} from '../observation-refused.ts'

test('independent positions survive equal outputs and expose gaps at either retention limit', async t => {
  for (const limits of [{messages: 2, bytes: 128}, {messages: 8, bytes: 6}]) {
    let consumed = 0
    const read = async () => {consumed++}
    const item = new Content('x', 128)
    const window = new PortWindow('first', limits, read)
    const fast = window.reader(), slow = window.reader()
    const origin = fast.position
    const first = Promise.all([fast.read(t.signal), slow.read(t.signal)])
    window.append('input', item)
    window.append('output', item)
    assert.deepEqual(await first, Array(2).fill({done: false, type: 'output', value: 'x'}))
    assert.equal(consumed, 1)
    const initial = fast.position
    for (let index = 0; index < 3; index++) {
      window.append('output', item)
      assert.deepEqual(await fast.read(t.signal), {done: false, type: 'output', value: 'x'})
    }
    const failure = (reason: ObservationRefused['reason']) => (error: unknown) => error instanceof ObservationRefused && error.reason === reason
    await assert.rejects(slow.read(t.signal), failure('OUTPUT_EXPIRED'))
    const fresh = window.reader()
    await assert.rejects(fresh.read(t.signal, initial), failure('OUTPUT_EXPIRED'))
    assert.deepEqual(await fresh.read(t.signal), await slow.read(t.signal))
    assert.equal(fresh.position, slow.position)
    assert.notEqual(fresh.position, fast.position)
    await fresh.read(t.signal)
    assert.equal(fresh.position, fast.position)
    window.end()
    assert.equal((await fresh.read(t.signal, fast.position)).done, true)
    assert.equal(consumed, 4)
    const replacement = new PortWindow('replacement', limits, read)
    replacement.end()
    await assert.rejects(replacement.reader().read(t.signal, origin), failure('INVALID_POSITION'))
  }
})

test('resuming after an evicted input retains the output at its original position', async t => {
  let drains = 0
  const window = new PortWindow('live', {messages: 2, bytes: 128}, async () => {drains++})
  const live = window.reader(true), both = window.reader(true), outputs = window.reader()
  const positions = [live.position]
  const same = new Content('same', 128)
  for (const type of ['output', 'input', 'output', 'input', 'input', 'input'] as const) {
    window.append(type, same)
    await live.read(t.signal)
    positions.push(live.position)
  }
  window.end()
  assert.deepEqual(await outputs.read(t.signal, positions[2]!), {done: false, type: 'output', value: 'same'})
  assert.equal(outputs.position, positions[3])
  await assert.rejects(both.read(t.signal, positions[2]!), {reason: 'OUTPUT_EXPIRED'})
  assert.equal(both.position, positions[4])
  for (const position of positions.slice(5)) {
    assert.deepEqual(await both.read(t.signal), {done: false, type: 'input', value: 'same'})
    assert.equal(both.position, position)
  }
  assert.equal((await both.read(t.signal)).done, true)
  assert.equal((await outputs.read(t.signal)).done, true)
  assert.equal((await outputs.read(t.signal, positions[0]!)).done, false)
  assert.equal(outputs.position, positions[1])
  assert.equal(drains, 2)
})

test('ephemeral stream chunks coalesce per call without consuming port capacity and drains batch multiple outputs', async t => {
  const drainedCounts: number[] = []
  const window = new PortWindow('stream', {messages: 8, bytes: 1024}, async max => {
    drainedCounts.push(max)
    return max
  })
  const live = window.reader(false, true, 'head')
  const a = new AbortController().signal, b = new AbortController().signal
  window.notifyStream(a, 'He', 0)
  window.notifyStream(a, 'llo', 2)
  window.notifyStream(b, '!', 0)
  assert.deepEqual(await live.read(t.signal), {done: false, type: 'stream', stream: a, offset: 0, value: 'Hello'})
  assert.deepEqual(await live.read(t.signal), {done: false, type: 'stream', stream: b, offset: 0, value: '!'})
  assert.deepEqual(drainedCounts, [])
  window.notifyStream(a, 'discarded', 5)
  window.notifyStream(b, 'kept', 1)
  window.clearAttempt('call/2', a)
  assert.equal((await live.read(t.signal)).value, 'kept')
  window.notifyStream(a, 'a'.repeat(65536), 14)
  window.notifyStream(b, 'after eviction', 5)
  assert.equal((await live.read(t.signal)).value, 'after eviction')
  for (const text of ['a', 'b', 'c']) window.append('output', new Content(text, 128))
  // Skip ahead with a fresh reader to force a batched drain of all buffered outputs.
  const skipper = window.reader(false, true, 'head')
  window.end()
  assert.equal((await skipper.read(t.signal)).done, true)
  assert.deepEqual(drainedCounts, [3])
})
