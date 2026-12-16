import {once} from 'node:events'
import {createServer} from 'node:http'
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {sdkConnection} from './connection.ts'

test('cancelling an admitted Gemini connection joins the SDK during the WebSocket upgrade', {timeout: 10000}, async t => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening', {signal: t.signal})
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const stop = new AbortController()
  const released = Promise.withResolvers<void>()
  const callbacks = {closed: () => released.resolve(), failed() {}, async drain() {}, message() {assert.fail('No response was admitted')}}
  const connect = (signal: AbortSignal) => sdkConnection('controlled-test-key', 'controlled-model', 'http://127.0.0.1:' + address.port,
    undefined, {}, callbacks, signal)
  assert.throws(() => connect(AbortSignal.abort()))
  const upgrade = once(server, 'upgrade', {signal: t.signal})
  const connection = connect(stop.signal)
  try {
    // An accepted TCP connection with no upgrade response holds the SDK at
    // the point where its public API still has no socket to release.
    const [, socket] = await upgrade
    try {
      const disconnected = once(socket, 'end', {signal: t.signal})
      socket.resume()
      stop.abort()
      await disconnected
      await released.promise
      assert.throws(() => connection.send({kind: 'content'}), /closed/)
    } finally {socket.destroy()}
  } finally {await connection.close()}
})
