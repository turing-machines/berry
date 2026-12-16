import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {connect, createServer as createTcpServer, type AddressInfo} from 'node:net'
import test from 'node:test'
import {allowedTunnel, egressFilter, worldFilter, type EgressCounts, type FilterCounts} from './filter.ts'

test('seats reach the four agent routes and never the result or control routes', async t => {
  const seen: string[] = []
  const world = createServer((req, res) => {seen.push(req.method + ' ' + req.url + ' ' + req.headers.authorization); res.end('{"ok":true}')})
  const counts: FilterCounts = {relayed: {}, refused: {}}
  const filter = worldFilter({host: '127.0.0.1', port: await listen(world)}, counts)
  const base = 'http://127.0.0.1:' + await listen(filter)
  t.after(() => {world.close(); filter.close()})
  const headers = {authorization: 'Bearer seat', 'content-type': 'application/json'}

  assert.equal((await fetch(base + '/v1/observe?run_id=r&after_seq=-1', {headers})).status, 200)
  assert.equal((await fetch(base + '/v1/action', {method: 'POST', headers, body: '{"action_seq":1}'})).status, 200)
  for (const [method, path] of [['GET', '/v1/result'], ['POST', '/v1/stop'], ['POST', '/v1/observe'], ['GET', '/health']])
    assert.equal((await fetch(base + path, {method, headers})).status, 404, method + ' ' + path)

  assert.deepEqual(seen, ['GET /v1/observe?run_id=r&after_seq=-1 Bearer seat', 'POST /v1/action Bearer seat'])
  assert.deepEqual(counts.relayed, {'/v1/observe': 1, '/v1/action': 1})
  assert.equal(counts.refused['GET /v1/result'], 1)
})

test('seats tunnel only to the model hosts', async t => {
  const hosts = new Set(['model.example'])
  assert.equal(allowedTunnel('model.example:443', hosts), true)
  for (const target of ['model.example:80', 'other.example:443', 'x.model.example:443', 'model.example:443@other', undefined])
    assert.equal(allowedTunnel(target, hosts), false, String(target))

  // The onward proxy stands in for the provider: it accepts the tunnel and echoes.
  const onward: string[] = []
  const proxy = createTcpServer(socket => socket.once('data', chunk => {
    onward.push(chunk.toString().split('\r\n', 1)[0]!)
    socket.write('HTTP/1.1 200 OK\r\n\r\n'); socket.pipe(socket)
  }))
  const counts: EgressCounts = {tunnelled: {}, refused: {}}
  const egress = egressFilter(hosts, new URL('http://127.0.0.1:' + await listen(proxy)), counts)
  const port = await listen(egress)
  t.after(() => {proxy.close(); egress.close()})
  const tunnel = (target: string, payload: string) => new Promise<string>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(`CONNECT ${target} HTTP/1.1\r\n\r\n`))
    let text = ''
    socket.on('data', chunk => {
      text += chunk
      if (text.endsWith('\r\n\r\n') && text.includes(' 200 ')) socket.write(payload)
      if (text.endsWith(payload)) socket.end()
    }).once('close', () => resolve(text)).once('error', reject)
  })

  assert.match(await tunnel('model.example:443', 'ping'), /^HTTP\/1\.1 200 [^]*ping$/)
  assert.match(await tunnel('other.example:443', 'ping'), /^HTTP\/1\.1 403 /)
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 403)
  assert.deepEqual(onward, ['CONNECT model.example:443 HTTP/1.1'])
  assert.deepEqual(counts, {tunnelled: {'model.example:443': 1}, refused: {'CONNECT other.example:443': 1, 'GET /': 1}})
})

function listen(server: {listen: ReturnType<typeof createServer>['listen']; address: ReturnType<typeof createServer>['address']}) {
  return new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))
}
