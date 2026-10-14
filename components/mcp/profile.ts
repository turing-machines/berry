import type {ComponentProfile} from '../profile.ts'
import type {Json} from '../../machine/memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {mcpConfiguration} from './configuration.ts'
import type {BindingContext} from '../contracts.ts'
import type {Services} from '../../machine/services.ts'

function definition(value: Json): {connection: string; tools: readonly string[]} {
  if (!isObject(value) || !hasKeys(value, ['connection', 'tools']) || typeof value.connection !== 'string' || !value.connection
    || !Array.isArray(value.tools) || !value.tools.length || value.tools.length > 128
    || value.tools.some(tool => typeof tool !== 'string' || !tool || tool.length > 256) || new Set(value.tools).size !== value.tools.length)
    throw new Error('MCP capability requires a connection name and distinct permitted tool names')
  return value as {connection: string; tools: readonly string[]}
}
function configuration(value: Json, connections: Readonly<Record<string, Json>>) {
  const selected = definition(value), connection = connections[selected.connection]
  if (!isObject(connection)) throw new Error('MCP connection is unavailable')
  if (connection.transport === 'stdio') {
    if (!hasKeys(connection, ['transport'])) throw new Error('stdio uses the capability’s declared component service')
    return mcpConfiguration({id: 'server', transport: 'stdio', service: selected.connection, tools: selected.tools}, true)
  }
  if (connection.transport !== 'http' || !hasKeys(connection, ['transport', 'url'], ['headers'])) throw new Error('MCP HTTP requires transport, url and optional headers')
  return mcpConfiguration({id: 'server', ...connection, tools: selected.tools})
}

// One protocol profile covers both transports. A packaged stdio capability
// refers to its existing declared process service; there is no second launcher.
export class MCPProfile implements ComponentProfile {
  readonly id = 'mcp'
  validate(value: Json): void {definition(value)}
  credentials(value: Json, connections: Readonly<Record<string, Json>>) {
    const selected = configuration(value, connections)
    return selected.transport === 'http' ? (selected.headers ?? []).flatMap(header => header.secret
      ? [{name: header.secret, destination: 'mcp:' + new URL(selected.url).href}] : []) : []
  }
  async bind(owner: Readonly<{component: string; id: string}>, value: Json, connections: Readonly<Record<string, Json>>, secrets: SecretResolver,
    ready: () => Promise<void>, access: BindingContext, _configuration?: Json, service?: () => Promise<{services: Services; id: string}>) {
    const selected = configuration(value, connections)
    if (selected.transport === 'stdio' && !service) throw new Error('MCP stdio requires its declared component service')
    const {MCPConnections} = await import('./connections.ts')
    const client = new MCPConnections({...owner, ready, ...(service ? {service} : {})}, {servers: [selected]}, undefined, secrets, fetch, access)
    const binding = client.scope(owner.component + '.' + owner.id, ['server'])
    if (!('tool' in binding)) throw new Error('MCP requires a Tool binding')
    // Publish readiness with the capability. stdio acquisition already joins
    // its declared service; a caller cannot observe an unstarted empty catalog.
    const opening = client.open()
    return {value: binding, get resources() {return client.resources}, open: () => opening, close: () => client.close()}
  }
}
