import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {ComputerComponent} from '../computer/contract.ts'
import {MCPConnections, type MCPOptions} from './connections.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {mcpConfigurationSchema, mcpAuthorizedConfigurationSchema, mcpPolicy} from './configuration.ts'
import {mcpAuthorization} from './authorization.ts'
import type {MCPRecovery} from './operation.ts'

export class MCPComponent extends Component<ComponentContribution> {
  protected get catalogProfile(): 'full' | 'compact' {return 'full'}
  protected get recoverable(): boolean {return false}
  static readonly package = {secretUses: ['mcp:*', 'process'], id: 'mcp', revision: '2',
    presentation: {name: 'Berry MCP Connections', description: 'Connect configured MCP servers over HTTP or a managed process.', publisher: 'Berry', version: '2', family: 'integration'}, dependencies: [], optionalDependencies: ['computer'], capabilities: ['mcp'], defaults: {}, configuration: {
    type: 'object' as const, description: 'Configured MCP connections and the explicit policy for adding connections. Credential values stay in custody.', properties: {
      servers: {type: 'array' as const, maxItems: 16, items: mcpConfigurationSchema},
      connect: {type: 'object' as const, properties: {transports: {type: 'array' as const, maxItems: 2, items: {type: 'string' as const, enum: ['stdio', 'http']}},
        tools: {type: 'array' as const, maxItems: 128, items: {type: 'string' as const}}}, required: ['transports', 'tools'], additionalProperties: false},
    }, additionalProperties: false}}
  readonly #custody: SecretResolver | undefined
  readonly #computer: ComputerComponent | undefined
  readonly #configuration: MCPOptions
  #connections: MCPConnections | undefined
  readonly #authorization: ReturnType<typeof mcpAuthorization> | undefined
  readonly #recovery: MCPRecovery | undefined
  constructor(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>) {
    const computer = dependencies.get('computer')
    if (computer && !(computer instanceof ComputerComponent)) throw new Error('MCP process transport requires a compatible Computer component')
    super(installation.id, computer ? [computer] : [])
    this.#custody = host.secrets; this.#computer = computer as ComputerComponent | undefined
    if (this.recoverable) {
      if (!host.access) throw new Error('Recoverable MCP requires component State and Content')
      this.#recovery = {access: host.access}
    }
    this.#configuration = mcpPolicy((installation.selection?.configuration ?? {}) as MCPOptions)
    if (this.#configuration.servers?.some(server => server.transport === 'http' && server.authorization)) {
      if (!host.credentials) throw new Error('OAuth requires the managed credential contract of MCP revision 3')
      this.#authorization = mcpAuthorization(this.id, this.#configuration, host.credentials, host.clock)
    }
  }
  start(): ComponentContribution {
    const custody = this.#custody, computer = this.#computer?.resource
    const connections = this.#connections = custody ? new MCPConnections({component: this.id}, this.#configuration, computer, custody, fetch, this.#authorization?.clients, this.catalogProfile, this.#recovery) : undefined
    return {bindings: connections ? [{id: 'mcp', version: connections.version, tool: connections.tool}] : [],
      ...(this.#authorization ? {channels: [this.#authorization.channel], views: [{id: 'authorization', title: 'Resource connections',
        profile: 'oauth-connections-v1', resource: this.#authorization.channel.name}]} : {}),
      get resources() {return connections?.resources ?? []}, ...(connections ? {scope: connections.scope.bind(connections), observe: connections.observe.bind(connections)} : {})}
  }
  override async close(): Promise<void> {await this.#authorization?.channel.close?.(); await this.#connections?.close()}
}

// Retain revision 2 as an exact selectable package. OAuth is an explicit update
// with declared managed custody; it cannot widen an old installation's rights.
export class MCPAuthorizedComponent extends MCPComponent {
  static override readonly package = {...MCPComponent.package, revision: '3',
    presentation: {...MCPComponent.package.presentation, version: '3', description: 'Connect MCP servers with configured keys, OAuth or managed processes.'},
    credentials: [{path: ['servers', '*', 'authorization', 'secret'], destination: 'oauth:mcp:{id}', managed: true}],
    configuration: {...MCPComponent.package.configuration, properties: {...MCPComponent.package.configuration.properties,
      servers: {type: 'array' as const, maxItems: 16, items: mcpAuthorizedConfigurationSchema}}}}
}

export class MCPCompactComponent extends MCPAuthorizedComponent {
  static override readonly package = {...MCPAuthorizedComponent.package, revision: '4',
    presentation: {...MCPAuthorizedComponent.package.presentation, version: '4', description: 'Connect MCP resources with OAuth or configured credentials, bounded catalog search and individual Tool schemas.'}}
  protected override get catalogProfile(): 'compact' {return 'compact'}
}

export class MCPRecoverableComponent extends MCPCompactComponent {
  static override readonly package = {...MCPCompactComponent.package, revision: '5',
    presentation: {...MCPCompactComponent.package.presentation, version: '5', description: 'MCP access with machine-owned bounded retries, original effect retention and exact credential/catalog checks.'}}
  protected override get recoverable(): boolean {return true}
}
