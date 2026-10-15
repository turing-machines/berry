import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {shareEgress} from '../adapters/http/egress.ts'

test('outbound fetches reuse one connection across a pause longer than the default keep-alive', async t => {
  let connections = 0
  const server = createServer((_request, response) => response.end('ok'))
  server.keepAliveTimeout = 30_000
  server.on('connection', () => {connections++})
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => {server.closeAllConnections(); server.close()})
  const {port} = server.address() as {port: number}
  shareEgress()
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'ok')
  await delay(4500)
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'ok')
  assert.equal(connections, 1, 'The second turn reuses the first connection instead of a new handshake')
})
