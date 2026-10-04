import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {Workspace} from '../../adapters/workspace/workspace.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {ComputerComponent} from '../computer/contract.ts'
import {MCP, type MCPOptions} from './client.ts'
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
  readonly #workspace: Workspace | undefined
  readonly #custody: SecretResolver | undefined
  readonly #computer: ComputerComponent | undefined
  readonly #configuration: MCPOptions
  #client: MCP | undefined
  constructor(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>) {
    const computer = dependencies.get('computer')
    if (computer && !(computer instanceof ComputerComponent)) throw new Error('MCP process transport requires a compatible Computer component')
    super(installation.id, computer ? [computer] : [])
    this.#workspace = host.workspace; this.#custody = host.secrets; this.#computer = computer as ComputerComponent | undefined
    this.#configuration = (installation.selection?.configuration ?? {}) as MCPOptions
  }
  start(): ComponentContribution {
    const workspace = this.#workspace, custody = this.#custody, computer = this.#computer?.processExecutor
    const client = this.#client = custody ? new MCP(this.#configuration, computer, workspace, custody, fetch) : undefined
    return {bindings: client ? [{id: 'mcp', version: client.version, tool: client.tool}] : [], ...(client ? {scope: client.scope.bind(client)} : {})}
  }
  override async close(): Promise<void> {await this.#client?.close()}
}
