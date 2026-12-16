import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {ACPDeadline} from '../adapters/acp/deadline.ts'
import {ACPTransport} from '../adapters/acp/transport.ts'
import type {ProcessHandle} from '../adapters/process/contract.ts'

test('ACP work is bounded by inactivity: a native update proves the agent alive and renews it, and a question pauses it', t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  let now = 0
  const tick = (milliseconds: number) => {now += milliseconds; t.mock.timers.tick(milliseconds)}
  const deadline = new ACPDeadline({setup: 5, work: 0.08, human: 0.08}, () => now)
  try {
    deadline.enter('work')
    for (let index = 0; index < 5; index++) {tick(40); deadline.alive()}
    assert.equal(deadline.signal.aborted, false, 'An agent that keeps reporting outlives its inactivity window')
    const question = deadline.question()
    tick(160)
    assert.equal(deadline.signal.aborted, false, 'Waiting for a person is not agent inactivity')
    assert.equal(question.aborted, true)
    assert.match(question.reason.message, /question allowance expired/)
    deadline.enter('work')
    tick(160)
    assert.equal(deadline.signal.aborted, true)
    assert.match(deadline.signal.reason.message, /went silent/)
  } finally {deadline.close()}
})

test('native replay pauses cumulative setup and returns only its remaining allowance', () => {
  let now = 0
  const deadline = new ACPDeadline({setup: 5, work: 5, human: 5}, () => now)
  try {
    now = 4000; deadline.enter('work')
    for (let beat = 0; beat < 32; beat++) {now += 500; deadline.alive()}
    deadline.enter('setup')
    assert.equal(deadline.signal.aborted, false, 'Live replay does not spend setup time')
    now = 20500; deadline.enter('work')
    for (let beat = 0; beat < 19; beat++) {now += 500; deadline.alive()}
    deadline.enter('setup')
    now = 30600; deadline.enter('work')
    assert.equal(deadline.signal.aborted, true, 'Returning from replay does not replenish setup')
  } finally {deadline.close()}
})

test('each question has its own allowance and expiry closes only that question', async () => {
  const deadline = new ACPDeadline({setup: 5, work: 5, human: 0.05}, () => performance.now())
  try {
    deadline.enter('work')
    const first = deadline.question()
    await delay(90)
    assert.equal(first.aborted, true)
    deadline.enter('work')
    const second = deadline.question()
    assert.equal(second.aborted, false, 'A later question receives its own allowance')
    deadline.enter('work')
    assert.equal(deadline.signal.aborted, false)
  } finally {deadline.close()}
})

test('setup is cumulative across questions and expiry actually ends the use', async () => {
  let now = 0
  const counted = new ACPDeadline({setup: 5, work: 5, human: 15}, () => now)
  try {
    now = 4000; counted.question()
    now = 9000; counted.enter('setup')
    now = 9500; counted.question()
    now = 10000; counted.enter('setup')
    assert.equal(counted.signal.aborted, false, 'Question time is not charged to setup')
    now = 11500; counted.enter('setup')
    assert.equal(counted.signal.aborted, true)
    assert.match(counted.signal.reason.message, /setup allowance expired/)
  } finally {counted.close()}
  const deadline = new ACPDeadline({setup: 0.02, work: 1, human: 1}, () => performance.now())
  await delay(60)
  assert.equal(deadline.signal.aborted, true)
  deadline.close()
  const closed = new ACPDeadline({setup: 0.02, work: 1, human: 1}, () => performance.now())
  closed.close(); closed.enter('work')
  await delay(60)
  assert.equal(closed.signal.aborted, false)
})

test('a native write lasts while its connection does, not a fixed latency a busy host exceeds', async () => {
  const lifetime = new AbortController(), written: string[] = []
  const pending = (signal: AbortSignal) => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}))
  const handle = {observe: (_after: number, _milliseconds: number, signal: AbortSignal) => pending(signal),
    write: (chars: string, _end: boolean, signal: AbortSignal) => Promise.race([delay(2500).then(() => {written.push(chars)}), pending(signal)])} as unknown as ProcessHandle
  const writer = new ACPTransport(handle, lifetime.signal).stream.writable.getWriter()
  try {
    await writer.write({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: 1}})
    assert.match(written.join(''), /"method":"initialize"/)
  } finally {lifetime.abort()}
})
