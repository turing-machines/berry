import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createHash, randomUUID} from 'node:crypto'

/** Controlled upstream only. Machine custody, configuration, HTTP callbacks
 * and the packaged client remain real subjects of the journey. */
export async function oauthFixture(redirectOrigin?: string, challenge = false) {
  const codes = new Map<string, URL>(), tokens: string[] = [], browsers: string[] = []
  const discoveryRequests: string[] = []
  let exchanges = 0, registrations = 0, browserReady = false
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url!, origin)
      response.setHeader('content-type', 'application/json')
      if (url.pathname === '/browser-ready') {browserReady = true; response.end(JSON.stringify({ready: true})); return}
      if (url.pathname === '/mcp' && request.method === 'GET' && !request.headers.authorization) {
        discoveryRequests.push(url.pathname)
        response.writeHead(401, challenge ? {'www-authenticate': `Bearer resource_metadata="${origin}/resource-metadata"`} : {}).end(); return
      }
      if (url.pathname === '/resource-metadata') {
        discoveryRequests.push(url.pathname)
        response.end(JSON.stringify({resource: origin + '/mcp', authorization_servers: [origin]})); return
      }
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        discoveryRequests.push(url.pathname)
        if (challenge) {response.writeHead(404).end(); return}
        response.end(JSON.stringify({resource: origin + '/mcp', authorization_servers: [origin]})); return
      }
      if (url.pathname.startsWith('/.well-known/')) {
        response.end(JSON.stringify({issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
          registration_endpoint: origin + '/register', response_types_supported: ['code'], grant_types_supported: ['authorization_code'],
          code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none']})); return
      }
      if (url.pathname === '/authorize') {
        browsers.push(request.headers['user-agent'] ?? '')
        assert.equal(url.searchParams.get('resource'), origin + '/mcp')
        assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
        const code = randomUUID(), redirect = new URL(url.searchParams.get('redirect_uri')!)
        if (redirectOrigin) assert.equal(redirect.origin, redirectOrigin)
        else assert.equal(redirect.hostname, '127.0.0.1')
        codes.set(code, url); redirect.searchParams.set('code', code)
        redirect.searchParams.set('state', url.searchParams.get('state')!); redirect.searchParams.set('iss', origin)
        response.writeHead(302, {location: redirect.href}).end(); return
      }
      const parts: Buffer[] = []; let size = 0
      for await (const chunk of request) {size += chunk.length; assert.ok(size <= 65536); parts.push(Buffer.from(chunk))}
      const body = Buffer.concat(parts).toString()
      if (url.pathname === '/mcp') {
        assert.ok(tokens.some(token => request.headers.authorization === 'Bearer ' + token))
        if (request.method !== 'POST') {response.writeHead(405).end(); return}
        const rpc = JSON.parse(body)
        if (rpc.id === undefined) {response.writeHead(202).end(); return}
        if (rpc.method === 'server/discover') {response.end(JSON.stringify({jsonrpc: '2.0', id: rpc.id, error: {code: -32601, message: 'Legacy peer'}})); return}
        const result = rpc.method === 'initialize'
          ? {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'controlled-oauth', version: '1'}}
          : rpc.method === 'tools/list' ? {tools: []} : undefined
        assert.ok(result, 'The account journey must not invoke provider operations')
        response.end(JSON.stringify({jsonrpc: '2.0', id: rpc.id, result})); return
      }
      if (url.pathname === '/register') {
        registrations++; response.writeHead(201).end(JSON.stringify({...JSON.parse(body), client_id: 'controlled-client'})); return
      }
      assert.equal(url.pathname, '/token')
      const params = new URLSearchParams(body), authorization = codes.get(params.get('code')!)
      assert.ok(authorization); codes.delete(params.get('code')!)
      assert.equal(params.get('grant_type'), 'authorization_code')
      assert.equal(params.get('resource'), origin + '/mcp')
      assert.equal(params.get('redirect_uri'), authorization.searchParams.get('redirect_uri'))
      assert.equal(createHash('sha256').update(params.get('code_verifier')!).digest('base64url'), authorization.searchParams.get('code_challenge'))
      const token = 'controlled-private-' + randomUUID(); tokens.push(token); exchanges++
      response.end(JSON.stringify({access_token: token, token_type: 'Bearer', expires_in: 3600, scope: 'read'}))
    } catch {response.writeHead(400).end(JSON.stringify({error: 'invalid_request'}))}
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`
  return {origin, tokens, browsers, discoveryRequests, get browserReady() {return browserReady}, counts: () => ({exchanges, registrations}), async close() {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))
  }}
}
