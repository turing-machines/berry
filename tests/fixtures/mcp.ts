import type {TestContext} from 'node:test'
import {createServer, type ServerResponse} from 'node:http'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {compose} from '../../composition/compose.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {MCPConnections} from '../../components/mcp/connections.ts'
import {SecretVault} from './secrets.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {RetryClock} from '../helpers.ts'
import {LocalComputerResource} from '../../components/computer/resource.ts'
import {ProcessServiceDriver} from '../../components/computer/service.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {Services} from '../../machine/services.ts'
import {Logger} from '../../utils/log.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Target} from '../../machine/control/call.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {Tool as MCPTool} from '@modelcontextprotocol/sdk/types.js'
import type {Clock} from '../../machine/control/clock.ts'

export const payload = (result: ToolResult) => JSON.parse((result.content as {parts: {text: string}[]}).parts[0]!.text)
export function operation(binding: Binding, name: string) {
  if (!('tool' in binding)) throw new Error('Expected a Tool')
  const entry = binding.tool.catalog!.list().find(entry => entry.name.endsWith('/' + name))
  if (!entry) throw new Error('Unavailable operation: ' + name)
  const tool = binding.tool.catalog!.resolve(entry.selection, entry.definition)!
  const target: Target = {id: binding.id, version: binding.version, kind: 'tool', selection: entry.selection, definition: entry.definition,
    ...(binding.port ? {port: binding.port} : {})}
  return {tool, target}
}
export const originalSchema = {type: 'object' as const, $defs: {value: {type: 'string', minLength: 2}}, properties: {value: {$ref: '#/$defs/value'}}, required: ['value'], additionalProperties: false}
const main: Binding = {id: 'main', version: 'mcp-tools', definition: {name: 'main', description: 'Invoke one exact granted provider operation'},
  step: ({state, results, input}) => state === null ? {state: true, consume: [], calls: [{target: (input as {target: Target}).target, args: (input as {args: Json}).args}]}
    : {state, consume: results.map(result => result.id), calls: [], result: results[0]!.outcome}}

export async function httpMCP(t: TestContext, options: {binding?: (binding: Binding, clock: Clock) => Binding; readOnly?: readonly string[]} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-mcp-tools-')), clock = new RetryClock(), vault = new SecretVault(join(directory, 'custody'))
  const observed = {initializations: 0, lists: 0, effects: 0, reads: 0, session: '', changed: false}
  let intercept: ((message: any, response: ServerResponse) => boolean) | undefined
  let onSave: ((stage: 'before' | 'after', value: Json) => Promise<void>) | undefined
  let tools: MCPTool[] = ['generate', 'inspect', 'other_read'].map(name => ({name, description: 'Original operation', inputSchema: originalSchema,
    annotations: {readOnlyHint: true, idempotentHint: true}}))
  const server = createServer((request, response) => {
    if (request.method !== 'POST') {response.writeHead(405).end(); return}
    let body = ''; request.on('data', chunk => {body += chunk})
    request.on('end', () => {
      const message = JSON.parse(body)
      if (message.id === undefined) {response.writeHead(202).end(); return}
      if (message.method === 'server/discover') {response.writeHead(200, {'content-type': 'application/json'})
        .end(JSON.stringify({jsonrpc: '2.0', id: message.id, error: {code: -32601, message: 'Legacy peer'}})); return}
      if (message.method === 'initialize') observed.initializations++
      if (message.method === 'tools/list') observed.lists++
      if (message.method === 'tools/call') message.params.name.startsWith('generate') ? observed.effects++ : observed.reads++
      if (intercept?.(message, response)) return
      const result = message.method === 'initialize' ? {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'controlled', version: '1'}}
        : message.method === 'tools/list' ? {tools: tools.map(tool => ({...tool, description: observed.changed ? 'Changed operation' : tool.description}))}
          : {content: [{type: 'text', text: 'original-job'}], structuredContent: message.params.arguments}
      response.writeHead(200, {'content-type': 'application/json', ...(observed.session ? {'mcp-session-id': observed.session} : {})})
        .end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as {port: number}).port}/mcp`
  await vault.set('AUTH', 'controlled-original', ['mcp:' + url])
  let machine: Awaited<ReturnType<typeof compose>>, mcp: MCPConnections, binding: Binding, sequence = 0
  const connect = (host: typeof machine) => {
    const access = new ComponentAccess(host, clock, 'controlled')
    return new MCPConnections({component: 'controlled'}, {servers: [{id: 'remote', transport: 'http', url, tools: ['*'], headers: [{name: 'Authorization', secret: 'AUTH'}]}]}, undefined, vault, fetch,
      {...access, state: {...access.state, set: async (collection, key, version, value, signal) => {
        await onSave?.('before', value); const result = await access.state.set(collection, key, version, value, signal); await onSave?.('after', value); return result
      }}}, undefined, {remote: ['inspect', 'other_read', ...options.readOnly ?? []]})
  }
  const open = async () => {machine = await compose(join(directory, 'history.sqlite'), async host => {
    mcp = connect(host); await mcp.open(); binding = mcp.scope('resource', ['remote']); binding = options.binding?.(binding, clock) ?? binding; return [main, binding]
  }, 2, {clock})}
  await open()
  t.after(async () => {await mcp.close(); await machine.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, {recursive: true, force: true})})
  return {directory, clock, observed, url, vault, get machine() {return machine}, get mcp() {return mcp}, get binding() {return binding},
    intercept(value?: typeof intercept) {intercept = value}, onSave(value?: typeof onSave) {onSave = value}, setTools(value: typeof tools) {tools = value},
    async reopen() {await mcp.close(); await machine.close(); await open()},
    call(name: string, args: Json = {value: 'ok'}, call?: Partial<Parameters<Tool['execute']>[1]>) {
      return operation(binding, name).tool.execute(args, {id: 'direct-' + ++sequence, signal: t.signal, ...call})
    },
    async run(target = operation(binding, 'generate').target, args: Json = {value: 'ok'}) {
      const id = await machine.start('main', {target, args}, ['resource'], {calls: 20, steps: 40, concurrency: 2, deadline: clock.now() + 600000})
      const result = await machine.run(id); return {id, result, view: machine.inspect(id)}
    },
  }
}

export async function stdioMCP(t: TestContext, modern = false) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-mcp-resident-')), root = join(directory, 'workspace')
  await mkdir(root)
  const clock = new SystemClock(), workspace = new Workspace(root), vault = new SecretVault(join(directory, 'custody'))
  const computer = new LocalComputerResource('computer', {PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {})}, clock, vault, undefined, undefined, workspace)
  const machine = await compose(join(directory, 'history.sqlite'), [], 1)
  const access = new ComponentAccess(machine, clock, 'resident'), driver = new ProcessServiceDriver(access.content, clock, workspace, computer)
  let services = new Services(machine.state!, [driver], () => true, Logger.silent(), clock), mcp: MCPConnections
  const open = () => new MCPConnections({component: 'resident', componentVersion: 1}, {servers: [{id: 'local', transport: 'stdio', command: process.execPath,
    args: [fileURLToPath(new URL(modern ? './mcp-modern.mjs' : './mcp-server.mjs', import.meta.url))], tools: ['echo', 'change', 'bad_output', 'uncertain']}],
    connect: {transports: ['stdio'], tools: ['echo']}}, () => services, vault, fetch, access)
  mcp = open()
  t.after(async () => {await mcp.close(); await services.close(); await machine.close(); await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  return {root, machine, get mcp() {return mcp}, get services() {return services},
    async reopen() {await mcp.close(); await services.close(); services = new Services(machine.state!, [driver], () => true, Logger.silent(), clock); mcp = open(); await mcp.open()},
    async start() {await mcp.open(); return mcp.scope('resource', ['local'])},
  }
}
