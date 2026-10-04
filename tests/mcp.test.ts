import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http'
import {MCP, type MCPConfiguration, type MCPOptions} from '../components/mcp/client.ts'
import {Computer} from '../components/computer/computer.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SecretVault} from '../adapters/secrets/vault.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Memory, references} from '../machine/memory/memory.ts'
import type {ToolResult} from '../machine/control/tool.ts'

const signal = new AbortController().signal
const payload = (result: ToolResult) => JSON.parse((result.content as {parts: {text: string}[]}).parts[0]!.text)
async function fixture(t: TestContext, servers: readonly MCPConfiguration[], connect?: MCPOptions['connect']) {
  const path = await mkdtemp(join(tmpdir(), 'berry-mcp-')), root = join(path, 'workspace')
  await mkdir(root)
  const workspace = new Workspace(root), vault = new SecretVault(join(path, 'custody'))
  const computer = new Computer({PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {})}, new SystemClock(), vault)
  const mcp = new MCP({servers, ...(connect ? {connect} : {})}, computer, workspace, vault, fetch)
  t.after(async () => {await mcp.close(); await workspace.close(); await rm(path, {recursive: true, force: true})})
  let id = 0
  return {mcp, root, vault, call: (input: unknown) => mcp.tool.execute(input, {id: 'mcp-' + ++id, signal})}
}

test('stdio MCP preserves schemas, enforces grants and catalog identity, and never repeats an uncertain effect', {timeout: 30000}, async t => {
  const server: MCPConfiguration = {id: 'fixture', transport: 'stdio', command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url))], tools: ['echo', 'change', 'bad_output', 'uncertain'],
    environment: [{name: 'FIXTURE_SECRET', secret: 'TOKEN'}]}
  const f = await fixture(t, [server])
  await f.vault.set('TOKEN', 'stdio-fixture-credential', ['process'])
  const listed = await f.call({action: 'list', server: 'fixture'})
  assert.equal(listed.isError, false, JSON.stringify(listed))
  const catalog = payload(listed)
  assert.equal(catalog.tools.length, 5)
  assert.deepEqual(catalog.tools.find((tool: {name: string}) => tool.name === 'echo').inputSchema.properties.value, {$ref: '#/$defs/value'})
  const invoke = (tool: string, args: object = {}) => f.call({action: 'call', server: 'fixture', catalog: catalog.catalog, tool, arguments: JSON.stringify(args)})
  assert.equal((await invoke('echo', {value: 2})).isError, true)
  assert.equal((await invoke('forbidden')).isError, true)
  const echo = await invoke('echo', {value: 12})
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

async function listen(t: TestContext, handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve, reject) => {server.close(error => error ? reject(error) : resolve()); server.closeAllConnections()}))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return `http://127.0.0.1:${address.port}/mcp`
}

test('Streamable HTTP uses current destination credentials and refuses invalid arguments without a remote call', {timeout: 15000}, async t => {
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
  await f.vault.set('AUTH', 'Bearer rotated-fixture', ['mcp:' + url])
  const input = {action: 'call', server: 'remote', catalog, tool: 'echo'}
  assert.equal((await f.call({...input, arguments: JSON.stringify({value: 'accepted', extra: true})})).isError, true)
  assert.equal((await f.call({...input, arguments: '{"value":"discarded","value":"accepted"}'})).isError, true)
  assert.equal(effects, 0)
  const called = await f.call({...input, arguments: JSON.stringify({value: 'accepted'})})
  assert.equal(called.isError, false)
  assert.equal(effects, 1)
  assert.equal(lastHeader, 'Bearer rotated-fixture')
  assert.equal(payload(called).result.content[0].text, '[secret withheld]')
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
  assert.deepEqual(payload(allowed).permitted, ['echo'])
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
  assert.notEqual(a.configuration, b.configuration)
  assert.deepEqual(b.permitted, [])
  assert.equal((await f.call({action: 'call', server: 'remote', catalog: a.catalog, tool: 'echo', arguments: '{}'})).isError, true)
  assert.equal((await f.call({action: 'call', server: 'remote', catalog: b.catalog, tool: 'echo', arguments: '{}'})).isError, true)
  assert.equal(effects, 0)
})
