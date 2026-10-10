import type {ComponentProfile} from '../profile.ts'
import type {Json} from '../../machine/memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {mcpConfiguration} from './configuration.ts'
import {MCPConnections} from './connections.ts'
import type {BindingContext} from '../contracts.ts'

function definition(value: Json): {connection: string; tools: readonly string[]} {
  if (!isObject(value) || !hasKeys(value, ['connection', 'tools']) || typeof value.connection !== 'string' || !value.connection
    || !Array.isArray(value.tools) || !value.tools.length || value.tools.length > 128
    || value.tools.some(tool => typeof tool !== 'string' || !tool || tool.length > 256) || new Set(value.tools).size !== value.tools.length)
    throw new Error('MCP capability requires a connection name and distinct permitted tool names')
  return value as {connection: string; tools: readonly string[]}
}

// Independent implementations serve the existing MCP protocol. This profile
// reuses the one client, schema validation, custody and uncertain-effect rules.
export class MCPProfile implements ComponentProfile {
  readonly id = 'mcp.http.v1'
  validate(value: Json): void {definition(value)}
  credentials(value: Json, connections: Readonly<Record<string, Json>>) {
    const selected = definition(value), connection = connections[selected.connection]
    if (!isObject(connection)) throw new Error('MCP connection is unavailable')
    const configuration = mcpConfiguration({id: 'server', transport: 'http', ...connection, tools: selected.tools})
    if (configuration.transport !== 'http') throw new Error('This profile requires HTTP')
    return (configuration.headers ?? []).flatMap(header => header.secret ? [{name: header.secret, destination: 'mcp:' + new URL(configuration.url).href}] : [])
  }
  bind(owner: Readonly<{component: string; id: string}>, value: Json, connections: Readonly<Record<string, Json>>, secrets: SecretResolver, ready: () => Promise<void>, access: BindingContext) {
    const selected = definition(value), connection = connections[selected.connection]
    if (!isObject(connection) || !hasKeys(connection, ['url', ...('headers' in connection ? ['headers'] : [])])) throw new Error('MCP HTTP connection requires url and optional credential-referenced headers')
    const configuration = mcpConfiguration({id: 'server', transport: 'http', ...connection, tools: selected.tools})
    const client = new MCPConnections(owner, {servers: [configuration]}, undefined, secrets, fetch, access)
    const name = owner.component + '.' + owner.id
    const binding = client.scope(name, ['server'])
    if (!('tool' in binding)) throw new Error('MCP requires a Tool binding')
    const tool = binding.tool
    return {value: {...binding, tool: {...tool, execute: async (input: Parameters<typeof tool.execute>[0], call: Parameters<typeof tool.execute>[1]) => {await ready(); return tool.execute(input, call)}}},
      get resources() {return client.resources}, close: () => client.close()}
  }
}
