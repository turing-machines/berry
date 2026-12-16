import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {setImmediate as turn} from 'node:timers/promises'
import {promiseHooks} from 'node:v8'
import {WebSocketServer, type WebSocket} from 'ws'
import {WebSocketDuplex} from '../adapters/websocket/duplex.ts'

test('cancelled WebSocket reads release their waits while another reader keeps the connection', async t => {
  const server = new WebSocketServer({host: '127.0.0.1', port: 0})
  let connection: WebSocketDuplex | undefined
  t.after(async () => {
    connection?.close()
    for (const socket of server.clients) socket.terminate()
    await connection?.closed
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const incoming = once(server, 'connection') as Promise<[WebSocket]>
  const channel = connection = await WebSocketDuplex.connect(new URL(`ws://127.0.0.1:${address.port}`), t.signal, 65536, 5000)
  const [peer] = await incoming
  const survivor = channel.receive(t.signal)
  void survivor.catch(() => {})
  let pending = 0
  const promises = new WeakSet<Promise<unknown>>()
  const unhook = promiseHooks.createHook({
    init(promise) {promises.add(promise); pending++},
    settled(promise) {if (promises.delete(promise)) pending--},
  })
  t.after(() => unhook())
  const cancelReads = async (count: number) => {
    for (let index = 0; index < count; index++) {
      const stop = new AbortController(), reason = new Error('Only this read was cancelled')
      const reading = channel.receive(stop.signal)
      stop.abort(reason)
      await assert.rejects(reading, error => error === reason)
    }
    await turn()
  }
  await cancelReads(32)
  const baseline = pending
  await cancelReads(1024)
  assert.ok(pending <= baseline + 8, 'Cancelled reads must not retain another wait until data arrives: ' + (pending - baseline))
  assert.equal(channel.signal.aborted, false, 'Cancelling a read does not close its transport')
  peer.send('retained')
  assert.equal(await survivor, 'retained')
  peer.send(Buffer.from([0, 255, 42]))
  assert.deepEqual(await channel.receive(t.signal), new Uint8Array([0, 255, 42]))
  peer.send('')
  assert.equal(await channel.receive(t.signal), '')
  const receiving = new WebSocketDuplex(peer, t.signal, 65536), frame = Buffer.from([1, 2, 3])
  peer.emit('message', frame, true)
  frame.fill(0)
  assert.deepEqual(await receiving.receive(t.signal), new Uint8Array([1, 2, 3]), 'Queued bytes retain their own snapshot')
})
