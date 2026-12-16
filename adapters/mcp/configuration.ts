import {capture} from '../../runtime/memory/value.ts'
import type {Schema} from '../../runtime/linking/contract.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {validateEnvironment} from '../secrets/environment.ts'
import type {Environment} from '../process/contract.ts'
import type {OAuthImportMethod} from '../oauth/method.ts'

export type MCPConfiguration = Readonly<{id: string; tools: readonly string[]}> & (
  Readonly<{transport: 'stdio'; command?: string; service?: string; args?: readonly string[]; cwd?: string; environment?: Environment}>
  | Readonly<{transport: 'http'; url: string; headers?: Environment; authorization?: Readonly<{secret: string; issuer: string; clientId?: string; scopes: readonly string[]; imports?: readonly OAuthImportMethod[]}>}>)
export type MCPConnectPolicy = Readonly<{transports: readonly ('stdio' | 'http')[]; tools: readonly string[]}>
export type MCPOptions = Readonly<{servers?: readonly MCPConfiguration[]; connect?: MCPConnectPolicy}>

// This limit applies to external servers in one declaration. A host can also supply its own services.
const maxServers = 16
export const mcpOperations = ['mcp.tools.list', 'mcp.tools.call'] as const

// A package can request specific peers. Process and credential custody remain
// with the placement. The operator-only connect policy is never imported.
export function packageServers(input: MCPOptions): readonly MCPConfiguration[] {
  const policy = mcpPolicy(input)
  if (policy.connect || !policy.servers?.length) throw new Error('Declare the MCP servers required by this package')
  return policy.servers
}

// A stdio peer runs against the captured package root. HTTP peers have no
// working directory in the package.
export function packageWorkingDirectory(servers: readonly MCPConfiguration[]): '.' | undefined {
  return servers.some(server => server.transport === 'stdio') ? '.' : undefined
}

// The portable declaration supplies connection requests, never permissions.
// Unsupported transports and invalid servers do not discard independent peers.
export function readMCPManifest(input: unknown, report: (reason: string) => void): MCPOptions {
  if (!isObject(input) || !hasKeys(input, ['$schema', 'mcpServers'])
    || input.$schema !== 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json' || !isObject(input.mcpServers))
    throw new Error('Invalid MCP manifest')
  const servers: MCPConfiguration[] = []
  for (const [id, value] of Object.entries(input.mcpServers)) {
    if (isObject(value) && ['stdio', 'sse'].includes(String(value.type))) {report('unsupported-mcp-transport'); continue}
    try {
      if (!isObject(value) || !hasKeys(value, ['type', 'url'], ['headers']) || value.type !== 'streamable-http'
        || value.headers !== undefined && (!isObject(value.headers) || Object.values(value.headers).some(item => typeof item !== 'string')))
        throw new Error('Invalid MCP server declaration')
      const headers = mcpHeaders(Object.entries(value.headers ?? {}).map(([name, value]) => ({name, value: value as string})), 'ignore')
      const server = mcpConfiguration({id, tools: ['*'], transport: 'http', url: value.url, headers}, true)
      if (servers.length >= maxServers) {report('mcp-server-limit'); continue}
      servers.push(server)
    } catch {report('invalid-mcp-server')}
  }
  return mcpPolicy({servers})
}

function names(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length <= 128 && value.every(name => typeof name === 'string' && name.length > 0 && name.length <= 256)
    && new Set(value).size === value.length
}

function mcpHeaders(input: unknown, framing: 'reject' | 'ignore'): Environment {
  if (!Array.isArray(input) || input.length > 32) throw new Error('Invalid MCP headers')
  const used = new Set<string>(), headers = []
  for (const header of input) {
    if (!isObject(header) || Object.keys(header).some(key => !['name', 'value', 'secret'].includes(key)) || typeof header.name !== 'string'
      || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(header.name) || used.has(header.name.toLowerCase()) || (header.value === undefined) === (header.secret === undefined)
      || header.value !== undefined && (typeof header.value !== 'string' || /[\r\n\0]/.test(header.value))
      || header.secret !== undefined && (typeof header.secret !== 'string' || !header.secret)) throw new Error('Each MCP header needs a unique name and exactly one value or secret reference')
    used.add(header.name.toLowerCase())
    if (/^mcp-/i.test(header.name) || ['accept', 'content-type', 'content-length', 'host', 'connection', 'transfer-encoding', 'last-event-id'].includes(header.name.toLowerCase())) {
      if (framing === 'reject') throw new Error('MCP framing and protocol headers belong to the transport; configure only provider headers')
    } else headers.push(header as Environment[number])
  }
  return capture(headers, Number.MAX_SAFE_INTEGER) as Environment
}

export function mcpPolicy(input: MCPOptions): MCPOptions {
  if (!isObject(input) || Object.keys(input).some(key => !['servers', 'connect'].includes(key))) throw new Error('MCP options accept servers and connect only')
  const servers = input.servers ?? []
  if (!Array.isArray(servers) || servers.length > maxServers) throw new Error(`Configure at most ${maxServers} MCP servers`)
  for (const server of servers) mcpConfiguration(server, true)
  const credentials = servers.flatMap(server => server.transport === 'http' && server.authorization ? [server.authorization.secret] : [])
  if (new Set(credentials).size !== credentials.length) throw new Error('Each configured OAuth connection requires its own explicit credential reference')
  if (new Set(servers.map(server => server.id)).size !== servers.length) throw new Error('Duplicate MCP server ID')
  const policy = input.connect
  if (policy !== undefined && (!isObject(policy) || Object.keys(policy).some(key => !['transports', 'tools'].includes(key))
    || !Array.isArray(policy.transports) || policy.transports.length > 2 || policy.transports.some(transport => !['stdio', 'http'].includes(transport))
    || new Set(policy.transports).size !== policy.transports.length || !names(policy.tools)))
    throw new Error('MCP connect requires explicit transports (stdio/http) and permitted tool names (or ["*"])')
  return capture(input, Number.MAX_SAFE_INTEGER) as MCPOptions
}

export function mcpConfiguration(input: unknown, configured = false): MCPConfiguration {
  if (!isObject(input) || Buffer.byteLength(JSON.stringify(input)) > 65536 || typeof input.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(input.id)
    || !names(input.tools)) throw new Error('MCP requires a server ID, explicit permitted tools and at most 64 KiB of configuration')
  const server = input as unknown as MCPConfiguration
  if (server.transport === 'stdio' && server.service !== undefined) {
    if (!configured || !server.service || Object.keys(server).some(key => !['id', 'tools', 'transport', 'service'].includes(key)))
      throw new Error('Managed stdio requires an exact package service reference')
  } else if (server.transport === 'stdio') {
    if (Object.keys(server).some(key => !['id', 'tools', 'transport', 'command', 'args', 'cwd', 'environment'].includes(key))
      || typeof server.command !== 'string' || !server.command || server.command.includes('\0')
      || server.args !== undefined && (!Array.isArray(server.args) || server.args.length > 256 || server.args.some(arg => typeof arg !== 'string' || arg.includes('\0')))
      || server.cwd !== undefined && (typeof server.cwd !== 'string' || server.cwd.includes('\0'))) throw new Error('Invalid MCP stdio configuration')
    validateEnvironment(server.environment ?? [])
  } else if (server.transport === 'http') {
    if (Object.keys(server).some(key => !['id', 'tools', 'transport', 'url', 'headers', ...(configured ? ['authorization'] : [])].includes(key)) || typeof server.url !== 'string') throw new Error('Invalid MCP HTTP configuration')
    const url = new URL(server.url)
    if (url.username || url.password || url.hash || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))
      throw new Error('MCP HTTP requires HTTPS or loopback HTTP, without URL credentials or fragments')
    const headers = mcpHeaders(server.headers ?? [], 'reject')
    if (server.authorization !== undefined) {
      const a = server.authorization
      if (!isObject(a) || Object.keys(a).some(key => !['secret', 'issuer', 'clientId', 'scopes', 'imports'].includes(key))
        || typeof a.secret !== 'string' || !a.secret || typeof a.issuer !== 'string' || !a.issuer
        || a.clientId !== undefined && (typeof a.clientId !== 'string' || !a.clientId || a.clientId.length > 1024)
        || !names(a.scopes) || a.scopes.length > 64 || headers.some(header => header.name.toLowerCase() === 'authorization')) throw new Error('Configured OAuth requires issuer, scopes and its managed credential, without an Authorization header')
      if (a.imports !== undefined && (!Array.isArray(a.imports) || a.imports.length > 15 || a.imports.some(method => !isObject(method)
        || Object.keys(method).some(key => !['id', 'clientId', 'label', 'description', 'scopes'].includes(key))
        || typeof method.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(method.id) || method.id === 'browser'
        || typeof method.clientId !== 'string' || !method.clientId || method.clientId.length > 1024
        || typeof method.label !== 'string' || !method.label || method.label.length > 256
        || typeof method.description !== 'string' || method.description.length > 2048 || !names(method.scopes))
        || new Set(a.imports.map(method => method.id)).size !== a.imports.length)) throw new Error('OAuth imports require distinct methods and their original public client and scopes')
    }
  } else throw new Error('MCP transport must be stdio or http')
  return capture(server, Number.MAX_SAFE_INTEGER) as MCPConfiguration
}

const environment: Schema = {type: 'array', items: {type: 'object', properties: {name: {type: 'string'}, value: {type: 'string'}, secret: {type: 'string'}}, required: ['name'], additionalProperties: false}}
export const mcpConfigurationSchema: Schema = {type: 'object', properties: {
  id: {type: 'string', description: 'Unused local name for this connection. Disconnect before reusing a name; old catalog receipts never authorize a replacement.'},
  tools: {type: 'array', items: {type: 'string'}, description: 'Requested tool names, [] for discovery only, or ["*"] for all tools if the host permits it. This can narrow but cannot enlarge the host connect grant.'},
  transport: {type: 'string', enum: ['stdio', 'http']}, command: {type: 'string', description: 'stdio: explicit executable, with arguments separately. No shell interpolation or automatic package installation.'},
  args: {type: 'array', items: {type: 'string'}}, cwd: {type: 'string', description: 'stdio: existing workspace directory, default ".".'},
  environment, url: {type: 'string', description: 'http: exact HTTPS endpoint or loopback HTTP URL without fragments or embedded credentials.'}, headers: environment,
}, required: ['id', 'transport', 'tools'], additionalProperties: false,
description: 'Exact MCP server configuration. Use secret handles for credentials, never literal values in command, args, URL, environment or headers. stdio environment secrets require the process destination; HTTP header secrets require mcp:<canonical URL>.'}

