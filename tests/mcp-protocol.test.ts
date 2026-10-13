import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {createServer, type RequestListener, type ServerResponse} from 'node:http'
import {setTimeout as delay} from 'node:timers/promises'
import {MCPConnectionResource} from '../components/mcp/resource.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {stdioMCP, operation, payload} from './fixtures/mcp.ts'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {mcpConfiguration} from '../components/mcp/configuration.ts'

async function peer(t: TestContext, handle: RequestListener) {
  const http = createServer(handle), values = new Map<string, Json>()
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const resource = new MCPConnectionResource('fixture', 'peer', {id: 'peer', transport: 'http',
    url: `http://127.0.0.1:${(http.address() as {port: number}).port}/mcp`, tools: ['*']}, undefined,
    {version: 'none', async use() {throw new Error('No secret was configured')}}, fetch,
    async value => {const id = address(value); values.set(id, value); return id})
  t.after(async () => {await resource.close(); http.closeAllConnections(); await new Promise<void>(resolve => http.close(() => resolve()))})
  return resource
}

async function until(t: TestContext, predicate: () => boolean) {
  for (let i = 0; i < 400 && !predicate(); i++) {t.signal.throwIfAborted(); await delay(10)}
  assert.ok(predicate(), 'Expected protocol observation within four seconds')
}

test('modern-only stdio uses one admitted Services process for discovery and the original Tool call', {timeout: 10000}, async t => {
  const f = await stdioMCP(t, true), binding = await f.start(), selected = operation(binding, 'echo')
  const result = await selected.tool.execute({value: 42}, {id: 'modern-stdio', signal: t.signal})
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.deepEqual(payload(result).result.structuredContent, {value: 42})
  assert.equal(await readFile(join(f.root, 'launches'), 'utf8'), 'once\n', 'Negotiation cannot launch a disposable second process')
  assert.equal(await readFile(join(f.root, 'effects'), 'utf8'), 'echo\n')
  await f.mcp.close()
})

test('modern-only HTTP negotiates 2026, mirrors exact parameter headers and obeys no-cache without effect replay', {timeout: 10000}, async t => {
  const methods: string[] = [], calls: {headers: string | string[] | undefined; arguments: unknown}[] = []
  let lists = 0, mismatch = false, continuation = false
  const tool = {name: 'original', inputSchema: {type: 'object', properties: {account: {type: 'string', 'x-mcp-header': 'account'}}, required: ['account']}}
  const resource = await peer(t, async (req, res) => {
    if (req.method !== 'POST') {res.writeHead(405).end(); return}
    let body = ''; for await (const chunk of req) body += chunk
    const message = JSON.parse(body); methods.push(message.method)
    if (message.id === undefined) {res.writeHead(202).end(); return}
    assert.equal(message.params?._meta?.['io.modelcontextprotocol/protocolVersion'], '2026-07-28')
    assert.deepEqual(message.params._meta['io.modelcontextprotocol/clientCapabilities'], {})
    let result: unknown, error: unknown
    if (message.method === 'server/discover') result = {resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: {tools: {}}, serverInfo: {name: 'modern-only', version: '1'}}
    else if (message.method === 'tools/list') {lists++; result = {resultType: 'complete', tools: [tool,
      {name: 'invalid-header', inputSchema: {type: 'object', properties: {bad: {type: 'array', items: {type: 'string', 'x-mcp-header': 'bad'}}}}}], ttlMs: 0, cacheScope: 'private'}}
    else if (message.method === 'tools/call') {
      calls.push({headers: req.headers['mcp-param-account'], arguments: message.params.arguments})
      if (continuation) result = {resultType: 'input_required', requestState: 'original-request-state'}
      else if (mismatch) error = {code: -32020, message: 'Header mismatch'}
      else result = {resultType: 'complete', content: [{type: 'text', text: 'Original effect'}]}
    } else error = {code: -32601, message: 'Unsupported method'}
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, ...(error ? {error} : {result})}))
  })
  await resource.open(t.signal)
  const catalog = await resource.discover(t.signal)
  assert.deepEqual(resource.catalog?.tools.map(tool => tool.name), ['original'])
  const input = {tool: 'original', catalog: catalog.contracts.original!, arguments: {account: 'A'}}
  const first = await resource.call(input, t.signal)
  assert.equal(first.isError, false, JSON.stringify(first))
  assert.equal(lists, 2, 'A dispatch revalidates ttlMs=0 before using the original contract')
  assert.deepEqual(calls, [{headers: 'A', arguments: {account: 'A'}}])
  mismatch = true
  const refused = await resource.call(input, t.signal)
  assert.equal(refused.isError, true)
  assert.equal(calls.length, 2, 'Even header errors cannot replay an exact admitted Tool')
  assert.equal(lists, 3, 'The SDK must not replace the captured definition and retry')
  continuation = true
  const incomplete = await resource.call(input, t.signal)
  assert.equal(incomplete.isError, true)
  assert.match(JSON.stringify(incomplete.content), /no continuation or Tool replay/)
  assert.equal(calls.length, 3, 'An unadvertised interactive flow cannot implicitly re-enter the Tool')
  assert.equal(methods.includes('initialize'), false)
})

test('provider configuration cannot override protocol framing or mirrored argument headers', () => {
  const configuration = {id: 'peer', transport: 'http' as const, url: 'https://fixture.invalid/mcp', tools: ['*']}
  for (const name of ['Mcp-Method', 'MCP-Protocol-Version', 'Mcp-Param-account', 'Mcp-Session-Id', 'Content-Type', 'Host', 'Last-Event-ID'])
    assert.throws(() => mcpConfiguration({...configuration, headers: [{name, value: 'override'}]}, true), /belong to the transport/)
  assert.doesNotThrow(() => mcpConfiguration({...configuration, headers: [{name: 'Authorization', secret: 'PROVIDER_TOKEN'}]}, true))
})

test('legacy SSE outlives finite HTTP deadlines and restores notifications after disconnect without replay', {timeout: 10000}, async t => {
  let stream: ServerResponse | undefined, gets = 0, closed = 0, calls = 0, revision = 0
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', (ms: number) => originalTimeout(ms === 60000 ? 100 : ms))
  const resource = await peer(t, async (req, res) => {
    if (req.method === 'GET') {
      gets++; stream = res; res.writeHead(200, {'content-type': 'text/event-stream'}); res.write(': open\n\n')
      res.once('close', () => closed++); return
    }
    let body = ''; for await (const chunk of req) body += chunk
    const message = JSON.parse(body)
    if (message.id === undefined) {res.writeHead(202).end(); return}
    let result: unknown, error: unknown
    if (message.method === 'server/discover') error = {code: -32601, message: 'Legacy peer'}
    else if (message.method === 'initialize') result = {protocolVersion: '2025-11-25', capabilities: {tools: {listChanged: true}}, serverInfo: {name: 'legacy-sse', version: '1'}}
    else if (message.method === 'tools/list') result = {tools: [{name: 'original', description: String(revision), inputSchema: {type: 'object'}}]}
    else {assert.equal(message.method, 'tools/call'); calls++; result = {content: [{type: 'text', text: 'Original effect'}]}}
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, ...(error ? {error} : {result})}))
  })
  await resource.open(t.signal); const original = await resource.discover(t.signal)
  await until(t, () => gets === 1)
  await delay(250)
  assert.equal(closed, 0, 'The 100 ms witness for the old 60 s deadline must not close observations')
  await resource.call({tool: 'original', catalog: original.contracts.original!, arguments: {}}, t.signal)
  revision = 1; stream!.destroy()
  await until(t, () => gets === 2)
  await until(t, () => resource.catalog?.tools[0]?.description === '1')
  revision = 2
  stream!.write('event: message\ndata: ' + JSON.stringify({jsonrpc: '2.0', method: 'notifications/tools/list_changed'}) + '\n\n')
  await until(t, () => resource.catalog?.tools[0]?.description === '2')
  assert.equal(calls, 1)
  await resource.close()
  await until(t, () => closed === 2)
})

test('modern subscriptions acknowledge, resume observation after remote close and deliver changed catalog', {timeout: 10000}, async t => {
  let stream: ServerResponse | undefined, listens = 0, revision = 0
  const resource = await peer(t, async (req, res) => {
    if (req.method !== 'POST') {res.writeHead(405).end(); return}
    let body = ''; for await (const chunk of req) body += chunk
    const message = JSON.parse(body)
    if (message.id === undefined) {res.writeHead(202).end(); return}
    if (message.method === 'subscriptions/listen') {
      listens++; stream = res
      assert.deepEqual(message.params.notifications, {toolsListChanged: true})
      res.writeHead(200, {'content-type': 'text/event-stream'})
      res.write('data: ' + JSON.stringify({jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: {
        _meta: {'io.modelcontextprotocol/subscriptionId': message.id}, notifications: {toolsListChanged: true}}}) + '\n\n'); return
    }
    const result = message.method === 'server/discover'
      ? {resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: {tools: {listChanged: true}}, serverInfo: {name: 'modern-subscription', version: '1'}}
      : {resultType: 'complete', tools: [{name: 'original', description: String(revision), inputSchema: {type: 'object'}}], ttlMs: 60000, cacheScope: 'private'}
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
  })
  await resource.open(t.signal); await resource.discover(t.signal)
  await until(t, () => listens === 1)
  revision = 1; stream!.destroy()
  await until(t, () => listens === 2)
  await until(t, () => resource.catalog?.tools[0]?.description === '1')
  revision = 2
  stream!.write('data: ' + JSON.stringify({jsonrpc: '2.0', method: 'notifications/tools/list_changed'}) + '\n\n')
  await until(t, () => resource.catalog?.tools[0]?.description === '2')
  await resource.close()
})
