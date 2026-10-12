import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http'
import {MCPConnections, type MCPConfiguration, type MCPOptions} from '../components/mcp/connections.ts'
import {Resource} from '../machine/resource.ts'
import {MCPConnectionResource} from '../components/mcp/resource.ts'
import {ProcessTransport} from '../components/mcp/transport.ts'
import type {ProcessExecutor, ProcessHandle} from '../machine/computer.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SecretVault} from './fixtures/secrets.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Memory, references} from '../machine/memory/memory.ts'
import type {ToolResult} from '../machine/control/tool.ts'
import {compose} from '../composition/compose.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'

const signal = new AbortController().signal
const payload = (result: ToolResult) => JSON.parse((result.content as {parts: {text: string}[]}).parts[0]!.text)
async function fixture(t: TestContext, servers: readonly MCPConfiguration[], connect?: MCPOptions['connect']) {
  const path = await mkdtemp(join(tmpdir(), 'berry-mcp-')), root = join(path, 'workspace')
  await mkdir(root)
  const workspace = new Workspace(root), vault = new SecretVault(join(path, 'custody'))
  const computer = new LocalComputerResource('computer', {PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {})}, new SystemClock(), vault, undefined, undefined, workspace)
  const machine = await compose(join(path, 'history.sqlite'), [], 1)
  const access = new ComponentAccess(machine, new SystemClock(), 'mcp')
  const mcp = new MCPConnections({component: 'mcp'}, {servers, ...(connect ? {connect} : {})}, computer, vault, fetch, access)
  t.after(async () => {await mcp.close(); await machine.close(); await computer.close(); await workspace.close(); await rm(path, {recursive: true, force: true})})
  let id = 0
  return {mcp, root, vault, access, call: (input: unknown) => (['connect','disconnect'].includes((input as {action:string}).action) ? mcp.management : mcp.tool).execute(input, {id: 'mcp-' + ++id, signal})}
}

test('MCP task access cannot administer connections and malformed actions refuse before opening a resource',async t=>{
  const f=await fixture(t,[],{transports:['stdio'],tools:['echo']})
  const input={action:'connect',configuration:{id:'unopened',transport:'stdio',command:process.execPath,args:['missing.js'],tools:['echo']}}
  assert.equal(f.mcp.tool.definition.name,'mcp.gateway')
  assert.equal(f.mcp.management.definition.name,'mcp.manage')
  for(const value of [input,{action:'disconnect',server:'unopened'},{action:'list'},
    {action:'servers',server:'unopened'},{action:'describe',server:'unopened',tool:'echo'},
    {action:'call',server:'unopened',tool:'echo',catalog:'captured',arguments:{$ref:'foreign'}}])
    await assert.rejects(async()=>f.mcp.tool.execute(value,{id:'invalid',signal}))
  await assert.rejects(async()=>f.mcp.management.execute({...input,server:'extra'}, {id:'invalid-management',signal}))
  const machine=await compose(new MemoryStore(),[
    {id:'driver',version:'1',definition:{name:'driver',description:'Request separately granted administration'},step:({state,results})=>state===null
      ? {state:true,consume:[],calls:[{target:'mcp.manage',args:input}]}
      : {state,consume:results.map(item=>item.id),calls:[],result:results[0]!.outcome}},
    ...[f.mcp.tool,f.mcp.management].map(tool=>({id:tool.definition.name,version:f.mcp.version,tool})),
  ],1)
  t.after(()=>machine.close())
  const id=await machine.start('driver',undefined,['mcp.gateway'],{calls:2,steps:8,concurrency:1,deadline:Date.now()+5000})
  assert.equal((await machine.run(id)).status,'failed')
  assert.equal(machine.inspect(id).calls[0]!.dispatched,false)
  assert.equal(f.mcp.resources.length,0,'Neither rejected fields nor another Tool grant opens a connection')
})

test('stdio MCP preserves schemas, enforces grants and catalog identity, and never repeats an uncertain effect', {timeout: 30000}, async t => {
  const server: MCPConfiguration = {id: 'fixture', transport: 'stdio', command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url))], tools: ['echo', 'change', 'bad_output', 'uncertain'],
    environment: [{name: 'FIXTURE_SECRET', secret: 'TOKEN'}]}
  const f = await fixture(t, [server])
  assert.equal(f.mcp instanceof Resource, false, 'Configuration admission is not one aggregate resource')
  const initialResources = f.mcp.resources
  assert.equal(initialResources.length, 0)
  const before = await f.mcp.observe(signal) as any
  assert.equal(before.connections[0].state, 'configured')
  assert.equal(f.mcp.resources.length, 0, 'Reading a local process configuration cannot start its program')
  assert.doesNotMatch(JSON.stringify(before), /FIXTURE_SECRET|TOKEN|command|environment/)
  await f.vault.set('TOKEN', 'stdio-fixture-credential', ['process'])
  const listed = await f.call({action: 'list', server: 'fixture'})
  assert.equal(listed.isError, false, JSON.stringify(listed))
  const catalog = payload(listed)
  const [resource] = f.mcp.resources
  assert.ok(resource instanceof MCPConnectionResource)
  assert.ok(resource instanceof Resource)
  assert.equal(resource.component, 'mcp')
  assert.equal(resource.id, 'fixture')
  assert.equal((await f.mcp.observe(signal) as any).connections[0].state, 'connected')
  assert.equal(resource.identity, catalog.connection)
  assert.deepEqual(resource.interfaces, [{name: 'berry.mcp.tools', version: 1}])
  assert.equal(catalog.tools.length, 5)
  const described = payload(await f.call({action: 'describe', server: 'fixture', catalog: catalog.catalog, tool: 'echo'}))
  assert.deepEqual(described.tool.inputSchema.properties.value, {$ref: '#/$defs/value'})
  const invoke = (tool: string, args: object = {}) => f.call({action: 'call', server: 'fixture', catalog: catalog.catalog, tool, arguments: JSON.stringify(args)})
  assert.equal((await invoke('echo', {value: 2})).isError, true)
  assert.equal((await invoke('forbidden')).isError, true)
  const echo = await invoke('echo', {value: 12})
  assert.deepEqual(f.mcp.resources, [resource], 'Tools share the actual connection owner')
  assert.equal(echo.isError, false, JSON.stringify(echo))
  assert.equal(payload(echo).result.content[0].text, '[secret withheld]')
  assert.deepEqual(payload(echo).result.structuredContent, {value: 12})
  const invalid = await invoke('bad_output')
  assert.equal(invalid.isError, true)
  assert.equal(payload(invalid).result.structuredContent.count, 'invalid')
  assert.match(payload(invalid).validation.effects, /do not replay/)
  const changed = await invoke('change')
  assert.equal(changed.isError, false)
  assert.deepEqual(references(changed.content), [])
  assert.doesNotThrow(() => new Memory().put(changed.content))
  assert.equal((await invoke('echo', {value: 12})).isError, true, 'A changed catalog requires a new caller choice')
  const next = payload(await f.call({action: 'list', server: 'fixture'}))
  await assert.rejects(f.call({action: 'call', server: 'fixture', catalog: next.catalog, tool: 'uncertain', arguments: '{}'}), /effects may have occurred/)
  assert.equal(await readFile(join(f.root, 'effects'), 'utf8'), 'echo\nbad_output\nchange\nuncertain\n')
  await f.call({action: 'list', server: 'fixture'})
  assert.equal(await readFile(join(f.root, 'effects'), 'utf8'), 'echo\nbad_output\nchange\nuncertain\n')
})

test('a retained stdio attempt reply survives process closure without launching a replacement', async t => {
  const server: MCPConfiguration = {id: 'fixture', transport: 'stdio', command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url))], tools: ['echo']}
  const f = await fixture(t, [server])
  const catalog = payload(await f.call({action: 'list', server: 'fixture'})).catalog
  const input = {action: 'call', server: 'fixture', catalog, tool: 'echo', arguments: '{"value":12}'}
  const call = {id: 'original', attempt: {id: 'original-attempt-1', number: 1}, signal: t.signal}
  const result = await f.mcp.tool.execute(input, call)
  assert.equal(result.isError, false, JSON.stringify(result))
  const [resource] = f.mcp.resources
  await resource!.close()
  assert.deepEqual(await f.mcp.tool.recover!(input, call), result)
  assert.equal(resource!.connected, false)
  assert.deepEqual(f.mcp.resources, [resource])
  assert.equal(await readFile(join(f.root, 'effects'), 'utf8'), 'echo\n')
  const next = await f.mcp.tool.execute(input, {...call, attempt: {id: 'original-attempt-2', number: 2}})
  assert.equal(next.isError, true)
  assert.match(JSON.stringify(next.content), /retry cannot launch its replacement/)
  assert.equal(await readFile(join(f.root, 'effects'), 'utf8'), 'echo\n')
})

async function listen(t: TestContext, handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve, reject) => {server.close(error => error ? reject(error) : resolve()); server.closeAllConnections()}))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return `http://127.0.0.1:${address.port}/mcp`
}

test('large MCP catalogs retain exact contracts and grants within finite discovery bounds', {timeout: 15000}, async t => {
  let count = 257, description = '', effects = 0
  const url = await listen(t, (request, response) => {
    if (request.method !== 'POST') {response.writeHead(405).end(); return}
    let body = ''
    request.on('data', chunk => {body += chunk})
    request.on('end', () => {
      const message = JSON.parse(body)
      if (message.id === undefined) {response.writeHead(202).end(); return}
      let result: unknown
      if (message.method === 'initialize') result = {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'large-catalog', version: '1'}}
      else if (message.method === 'tools/list') result = {tools: Array.from({length: count}, (_, index) =>
        ({name: 'operation_' + index, description, inputSchema: {type: 'object', additionalProperties: false}}))}
      else {effects++; result = {content: [{type: 'text', text: 'accepted'}]}}
      response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
    })
  })
  const f = await fixture(t, [{id: 'large', transport: 'http', url, tools: ['operation_256']}])
  const discovered = await f.call({action: 'list', server: 'large'})
  assert.equal(discovered.isError, false)
  const catalog = payload(discovered)
  assert.equal(catalog.total, 257)
  assert.equal(catalog.tools.length, 16)
  const last = payload(await f.call({action: 'describe', server: 'large', catalog: catalog.catalog, tool: 'operation_256'}))
  assert.equal(last.permitted, true)
  const call = (tool: string) => f.call({action: 'call', server: 'large', catalog: catalog.catalog, tool, arguments: '{}'})
  assert.equal((await call('operation_0')).isError, true)
  assert.equal((await call('operation_256')).isError, false)
  count = 1025
  assert.match(JSON.stringify((await f.call({action: 'list', server: 'large'})).content), /1024 Tools/)
  count = 1; description = 'x'.repeat(1048576)
  assert.match(JSON.stringify((await f.call({action: 'list', server: 'large'})).content), /1 MiB/)
  assert.equal(effects, 1, 'Oversized catalogs and unavailable permissions cannot dispatch work')
})

test('compact MCP discovery pages summaries and describes exact schemas without changing dispatch authority', {timeout: 15000}, async t => {
  let effects = 0, changed = false
  const schema = {type: 'object', properties: {value: {$ref: '#/$defs/value'}}, $defs: {value: {const: 'accepted'}}, required: ['value'], additionalProperties: false}
  const url = await listen(t, (request, response) => {
    if (request.method !== 'POST') {response.writeHead(405).end(); return}
    let body = ''
    request.on('data', chunk => {body += chunk})
    request.on('end', () => {
      const message = JSON.parse(body)
      if (message.id === undefined) {response.writeHead(202).end(); return}
      let result: unknown
      if (message.method === 'initialize') result = {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'paged-catalog', version: '1'}}
      else if (message.method === 'tools/list') result = {tools: Array.from({length: 257}, (_, index) =>
        ({name: 'operation_' + String(index).padStart(3, '0'), description: 'Find media. ' + 'x'.repeat(1024) + (changed ? ' changed' : ''), inputSchema: schema}))}
      else {effects++; result = {content: [{type: 'text', text: 'accepted'}]}}
      response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
    })
  })
  const f = await fixture(t, [{id: 'paged', transport: 'http', url, tools: ['operation_256']}])
  const query = {action: 'list', server: 'paged', text: 'media', limit: 2}
  const first = payload(await f.call(query))
  assert.equal(first.total, 257); assert.equal(first.tools.length, 2)
  assert.equal(first.tools[0].inputSchema, undefined)
  assert.equal(first.tools[0].descriptionTruncated, true)
  assert.equal(first.tools[0].description.length, 512)
  assert.equal(first.tools[0].permitted, false)
  const second = payload(await f.call({...query, after: first.next, catalog: first.catalog}))
  assert.deepEqual(second.tools.map((tool: {name: string}) => tool.name), ['operation_002', 'operation_003'])
  assert.equal((await f.call({...query, text: 'other', after: first.next, catalog: first.catalog})).isError, true)
  const last = payload(await f.call({...query, text: 'operation_256'}))
  assert.equal(last.tools[0].permitted, true); assert.equal(last.next, null)
  const described = payload(await f.call({action: 'describe', server: 'paged', tool: 'operation_256', catalog: first.catalog}))
  assert.deepEqual(described.tool.inputSchema, schema)
  assert.equal(described.tool.description.length, 1036)
  const call = (tool: string, value: string) => f.call({action: 'call', server: 'paged', tool, catalog: first.catalog, arguments: JSON.stringify({value})})
  assert.equal((await call('operation_000', 'accepted')).isError, true)
  assert.equal((await call('operation_256', 'invalid')).isError, true)
  assert.equal((await call('operation_256', 'accepted')).isError, false)
  changed = true
  assert.equal((await f.call({...query, after: first.next, catalog: first.catalog})).isError, true)
  assert.equal((await f.call({action: 'describe', server: 'paged', tool: 'operation_256', catalog: first.catalog})).isError, true)
  assert.equal((await call('operation_256', 'accepted')).isError, true)
  assert.equal(effects, 1)
})

test('Streamable HTTP pins credential revisions and refuses invalid arguments without a remote call', {timeout: 15000}, async t => {
  let effects = 0, lastHeader = ''
  const url = await listen(t, (request, response) => {
    if (request.method !== 'POST') {response.writeHead(405).end(); return}
    let body = ''
    request.on('data', chunk => {body += chunk})
    request.on('end', () => {
      const message = JSON.parse(body)
      if (message.id === undefined) {response.writeHead(202).end(); return}
      let result: unknown
      if (message.method === 'initialize') result = {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'http-fixture', version: '1'}}
      else if (message.method === 'tools/list') result = {tools: [{name: 'echo', inputSchema: {type: 'object', properties: {value: {type: 'string', pattern: '^accepted$'}}, required: ['value'], unevaluatedProperties: false}}]}
      else if (message.method === 'tools/call') {effects++; lastHeader = String(request.headers.authorization); result = {content: [{type: 'text', text: lastHeader}]}}
      else {response.writeHead(400).end(); return}
      response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
    })
  })
  const f = await fixture(t, [{id: 'remote', transport: 'http', url, tools: ['echo'], headers: [{name: 'Authorization', secret: 'AUTH'}]}])
  await f.vault.set('AUTH', 'Bearer initial-fixture', ['mcp:' + url])
  const listed = await f.call({action: 'list', server: 'remote'})
  assert.equal(listed.isError, false, JSON.stringify(listed))
  const catalog = payload(listed).catalog
  const input = {action: 'call', server: 'remote', catalog, tool: 'echo'}
  assert.equal((await f.call({...input, arguments: JSON.stringify({value: 'accepted', extra: true})})).isError, true)
  assert.equal((await f.call({...input, arguments: '{"value":"discarded","value":"accepted"}'})).isError, true)
  assert.equal(effects, 0)
  const called = await f.call({...input, arguments: JSON.stringify({value: 'accepted'})})
  assert.equal(called.isError, false)
  assert.equal(effects, 1)
  assert.equal(lastHeader, 'Bearer initial-fixture')
  assert.equal(payload(called).result.content[0].text, '[secret withheld]')
  await f.vault.set('AUTH', 'Bearer replacement-fixture', ['mcp:' + url])
  const refused = await f.call({...input, arguments: JSON.stringify({value: 'accepted'})})
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused.content), /credential changed/)
  assert.equal(effects, 1)
  const replacement = payload(await f.call({action: 'list', server: 'remote'}))
  assert.notEqual(replacement.catalog, catalog)
  assert.equal((await f.call({...input, arguments: JSON.stringify({value: 'accepted'})})).isError, true)
  await f.vault.remove('AUTH')
  assert.equal((await f.call({...input, arguments: JSON.stringify({value: 'accepted'})})).isError, true)
  assert.equal(effects, 1)
})

test('HTTP redirects cannot forward a destination credential', {timeout: 15000}, async t => {
  let escaped = 0
  const target = await listen(t, (_, response) => {escaped++; response.writeHead(400).end()})
  const url = await listen(t, (_, response) => {response.writeHead(307, {location: target}).end()})
  const f = await fixture(t, [{id: 'redirect', transport: 'http', url, tools: ['*'], headers: [{name: 'Authorization', secret: 'AUTH'}]}])
  await f.vault.set('AUTH', 'Bearer redirect-fixture', ['mcp:' + url])
  const result = await f.call({action: 'list', server: 'redirect'})
  assert.equal(result.isError, true)
  assert.equal(escaped, 0)
})

const dynamic = (id = 'dynamic'): MCPConfiguration => ({id, transport: 'stdio', command: process.execPath,
  args: [fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url))], tools: ['echo', 'uncertain']})

test('dynamic MCP admission requires explicit host authority before starting any program', async t => {
  const absent = await fixture(t, [])
  assert.equal((await absent.call({action: 'connect', configuration: dynamic()})).isError, true)
  await assert.rejects(readFile(join(absent.root, 'launches')), {code: 'ENOENT'})
  const limited = await fixture(t, [], {transports: ['http'], tools: ['echo']})
  assert.equal((await limited.call({action: 'connect', configuration: dynamic()})).isError, true)
  await assert.rejects(readFile(join(limited.root, 'launches')), {code: 'ENOENT'})
  const restricted = await fixture(t, [], {transports: ['stdio'], tools: ['echo']})
  assert.equal((await restricted.call({action: 'connect', configuration: dynamic()})).isError, true)
  assert.equal((await restricted.call({action: 'connect', configuration: {...dynamic(), tools: ['*']}})).isError, true)
  await assert.rejects(readFile(join(restricted.root, 'launches')), {code: 'ENOENT'})
  const allowed = await restricted.call({action: 'connect', configuration: {...dynamic(), tools: ['echo']}})
  assert.equal(allowed.isError, false, JSON.stringify(allowed))
  assert.deepEqual(payload(allowed).tools.filter((tool: any) => tool.permitted).map((tool: any) => tool.name), ['echo'])
  assert.equal(await readFile(join(restricted.root, 'launches'), 'utf8'), 'once\n')
})

test('dynamic MCP uses one serialized owner and invalidates old catalogs even when an identical connection returns', {timeout: 30000}, async t => {
  const f = await fixture(t, [], {transports: ['stdio'], tools: ['*']})
  const [accepted, duplicate] = await Promise.all([f.call({action: 'connect', configuration: dynamic()}), f.call({action: 'connect', configuration: dynamic()})])
  assert.equal(accepted.isError, false, JSON.stringify(accepted))
  assert.equal(duplicate.isError, true)
  const first = payload(accepted)
  assert.equal((await f.call({action: 'list', server: 'dynamic'})).isError, false)
  assert.equal(await readFile(join(f.root, 'launches'), 'utf8'), 'once\n')
  const invoke = (catalog: string, tool = 'echo') => f.call({action: 'call', server: 'dynamic', catalog, tool, arguments: tool === 'echo' ? '{"value":12}' : '{}'})
  assert.equal((await invoke(first.catalog)).isError, false)
  assert.equal((await f.call({action: 'connect', configuration: {...dynamic(), tools: ['*']}})).isError, true, 'No mutation of an accepted connection')
  await f.call({action: 'disconnect', server: 'dynamic'})
  assert.equal((await invoke(first.catalog)).isError, true)
  const second = payload(await f.call({action: 'connect', configuration: dynamic()}))
  assert.notEqual(second.catalog, first.catalog)
  assert.notEqual(second.connection, first.connection)
  assert.equal(second.configuration, first.configuration)
  assert.equal((await invoke(first.catalog)).isError, true, 'Identical schemas do not authorize a replacement connection')
  assert.equal(await readFile(join(f.root, 'effects'), 'utf8'), 'echo\n')
  assert.equal((await invoke(second.catalog)).isError, false)
  await assert.rejects(invoke(second.catalog, 'uncertain'), /effects may have occurred/)
  assert.equal((await f.call({action: 'list', server: 'dynamic'})).isError, true)
  assert.equal((await invoke(second.catalog)).isError, true)
  assert.equal(await readFile(join(f.root, 'launches'), 'utf8'), 'once\nonce\n', 'No silent restart after a lost reply')
  assert.equal(await readFile(join(f.root, 'effects'), 'utf8'), 'echo\necho\nuncertain\n')
  const servers = (await f.call({action: 'servers'})).content as {servers: {state: string}[]}
  assert.equal(servers.servers[0]!.state, 'closed')
  await f.call({action: 'disconnect', server: 'dynamic'})
  assert.deepEqual(((await f.call({action: 'servers'})).content as {servers: unknown[]}).servers, [])
})

test('a configured MCP call cannot restart its process using a catalog from the lost connection', async t => {
  const f = await fixture(t, [dynamic('configured')])
  const first = payload(await f.call({action: 'list', server: 'configured'}))
  await f.call({action: 'disconnect', server: 'configured'})
  assert.equal((await f.call({action: 'call', server: 'configured', catalog: first.catalog, tool: 'echo', arguments: '{"value":12}'})).isError, true)
  assert.equal(await readFile(join(f.root, 'launches'), 'utf8'), 'once\n')
  const next = payload(await f.call({action: 'list', server: 'configured'}))
  assert.notEqual(next.catalog, first.catalog)
})

test('MCP connection cleanup is scoped and publishes the actual remaining owners', async t => {
  const f = await fixture(t, [dynamic('first'), dynamic('second')])
  const first = payload(await f.call({action: 'list', server: 'first'}))
  const second = payload(await f.call({action: 'list', server: 'second'}))
  const [a, b] = f.mcp.resources
  assert.ok(a && b)
  assert.notEqual(a.identity, b.identity)
  assert.equal(a.identity, first.connection)
  assert.equal(b.identity, second.connection)
  await f.call({action: 'disconnect', server: 'first'})
  assert.equal(a.connected, false)
  assert.equal(b.connected, true)
  assert.equal((await f.call({action: 'call', server: 'second', catalog: second.catalog, tool: 'echo', arguments: '{"value":12}'})).isError, false)
  await f.mcp.close()
  assert.equal(b.connected, false)
  await assert.rejects(b.discover(signal), {name: 'AbortError'})
  assert.equal((await f.call({action: 'list', server: 'second'})).isError, true)
})

test('closing an MCP process transport joins an in-flight launch before releasing ownership', async () => {
  const launch = Promise.withResolvers<ProcessHandle>(), done = Promise.withResolvers<void>()
  let stopped = 0, closed = false, observed = 0, admission: AbortSignal | undefined
  const process: ProcessHandle = {ready: Promise.resolve(), done: done.promise, finished: false, cleanupFailure: undefined, cursor: 0,
    read() {throw new Error('No reader before startup completes')},
    async observe() {observed++; throw new Error('No reader after cancellation')},
    discard() {}, async write() {throw new Error('No writes after cancellation')},
    async stop() {stopped++; done.resolve()}}
  const computer: ProcessExecutor = {version: 'fixture', async start(_launch, _environment, _emit, signal) {admission = signal; return launch.promise}}
  const transport = new ProcessTransport(computer, {command: 'fixture', cwd: '.', timeout: null, bytes: 1024}, [], signal)
  const starting = transport.start()
  const refused = assert.rejects(starting, {name: 'AbortError'})
  const closing = transport.close().then(() => {closed = true})
  await Promise.resolve()
  assert.equal(admission?.aborted, true)
  assert.equal(closed, false, 'Cleanup cannot complete while the launch owner is still pending')
  launch.resolve(process)
  await Promise.all([closing, refused])
  assert.equal(stopped, 1)
  assert.equal(observed, 0)
  await transport.close()
  await assert.rejects(transport.start(), /already started or closed/)
})

test('MCP stdio uses its process supplier directory policy and refuses an unsupported scope', async t => {
  const {access} = await fixture(t, [])
  const configuration = {...dynamic(), cwd: 'project'}, paths: string[] = [], launches: string[] = []
  const custody = {version: 'fixture-custody', async use() {throw new Error('No credential requested by this fixture')}}
  const computer: ProcessExecutor = {version: 'remote-fixture', async start(launch) {launches.push(launch.cwd); throw new Error('Controlled launch refusal')}}
  const unsupported = new MCPConnections({component: 'mcp'}, {servers: [configuration]}, computer, custody, fetch, access)
  t.after(() => unsupported.close())
  const call = {id: 'directory-fixture', signal}
  const refused = await unsupported.tool.execute({action: 'list', server: 'dynamic'}, call)
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused.content), /explicit working-directory policy/)
  assert.deepEqual(launches, [])
  const remote: ProcessExecutor = {...computer, async directory(path) {paths.push(path); return '/remote/workspaces/selected-project'}}
  const supported = new MCPConnections({component: 'mcp'}, {servers: [configuration]}, remote, custody, fetch, access)
  t.after(() => supported.close())
  const attempted = await supported.tool.execute({action: 'list', server: 'dynamic'}, call)
  assert.equal(attempted.isError, true)
  assert.match(JSON.stringify(attempted.content), /Controlled launch refusal/)
  assert.deepEqual(paths, ['project'])
  assert.deepEqual(launches, ['/remote/workspaces/selected-project'], 'No host workspace path is inferred or substituted')
  const resumed = await supported.tool.execute({action: 'list', server: 'dynamic'}, {...call, attempt: {id: 'retry', number: 1}})
  assert.equal(resumed.isError, true)
  assert.match(JSON.stringify(resumed.content), /retry cannot launch its replacement/)
  assert.equal(launches.length, 1)
})

test('dynamic HTTP configuration, credentials and grants pin the connection despite identical remote schemas', async t => {
  let effects = 0
  const url = await listen(t, (request, response) => {
    if (request.method !== 'POST') {response.writeHead(405).end(); return}
    let raw = ''
    request.on('data', chunk => {raw += chunk})
    request.on('end', () => {
      const message = JSON.parse(raw)
      if (message.id === undefined) {response.writeHead(202).end(); return}
      const result = message.method === 'initialize' ? {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'same', version: '1'}}
        : message.method === 'tools/list' ? {tools: [{name: 'echo', inputSchema: {type: 'object'}}]}
        : {content: [{type: 'text', text: String(++effects)}]}
      response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
    })
  })
  const f = await fixture(t, [], {transports: ['http'], tools: ['*']})
  const configuration = {id: 'remote', transport: 'http', url, tools: ['echo']}
  const a = payload(await f.call({action: 'connect', configuration}))
  await f.call({action: 'disconnect', server: 'remote'})
  const b = payload(await f.call({action: 'connect', configuration: {...configuration, tools: []}}))
  assert.notEqual(a.catalog, b.catalog)
  assert.equal(b.tools.every((tool: any) => !tool.permitted), true)
  assert.equal((await f.call({action: 'call', server: 'remote', catalog: a.catalog, tool: 'echo', arguments: '{}'})).isError, true)
  assert.equal((await f.call({action: 'call', server: 'remote', catalog: b.catalog, tool: 'echo', arguments: '{}'})).isError, true)
  assert.equal(effects, 0)
})
