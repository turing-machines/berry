import {Component, type ComponentContext} from '../../machine/component.ts'
import type {ComponentContribution, BindingContext} from '../contracts.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {computerResource} from '../computer/contract.ts'
import {processExecutor} from '../../machine/computer.ts'
import {MCPConnections, type MCPOptions} from './connections.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {mcpAuthorizedConfigurationSchema, mcpPolicy} from './configuration.ts'
import {mcpAuthorization} from './authorization.ts'

export class MCPComponent extends Component<ComponentContribution> {
  static readonly package = {secretUses: ['mcp:*', 'process'], id: 'mcp', revision: '5',
    presentation: {name: 'Berry MCP Connections', description: 'Connect MCP resources with OAuth or configured credentials, bounded catalog search and individual Tool schemas.', publisher: 'Berry', version: '5', family: 'integration'}, dependencies: [], optionalDependencies: ['computer'], capabilities: ['{id}.gateway','{id}.manage'], defaults: {},
    credentials: [{path: ['servers', '*', 'authorization', 'secret'], destination: 'oauth:mcp:{id}', managed: true}], configuration: {
    type: 'object' as const, description: 'Configured MCP connections and the explicit policy for adding connections. Credential values stay in custody.', properties: {
      servers: {type: 'array' as const, maxItems: 16, items: mcpAuthorizedConfigurationSchema},
      connect: {type: 'object' as const, properties: {transports: {type: 'array' as const, maxItems: 2, items: {type: 'string' as const, enum: ['stdio', 'http']}},
        tools: {type: 'array' as const, maxItems: 128, items: {type: 'string' as const}}}, required: ['transports', 'tools'], additionalProperties: false},
    }, additionalProperties: false}}
  readonly #custody: SecretResolver | undefined
  readonly #computer: Component<ComponentContribution> | undefined
  readonly #configuration: MCPOptions
  #connections: MCPConnections | undefined
  readonly #authorization: ReturnType<typeof mcpAuthorization> | undefined
  readonly #access: BindingContext
  constructor(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>) {
    const computer = dependencies.get('computer')
    super(installation.id, computer ? [computer] : [])
    this.#custody = host.secrets; this.#computer = computer
    if (!host.access) throw new Error('MCP requires component State and Content')
    this.#access = host.access
    this.#configuration = mcpPolicy((installation.selection?.configuration ?? {}) as MCPOptions)
    if (this.#configuration.servers?.some(server => server.transport === 'http' && server.authorization)) {
      if (!host.credentials) throw new Error('OAuth requires managed credential storage')
      this.#authorization = mcpAuthorization(this.id, this.#configuration, host.credentials, host.clock)
    }
  }
  start(context: ComponentContext): ComponentContribution {
    const custody = this.#custody, computer = this.#computer ? processExecutor(computerResource(context, this.#computer)) : undefined
    if (!computer && this.#configuration.servers?.some(server => server.transport === 'stdio'))
      throw new Error('MCP stdio requires direct process execution from its Computer dependency')
    const connections = this.#connections = custody ? new MCPConnections({component: this.id}, this.#configuration, computer, custody, fetch, this.#access, this.#authorization?.clients) : undefined
    return {bindings: connections ? [connections.tool,connections.management].map(tool=>({id:tool.definition.name,version:connections.version,tool})) : [],
      ...(this.#authorization ? {channels: [this.#authorization.channel], views: [{id: 'authorization', title: 'Resource connections',
        profile: 'oauth-connections-v1', resource: this.#authorization.channel.name}]} : {}),
      get resources() {return connections?.resources ?? []}, ...(connections ? {scope: connections.scope.bind(connections), observe: connections.observe.bind(connections)} : {})}
  }
  override async close(): Promise<void> {await this.#authorization?.channel.close?.(); await this.#connections?.close()}
}
