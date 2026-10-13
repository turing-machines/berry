import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {OAuthClient} from '../adapters/oauth/client.ts'
import type {ManagedCredentials} from '../machine/secrets.ts'

test('OAuth follows the original resource challenge before well-known metadata without reading or forwarding custody', async t => {
  const requests: string[] = []
  let origin = '', wrongIssuer = false, wrongAudience = false, challenge = true, publicStream = false
  const server = createServer((request, response) => {
    requests.push(request.url!)
    assert.equal(request.headers.authorization, undefined)
    if (request.url === '/mcp') {
      assert.equal(request.method, 'GET')
      if (publicStream) {response.writeHead(200, {'content-type': 'text/event-stream'}); response.write(': connected\n\n'); return}
      response.writeHead(401, challenge ? {'www-authenticate': `Basic realm="irrelevant", Bearer realm="quoted, resource_metadata=wrong", resource_metadata = "${origin}/metadata/resource", scope="extra"`} : {}).end(); return
    }
    if (request.url === '/metadata/resource' || !challenge && request.url === '/.well-known/oauth-protected-resource/mcp') {
      response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({resource: origin + (wrongAudience ? '/other' : '/mcp'),
        authorization_servers: [origin + (wrongIssuer ? '/other' : '/issuer')]})); return
    }
    response.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); origin = `http://127.0.0.1:${(server.address() as {port: number}).port}`
  const custody = new Proxy({} as ManagedCredentials, {get() {throw new Error('Metadata discovery must not read custody')}})
  const client = new OAuthClient(custody, 'configured', 'oauth:mcp:configured', {resource: origin + '/mcp', issuer: origin + '/issuer', scopes: ['read']})
  t.after(async () => {await client.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))})
  await client.discoverResource(t.signal)
  assert.deepEqual(requests, ['/mcp', '/metadata/resource'])
  wrongIssuer = true; await assert.rejects(client.discoverResource(t.signal), /configured OAuth issuer and exact audience/)
  wrongIssuer = false; wrongAudience = true; await assert.rejects(client.discoverResource(t.signal), /configured OAuth issuer and exact audience/)
  wrongAudience = false; challenge = false; requests.length = 0
  await client.discoverResource(t.signal)
  assert.deepEqual(requests, ['/mcp', '/.well-known/oauth-protected-resource/mcp'])
  publicStream = true; requests.length = 0
  await client.discoverResource(AbortSignal.timeout(2000))
  assert.deepEqual(requests, ['/mcp', '/.well-known/oauth-protected-resource/mcp'], 'A public SSE body cannot hold discovery open')
})
