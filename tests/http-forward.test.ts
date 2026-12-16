import assert from 'node:assert/strict'
import {once} from 'node:events'
import {test} from 'node:test'
import {WebSocket, WebSocketServer} from 'ws'
import {forwardHttp} from '../server/http-forward.ts'
import {Listener} from '../server/listener.ts'

test('an app owns its redirect, cookies, streamed bytes and upgraded connection', {timeout: 10000}, async t => {
  const next = Promise.withResolvers<void>(), sockets = new WebSocketServer({noServer: true})
  const upstream = new Listener(async (request, response) => {
    if (request.method === 'POST' && request.url === '/api/save?draft=1') {
      assert.equal(request.headers['x-forwarded-host'], undefined)
      const chunks = await Array.fromAsync(request)
      assert.deepEqual(Buffer.concat(chunks), Buffer.of(0, 255, 12))
      response.writeHead(303, {location: '/saved', 'set-cookie': ['a=1; HttpOnly', 'b=2'], 'x-app': 'done'}).end()
      return
    }
    response.writeHead(200, {'content-type': 'text/event-stream'}).write('data: first\n\n')
    await next.promise
    response.end('data: last\n\n')
  }, undefined, 0, async (req, socket, head) => sockets.handleUpgrade(req, socket, head, ws => {
    ws.on('message', bytes => ws.send(bytes))
  }))
  const origin = await upstream.listen()
  const proxy = forwardHttp({host: '127.0.0.1', port: Number(new URL(origin).port)})
  const app = new Listener(proxy.handle, undefined, 0, proxy.upgrade)
  t.after(async () => {next.resolve(); await app.close(); await upstream.close(); sockets.close()})
  const url = await app.listen()
  const response = await fetch(url + '/api/save?draft=1', {method: 'POST', body: Buffer.of(0, 255, 12),
    redirect: 'manual', signal: t.signal, headers: {'x-forwarded-host': 'untrusted'}})
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/saved')
  assert.deepEqual(response.headers.getSetCookie(), ['a=1; HttpOnly', 'b=2'])
  assert.equal(response.headers.get('x-app'), 'done')
  const stream = (await fetch(url + '/events', {signal: t.signal})).body!.getReader()
  assert.equal(new TextDecoder().decode((await stream.read()).value), 'data: first\n\n')
  next.resolve()
  assert.equal(new TextDecoder().decode((await stream.read()).value), 'data: last\n\n')
  const socket = new WebSocket(url.replace('http:', 'ws:') + '/live', ['chat'])
  t.after(() => socket.terminate())
  await once(socket, 'open', {signal: t.signal})
  assert.equal(socket.protocol, 'chat')
  const echo = once(socket, 'message', {signal: t.signal})
  socket.send(Buffer.of(0, 255))
  assert.deepEqual((await echo)[0], Buffer.of(0, 255))
  socket.close()
  await once(socket, 'close', {signal: t.signal})
})
