import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {ComputerComponent} from '../computer/contract.ts'
import {MCPConnections, type MCPOptions} from './connections.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {mcpConfigurationSchema} from './configuration.ts'

export class MCPComponent extends Component<ComponentContribution> {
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
  constructor(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>) {
    const computer = dependencies.get('computer')
    if (computer && !(computer instanceof ComputerComponent)) throw new Error('MCP process transport requires a compatible Computer component')
    super(installation.id, computer ? [computer] : [])
    this.#custody = host.secrets; this.#computer = computer as ComputerComponent | undefined
    this.#configuration = (installation.selection?.configuration ?? {}) as MCPOptions
  }
  start(): ComponentContribution {
    const custody = this.#custody, computer = this.#computer?.resource
    const connections = this.#connections = custody ? new MCPConnections({component: this.id}, this.#configuration, computer, custody, fetch) : undefined
    return {bindings: connections ? [{id: 'mcp', version: connections.version, tool: connections.tool}] : [],
      get resources() {return connections?.resources ?? []}, ...(connections ? {scope: connections.scope.bind(connections)} : {})}
  }
  override async close(): Promise<void> {await this.#connections?.close()}
}
