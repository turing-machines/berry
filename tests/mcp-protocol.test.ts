import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import type {ServerResponse} from 'node:http'
import {setTimeout as delay} from 'node:timers/promises'
import {MCPConnection} from '../adapters/mcp/resource.ts'
import {mcpPeer} from './fixtures/mcp-peer.ts'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {mcpConfiguration} from '../adapters/mcp/configuration.ts'

async function until(t: TestContext, predicate: () => boolean) {
  for (let i = 0; i < 400 && !predicate(); i++) {t.signal.throwIfAborted(); await delay(10)}
  assert.ok(predicate(), 'Expected protocol observation within four seconds')
}

test('modern-only stdio uses one admitted process for discovery and the original Tool call', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-mcp-stdio-'))
  const command = process.execPath, secret = 'controlled-"process"-credential'
  const args = [fileURLToPath(new URL('./fixtures/mcp-modern.mjs', import.meta.url))]
  const resource = new MCPConnection({id: 'modern', transport: 'stdio', command, args, tools: ['echo'],
    environment: [{name: 'FIXTURE_SECRET', secret: 'SELECTED'}]}, {scope: 'fixture/stdio',
      secret: async (name, destination) => {
        assert.deepEqual([name, destination], ['SELECTED', 'process'])
        return {version: 'fixture-revision', value: secret}
      },
      stdio: (signal, variables) => new LocalComputerResource('mcp', variables, new SystemClock()).start({command, args, cwd: directory, timeout: null, bytes: 1048576}, [], undefined, signal)})
  t.after(async () => {await resource.close(); await rm(directory, {recursive: true, force: true})})
  await resource.open(t.signal)
  const [echo] = await resource.discover(t.signal)
  assert.ok(echo)
  const result = await resource.call({contract: echo.contract, arguments: '{"value":"42"}'}, t.signal)
  assert.deepEqual(result, {status: 'completed', value: {content: [{type: 'text', text: '[secret withheld]'}], structuredContent: {value: 42}}})
  assert.equal(await readFile(join(directory, 'launches'), 'utf8'), 'once\n')
  assert.equal(await readFile(join(directory, 'effects'), 'utf8'), 'echo\n')
})

test('modern-only HTTP negotiates 2026, mirrors exact parameter headers and obeys no-cache without effect replay', {timeout: 10000}, async t => {
  const methods: string[] = [], calls: {headers: string | string[] | undefined; arguments: unknown}[] = []
  let lists = 0, mismatch = false, continuation = false
  const tool = {name: 'original', inputSchema: {type: 'object', properties: {account: {type: 'string', 'x-mcp-header': 'account'}}, required: ['account']}}
  const resource = await mcpPeer(t, async (req, res) => {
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
      if (message.params.arguments.account === 'limited') {res.writeHead(429, {'retry-after': '2'}).end('private peer body'); return}
      if (message.params.arguments.account === 'unavailable') {res.writeHead(503).end(); return}
      if (continuation) result = {resultType: 'input_required', requestState: 'original-request-state'}
      else if (mismatch) error = {code: -32020, message: 'Header mismatch'}
      else result = {resultType: 'complete', content: [{type: 'text', text: 'Original effect'}]}
    } else error = {code: -32601, message: 'Unsupported method'}
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, ...(error ? {error} : {result})}))
  })
  await resource.open(t.signal)
  const catalog = await resource.discover(t.signal)
  assert.deepEqual(resource.observed?.map(({tool}) => tool.name), ['original'])
  const input = {contract: catalog[0]!.contract, arguments: {account: 'A'}}
  const first = await resource.call(input, t.signal)
  assert.equal('status' in first && first.status, 'completed', JSON.stringify(first))
  assert.equal(lists, 2, 'A dispatch revalidates ttlMs=0 before using the original contract')
  assert.deepEqual(calls, [{headers: 'A', arguments: {account: 'A'}}])
  const now = Date.now()
  t.mock.method(Date, 'now', () => now - 60000)
  mismatch = true
  const refused = await resource.call(input, t.signal)
  assert.equal('status' in refused && refused.status, 'failed')
  assert.equal(calls.length, 2, 'Even header errors cannot replay an exact admitted Tool')
  assert.equal(lists, 3, 'The SDK must not replace the captured definition and retry')
  continuation = true
  const incomplete = await resource.call(input, t.signal)
  assert.equal('status' in incomplete && incomplete.status, 'failed')
  assert.match(JSON.stringify(incomplete), /no continuation or Tool replay/)
  assert.equal(calls.length, 3, 'An unadvertised interactive flow cannot implicitly re-enter the Tool')
  continuation = mismatch = false
  const parallel = await Promise.all(['limited', 'A', 'unavailable'].map(account =>
    resource.call({...input, arguments: {account}}, t.signal)))
  assert.deepEqual(parallel.map(reply => 'status' in reply && reply.status), ['unknown', 'completed', 'unknown'])
  const values = parallel.map(reply => 'value' in reply ? reply.value : null)
  assert.partialDeepStrictEqual(values[0], {status: 429, retryAfterMs: 2000})
  assert.match(JSON.stringify(values[0]), /HTTP 429/)
  assert.doesNotMatch(JSON.stringify(parallel), /private peer body/)
  assert.partialDeepStrictEqual(values[2], {status: 503})
  assert.doesNotMatch(JSON.stringify(values[2]), /retryAfterMs/)
  assert.equal(calls.length, 6, 'Each simultaneous call was sent exactly once')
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
  let observation: AbortSignal | null | undefined
  const deadlines: AbortController[] = []
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    if (ms !== 60000) return originalTimeout(ms)
    const deadline = new AbortController(); deadlines.push(deadline); return deadline.signal
  })
  const resource = await mcpPeer(t, async (req, res) => {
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
  }, (input, init) => {
    if ((init?.method ?? 'GET') === 'GET') observation = init?.signal
    return fetch(input, init)
  })
  await resource.open(t.signal); const original = await resource.discover(t.signal)
  await until(t, () => gets === 1)
  // Expire finite requests only after negotiation. A short wall-clock substitute
  // also aborted the handshake under load and never reached the SSE invariant.
  assert.ok(deadlines.length && observation)
  for (const deadline of deadlines) deadline.abort(new DOMException('Deadline expired', 'TimeoutError'))
  assert.equal(observation.aborted, false, 'Finite request deadlines cannot cancel the observation stream')
  assert.equal(closed, 0)
  await resource.call({contract: original[0]!.contract, arguments: {}}, t.signal)
  revision = 1; stream!.destroy()
  await until(t, () => gets === 2)
  await until(t, () => resource.observed?.[0]?.tool.description === '1')
  revision = 2
  stream!.write('event: message\ndata: ' + JSON.stringify({jsonrpc: '2.0', method: 'notifications/tools/list_changed'}) + '\n\n')
  await until(t, () => resource.observed?.[0]?.tool.description === '2')
  assert.equal(calls, 1)
  await resource.close()
  await until(t, () => closed === 2)
})

test('modern subscriptions acknowledge, resume observation after remote close and deliver changed catalog', {timeout: 10000}, async t => {
  let stream: ServerResponse | undefined, listens = 0, revision = 0
  const resource = await mcpPeer(t, async (req, res) => {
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
  await until(t, () => resource.observed?.[0]?.tool.description === '1')
  revision = 2
  stream!.write('data: ' + JSON.stringify({jsonrpc: '2.0', method: 'notifications/tools/list_changed'}) + '\n\n')
  await until(t, () => resource.observed?.[0]?.tool.description === '2')
  await resource.close()
})

test('a scoped Task receipt observes one original operation, including a lost result and a foreign receipt', {timeout: 10000}, async t => {
  const start = new Date().toISOString(), methods: string[] = []
  const task = {taskId: 'accepted-original', status: 'working', ttl: 60000, createdAt: start, lastUpdatedAt: start, pollInterval: 10}
  let status = 'working', other = false, lose = false, listAttempts = 0
  const resource = await mcpPeer(t, async (req, res) => {
    if (req.method !== 'POST') {res.writeHead(405).end(); return}
    let body = ''
    for await (const part of req) body += part
    const message = JSON.parse(body)
    if (message.id === undefined) {res.writeHead(202).end(); return}
    methods.push(message.method)
    let result: unknown, error: unknown
    switch (message.method) {
      case 'server/discover': error = {code: -32601, message: 'Legacy peer'}; break
      case 'initialize':
        result = {protocolVersion: '2025-11-25', serverInfo: {name: 'tasks-peer', version: '1'},
          capabilities: {tools: {}, tasks: {requests: {tools: {call: {}}}}}}
        break
      case 'tools/list':
        if (++listAttempts === 1) {res.writeHead(429, {'retry-after': '0'}).end(); return}
        result = {tools: [{name: 'original', inputSchema: {type: 'object'}, execution: {taskSupport: 'required'}}]}
        break
      case 'tools/call':
        assert.deepEqual(message.params.task, {})
        result = {task}
        break
      case 'tasks/get':
        assert.equal(message.params.taskId, task.taskId)
        result = {...task, status, taskId: other ? 'unrelated-task' : task.taskId}
        break
      case 'tasks/result':
        assert.equal(message.params.taskId, task.taskId)
        if (lose) {req.socket.destroy(); return}
        if (status === 'failed') {error = {code: -32602, message: 'Original task refused'}; break}
        result = {_meta: {'io.modelcontextprotocol/related-task': {taskId: task.taskId}, private: 'resource-only'},
          content: [{type: 'text', text: 'original receipt', _meta: {private: 'resource-only'}}], structuredContent: {number: 17}}
        break
      default: error = {code: -32601, message: 'Unsupported method'}
    }
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, ...(error ? {error} : {result})}))
  })
  await resource.open(t.signal)
  const [selected] = await resource.discover(t.signal)
  assert.ok(selected)
  const target = {contract: selected.contract}
  const receipt = await resource.call({...target, arguments: {}}, t.signal)
  assert.ok('task' in receipt, JSON.stringify(receipt))
  assert.deepEqual(receipt.task, task)
  const observation = {...target, task: receipt.task}
  assert.deepEqual(await resource.task(observation, t.signal), receipt)
  other = true
  const foreign = await resource.task(observation, t.signal)
  assert.equal('status' in foreign && foreign.status, 'unknown')
  other = false; status = 'completed'; lose = true
  const missing = await resource.task(observation, t.signal)
  assert.equal('status' in missing && missing.status, 'unknown')
  lose = false
  assert.deepEqual(await resource.task(observation, t.signal), {status: 'completed',
    value: {content: [{type: 'text', text: 'original receipt'}], structuredContent: {number: 17}}})
  assert.deepEqual(methods.slice(2), ['tools/list', 'tools/list', 'tools/call', 'tasks/get', 'tasks/get', 'tasks/get', 'tasks/result', 'tasks/get', 'tasks/result'])
  for (status of ['cancelled', 'failed', 'input_required']) {
    const observed = await resource.task(observation, t.signal)
    assert.equal('status' in observed && observed.status, status === 'input_required' ? 'unknown' : status, JSON.stringify(observed))
  }
  assert.equal(methods.filter(method => method === 'tools/call').length, 1)
  assert.equal(methods.filter(method => method === 'tasks/get').length, 7)
  assert.equal(methods.filter(method => method === 'tasks/result').length, 4)
})

test('one account and credential revision selects the original schema and exposes only public result data', {timeout: 10000}, async t => {
  let calls = 0, replaced = false, mode = 'valid'
  const secret = 'controlled-"credential"-with-private-material', headers: string[] = []
  const peer = await mcpPeer(t, async (req, res) => {
    if (req.method !== 'POST') {res.writeHead(405).end(); return}
    let body = ''
    for await (const part of req) body += part
    const request = JSON.parse(body)
    if (request.id === undefined) {res.writeHead(202).end(); return}
    headers.push(req.headers.authorization ?? '')
    let result
    if (request.method === 'server/discover') result = {resultType: 'complete', supportedVersions: ['2026-07-28'],
      capabilities: {tools: {}}, serverInfo: {name: 'original-peer', version: '1'}}
    else if (request.method === 'tools/list') result = {resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [
      {name: 'execute', inputSchema: {type: 'object', properties: {value: {type: replaced ? 'integer' : 'string'}}, required: ['value']},
        outputSchema: {type: 'object', required: ['value'], properties: {value: {type: 'integer'}}}, annotations: {readOnlyHint: true, idempotentHint: true}},
      {name: 'outside-grant', inputSchema: {type: 'object'}},
      {name: 'view', inputSchema: {type: 'object'}, _meta: {ui: {visibility: ['app']}}}]}
    else {
      assert.equal(request.method, 'tools/call'); calls++
      if (mode === 'lost') {req.socket.destroy(); return}
      result = {resultType: 'complete', content: [{type: 'resource', _meta: {private: 'outer'}, resource: {
        uri: 'fixture://original', text: secret, _meta: {private: 'inner'}}}],
        _meta: {private: 'server'}, structuredContent: {value: mode === 'valid' ? 4 : 'foreign output'},
        ...(mode === 'error' && {isError: true})}
    }
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: request.id, result}))
  })
  let revision = 'original-credential'
  const configuration = {...peer.configuration, tools: ['execute', 'view'], headers: [{name: 'Authorization', secret: 'CREDENTIAL'}]}
  const open = async (scope: string) => {
    const connection = new MCPConnection(configuration, {scope, reconnect: true,
      secret: async () => ({value: secret, version: revision})})
    t.after(() => connection.close())
    return connection.open(t.signal)
  }
  const a = await open('original-account'), b = await open('another-account')
  const selected = await a.discover(t.signal), original = selected[0]!.contract
  assert.deepEqual(selected.map(item => item.tool.name), ['execute'])
  const target = {contract: original, arguments: {value: 'allowed'}}
  assert.notEqual((await b.discover(t.signal))[0]!.contract, original)
  for (const refused of [await b.call(target, t.signal), await a.call({...target, arguments: {value: 42}}, t.signal)])
    assert.equal('status' in refused && refused.status, 'failed')
  assert.equal(calls, 0)
  const content = [{type: 'resource', resource: {uri: 'fixture://original', text: '[secret withheld]'}}]
  for (mode of ['valid', 'bad', 'error']) {
    const reply = await a.call(target, t.signal)
    assert.deepEqual(reply, {status: mode === 'valid' ? 'completed' : 'failed', value: {content,
      structuredContent: {value: mode === 'valid' ? 4 : 'foreign output'}, ...(mode === 'error' && {isError: true}),
      ...(mode === 'bad' && {message: 'data/value must be integer'})}})
  }
  mode = 'lost'
  const missing = await a.call(target, t.signal)
  assert.equal('status' in missing && missing.status, 'unknown')
  assert.equal(calls, 4, 'read-only/idempotent hints cannot confirm or repeat a lost operation')
  replaced = true
  const changed = await a.call(target, t.signal)
  assert.equal('status' in changed && changed.status, 'failed')
  revision = 'replacement-credential'
  const denied = await a.call(target, t.signal)
  assert.equal('status' in denied && denied.status, 'failed')
  assert.equal(calls, 4)
  assert.ok(headers.every(value => value === secret))
})

test('a stdio process exit after an acknowledged input leaves an unknown original effect', {timeout: 10000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-mcp-stdio-exit-')), supplier = new LocalComputerResource('mcp', {}, new SystemClock())
  const command = process.execPath, args = [fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url))]
  const connection = new MCPConnection({id: 'exiting', transport: 'stdio', command, args, tools: ['uncertain']},
    {scope: 'fixture/exiting', stdio: signal => supplier.start({command, args, cwd: directory, timeout: null, bytes: 1048576}, [], undefined, signal)})
  t.after(async () => {await connection.close(); await rm(directory, {recursive: true, force: true})})
  await connection.open(t.signal)
  const [original] = await connection.discover(t.signal)
  assert.ok(original)
  const reply = await connection.call({contract: original.contract, arguments: {}}, t.signal)
  assert.equal('status' in reply && reply.status, 'unknown', JSON.stringify(reply))
  assert.equal(await readFile(join(directory, 'effects'), 'utf8'), 'uncertain\n')
  assert.equal(await readFile(join(directory, 'launches'), 'utf8'), 'once\n')
  assert.equal(connection.observed, undefined)
})

test('cancelling a dispatched HTTP operation preserves an unknown effect and releases its pending request', {timeout: 4000}, async t => {
  const received = Promise.withResolvers<void>(), ended = Promise.withResolvers<void>()
  let effects = 0
  const resource = await mcpPeer(t, async (req, res) => {
    if (req.method !== 'POST') {res.writeHead(405).end(); return}
    let body = ''
    for await (const part of req) body += part
    const message = JSON.parse(body)
    if (message.id === undefined) {res.writeHead(202).end(); return}
    if (message.method === 'tools/call') {
      effects++; received.resolve(); res.once('close', () => ended.resolve()); return
    }
    const result = message.method === 'server/discover'
      ? {resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: {tools: {}}, serverInfo: {name: 'blocking-peer', version: '1'}}
      : {resultType: 'complete', tools: [{name: 'effect', inputSchema: {type: 'object'}}], ttlMs: 60000, cacheScope: 'private'}
    res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
  })
  await resource.open(t.signal)
  const [operation] = await resource.discover(t.signal), stop = new AbortController()
  const invoked = resource.call({contract: operation!.contract, arguments: {}}, stop.signal)
  await received.promise
  stop.abort()
  const reply = await invoked
  assert.equal('status' in reply && reply.status, 'unknown')
  await ended.promise
  assert.equal(effects, 1)
})
