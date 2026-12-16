import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate} from 'node:timers/promises'
import {ACPTransport} from '../adapters/acp/transport.ts'
import type {ProcessHandle, ProcessObservation} from '../adapters/process/contract.ts'

const update = (text: string) => ({jsonrpc: '2.0', method: 'session/update', params: {
  sessionId: 'original', update: {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text}}}})
function source(text: string, pageBytes = 4096) {
  const pages: string[] = []
  for (let start = 0; start < text.length; start += pageBytes) pages.push(text.slice(start, start + pageBytes))
  let observed = 0, discarded = 0, stopped = false
  const writes: string[] = []
  const status = {state: 'running', exitCode: null, signal: null, timedOut: false, truncated: false}
  const read = (after = 0): ProcessObservation => ({...status, state: after + 1 >= pages.length ? 'exited' : 'running',
    stdout: pages[after] ?? '', stderr: '', cursor: Math.min(after + 1, pages.length), more: after + 1 < pages.length})
  const process: ProcessHandle = {
    ready: Promise.resolve(), done: Promise.resolve(), cleanupFailure: undefined, status,
    get finished() {return stopped}, get cursor() {return discarded}, read,
    async observe(after, _milliseconds, signal) {signal.throwIfAborted(); observed++; return read(after)},
    discard(after) {discarded = after}, async write(chars) {writes.push(chars)}, async stop() {stopped = true},
  }
  return {process, writes, get observed() {return observed}, get discarded() {return discarded}, count: pages.length}
}

test('ACP consumer demand bounds native reads through the official SDK queue', async () => {
  const messages = Array.from({length: 500}, (_, i) => update(i + ':' + 'x'.repeat(1024)))
  const native = source(messages.map(message => JSON.stringify(message) + '\n').join(''))
  const transport = new ACPTransport(native.process, AbortSignal.timeout(10000))
  const reader = transport.stream.readable.getReader()
  try {
    await setImmediate()
    assert.equal(native.observed, 0, 'An idle consumer gives the SDK no permission to drain native output')
    const first = await reader.read()
    assert.deepEqual(first.value, messages[0])
    await setImmediate()
    const held = native.observed
    assert.ok(held < native.count / 2, 'Pending notification admission must not drain the turn into SDK memory')
    await setImmediate()
    assert.equal(native.observed, held)
    const received: unknown[] = [first.value]
    transport.notificationHandled()
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      received.push(next.value)
      transport.notificationHandled()
    }
    assert.deepEqual(received, messages, 'Backpressure preserves every original frame in order')
    assert.equal(native.discarded, native.count)
  } finally {await reader.cancel().catch(() => {}); await transport.close()}
})

test('ACP demand preserves SDK parse-error recovery and refuses invalid session updates before admission', async () => {
  const message = update('x'.repeat(1048576)), invalid = {jsonrpc: '2.0', method: 'session/update',
    params: {sessionId: 'original', update: {sessionUpdate: 'agent_message_chunk'}}}
  const native = source('invalid-json\n' + JSON.stringify(message) + '\n' + JSON.stringify(invalid) + '\n')
  const transport = new ACPTransport(native.process, AbortSignal.timeout(10000),
    {frameBytes: 2 * 1048576, outputBytes: 262145, totalBytes: 4 * 1048576})
  const reader = transport.stream.readable.getReader()
  try {
    assert.deepEqual((await reader.read()).value, message)
    transport.notificationHandled()
    await assert.rejects(reader.read(), /Invalid ACP session update/)
    assert.equal(JSON.parse(native.writes.join('')).error.code, -32700)
  } finally {await reader.cancel().catch(() => {}); await transport.close()}
})

test('ACP cancellation releases a paused byte source and unhandled notification', async () => {
  const native = source(Array.from({length: 200}, () => JSON.stringify(update('x'.repeat(1024))) + '\n').join(''))
  const lifetime = new AbortController(), transport = new ACPTransport(native.process, lifetime.signal)
  const reader = transport.stream.readable.getReader()
  await reader.read()
  const next = reader.read()
  lifetime.abort()
  await assert.rejects(next, /interrupted|aborted/i)
  await transport.close()
  assert.equal(native.process.finished, true)
  assert.ok(native.discarded < native.count, 'Cancellation cannot acknowledge the unread tail')
})
