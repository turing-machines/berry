import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createServer, request} from 'node:http'
import {test} from 'node:test'
import {SystemClock} from '../adapters/clock/system.ts'
import {PublicHttp} from '../adapters/http/client.ts'
import {mcpDiscovery} from '../adapters/mcp/discovery.ts'
import {assembleControl} from '../runtime/runtime.ts'

test('MCP discovery observes the original public resource through the selected egress', {timeout: 8000}, async t => {
  const url = 'https://resource.test/mcp', issuer = 'https://issuer.test', seen: string[] = []
  let document = 'https://metadata.test/info'
  const server = createServer((incoming, outgoing) => {
    seen.push(incoming.url!)
    assert.equal(incoming.headers.authorization, undefined)
    if (incoming.url === '/mcp') {
      outgoing.writeHead(401, {'www-authenticate': 'Bearer resource_metadata="' + document + '"'})
      outgoing.write('an open stream')
    } else outgoing.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({
      resource: url, authorization_servers: [issuer], scopes_supported: ['read']}))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {server.closeAllConnections(); server.close()})
  const port = (server.address() as {port: number}).port
  const http = new PublicHttp({
    lookup: async () => [{address: '93.184.216.34', family: 4}],
    request: (target, options) => request({...options, host: '127.0.0.1', port, path: target.pathname}),
  })
  const [, binding] = mcpDiscovery(http)
  const runtime = assembleControl({id: 'local', identify: randomUUID, bindings: [binding], clock: new SystemClock(),
    limits: {sessions: 8, calls: 16, dispatches: 2, receipts: 32, cleanupMs: 1000, valueBytes: 65536, io: {messages: 8, bytes: 65536}}})
  t.after(() => runtime.close())
  const observe = async (url: string, id: string, permissions = [binding.id]) => {
    const receipt = await runtime.start(binding.id, {url}, {id, permissions, deadline: Date.now() + 3000})
    return (await receipt.attachment!.done).thread.call.outcome
  }
  assert.deepEqual(await observe(url, 'allowed'), {status: 'completed', value: {
    resource: url, authorization_servers: [issuer], scopes_supported: ['read']}})
  assert.deepEqual(seen, ['/mcp', '/info'])
  document = 'https://127.0.0.1/info'
  assert.equal((await observe(url, 'restricted-metadata'))?.status, 'failed')
  assert.equal((await observe('https://127.0.0.1/mcp', 'restricted-endpoint'))?.status, 'failed')
  await assert.rejects(observe(url, 'no-grant', []))
  assert.deepEqual(seen, ['/mcp', '/info', '/mcp'])
})
