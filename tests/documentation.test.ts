import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {verifyPublication} from '../docs/verify.ts'

test('publication verification refuses a reachable site serving another source', async t => {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({runtime: 'a'.repeat(40)}))
  }).listen(0, '127.0.0.1')
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  await assert.rejects(verifyPublication('http://127.0.0.1:' + address.port, 'b'.repeat(40)),
    /Documentation must serve the selected source/)
})
