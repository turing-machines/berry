import {immutable} from '../../machine/memory/value.ts'
import type {Schema} from '../../machine/control/tool-definition.ts'
import {isObject} from '../../utils/object.ts'
import {validateEnvironment} from '../../adapters/secrets/environment.ts'
import type {Environment} from '../../machine/secrets.ts'

export type MCPConfiguration = Readonly<{id: string; tools: readonly string[]}> & (
  Readonly<{transport: 'stdio'; command?: string; service?: string; args?: readonly string[]; cwd?: string; environment?: Environment}>
  | Readonly<{transport: 'http'; url: string; headers?: Environment; authorization?: Readonly<{secret: string; issuer: string; clientId?: string; scopes: readonly string[]}>}>)
export type MCPConnectPolicy = Readonly<{transports: readonly ('stdio' | 'http')[]; tools: readonly string[]}>
export type MCPOptions = Readonly<{servers?: readonly MCPConfiguration[]; connect?: MCPConnectPolicy}>

function names(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length <= 128 && value.every(name => typeof name === 'string' && name.length > 0 && name.length <= 256)
    && new Set(value).size === value.length
}

export function mcpPolicy(input: MCPOptions): MCPOptions {
  if (!isObject(input) || Object.keys(input).some(key => !['servers', 'connect'].includes(key))) throw new Error('MCP options accept servers and connect only')
  const servers = input.servers ?? []
  if (!Array.isArray(servers) || servers.length > 16) throw new Error('Configure at most 16 MCP servers')
  for (const server of servers) mcpConfiguration(server, true)
  const credentials = servers.flatMap(server => server.transport === 'http' && server.authorization ? [server.authorization.secret] : [])
  if (new Set(credentials).size !== credentials.length) throw new Error('Each configured OAuth connection requires its own explicit credential reference')
  if (new Set(servers.map(server => server.id)).size !== servers.length) throw new Error('Duplicate MCP server ID')
  const policy = input.connect
  if (policy !== undefined && (!isObject(policy) || Object.keys(policy).some(key => !['transports', 'tools'].includes(key))
    || !Array.isArray(policy.transports) || policy.transports.length > 2 || policy.transports.some(transport => !['stdio', 'http'].includes(transport))
    || new Set(policy.transports).size !== policy.transports.length || !names(policy.tools)))
    throw new Error('MCP connect requires explicit transports (stdio/http) and permitted tool names (or ["*"])')
  return immutable(input)
}

export function mcpConfiguration(input: unknown, configured = false): MCPConfiguration {
  if (!isObject(input) || Buffer.byteLength(JSON.stringify(input)) > 65536 || typeof input.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(input.id)
    || !names(input.tools)) throw new Error('MCP requires a server ID, explicit permitted tools and at most 64 KiB of configuration')
  const server = input as unknown as MCPConfiguration
  if (server.transport === 'stdio' && server.service !== undefined) {
    if (!configured || !server.service || Object.keys(server).some(key => !['id', 'tools', 'transport', 'service'].includes(key)))
      throw new Error('Managed stdio requires an exact component service reference')
  } else if (server.transport === 'stdio') {
    if (Object.keys(server).some(key => !['id', 'tools', 'transport', 'command', 'args', 'cwd', 'environment'].includes(key))
      || typeof server.command !== 'string' || !server.command || server.command.includes('\0')
      || server.args !== undefined && (!Array.isArray(server.args) || server.args.length > 256 || server.args.some(arg => typeof arg !== 'string' || arg.includes('\0')))
      || server.cwd !== undefined && (typeof server.cwd !== 'string' || server.cwd.includes('\0'))) throw new Error('Invalid MCP stdio configuration')
    validateEnvironment(server.environment ?? [])
  } else if (server.transport === 'http') {
    if (Object.keys(server).some(key => !['id', 'tools', 'transport', 'url', 'headers', ...(configured ? ['authorization'] : [])].includes(key)) || typeof server.url !== 'string') throw new Error('Invalid MCP HTTP configuration')
    const url = new URL(server.url)
    if (url.username || url.password || url.hash || url.search || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))
      throw new Error('MCP HTTP requires HTTPS or loopback HTTP, without URL credentials, fragments or query secrets')
    if (server.headers !== undefined && (!Array.isArray(server.headers) || server.headers.length > 32)) throw new Error('Invalid MCP headers')
    const used = new Set<string>()
    for (const header of server.headers ?? []) {
      if (!isObject(header) || Object.keys(header).some(key => !['name', 'value', 'secret'].includes(key)) || typeof header.name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9-]*$/.test(header.name)
        || used.has(header.name.toLowerCase()) || (header.value === undefined) === (header.secret === undefined)
        || header.value !== undefined && (typeof header.value !== 'string' || /[\r\n\0]/.test(header.value))
        || header.secret !== undefined && (typeof header.secret !== 'string' || !header.secret)) throw new Error('Each MCP header needs a unique name and exactly one value or secret reference')
      used.add(header.name.toLowerCase())
      if (/^mcp-/i.test(header.name) || ['accept', 'content-type', 'content-length', 'host', 'connection', 'transfer-encoding', 'last-event-id'].includes(header.name.toLowerCase()))
        throw new Error('MCP framing and protocol headers belong to the transport; configure only provider headers')
    }
    if (server.authorization !== undefined) {
      const a = server.authorization
      if (!isObject(a) || Object.keys(a).some(key => !['secret', 'issuer', 'clientId', 'scopes'].includes(key))
        || typeof a.secret !== 'string' || !a.secret || typeof a.issuer !== 'string' || !a.issuer
        || a.clientId !== undefined && (typeof a.clientId !== 'string' || !a.clientId || a.clientId.length > 1024)
        || !names(a.scopes) || a.scopes.length > 64 || used.has('authorization')) throw new Error('Configured OAuth requires issuer, scopes and its managed credential, without an Authorization header')
    }
  } else throw new Error('MCP transport must be stdio or http')
  return immutable(server)
}

const environment: Schema = {type: 'array', items: {type: 'object', properties: {name: {type: 'string'}, value: {type: 'string'}, secret: {type: 'string'}}, required: ['name'], additionalProperties: false}}
export const mcpConfigurationSchema: Schema = {type: 'object', properties: {
  id: {type: 'string', description: 'Unused local name for this connection. Disconnect before reusing a name; old catalog receipts never authorize a replacement.'},
  tools: {type: 'array', items: {type: 'string'}, description: 'Requested tool names, [] for discovery only, or ["*"] for all tools if the host permits it. This can narrow but cannot enlarge the host connect grant.'},
  transport: {type: 'string', enum: ['stdio', 'http']}, command: {type: 'string', description: 'stdio: explicit executable, with arguments separately. No shell interpolation or automatic package installation.'},
  args: {type: 'array', items: {type: 'string'}}, cwd: {type: 'string', description: 'stdio: existing workspace directory, default ".".'},
  environment, url: {type: 'string', description: 'http: exact HTTPS endpoint or loopback HTTP URL without query, fragment or embedded credentials.'}, headers: environment,
}, required: ['id', 'transport', 'tools'], additionalProperties: false,
description: 'Exact MCP server configuration. Use secret handles for credentials, never literal values in command, args, URL, environment or headers. stdio environment secrets require the process destination; HTTP header secrets require mcp:<canonical URL>.'}

// OAuth setup is host management. It is deliberately absent from the agent's
// dynamic connect schema, so an MCP Tool grant cannot initiate provider login.
export const mcpAuthorizedConfigurationSchema: Schema = {...mcpConfigurationSchema, properties: {...mcpConfigurationSchema.properties,
  authorization: {type: 'object', properties: {secret: {type: 'string'}, issuer: {type: 'string'}, clientId: {type: 'string'},
    scopes: {type: 'array', maxItems: 64, items: {type: 'string'}}}, required: ['secret', 'issuer', 'scopes'], additionalProperties: false}}}
