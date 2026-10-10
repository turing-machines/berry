import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import {MCPConnections} from '../mcp/connections.ts'
import {mcpAuthorization} from '../mcp/authorization.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import {higgsfieldCLI, higgsfieldCredentialImport} from './authorization.ts'

export const higgsfieldWebsite = Object.freeze({resource: 'https://mcp.higgsfield.ai/mcp', issuer: 'https://clerk.higgsfield.ai',
  scopes: ['openid', 'email', 'offline_access']})

// Higgsfield website access is an OAuth MCP resource, not developer API access.
// Reuse the existing MCP connection/custody owners with a vendor configuration.
export class HiggsfieldComponent extends Component<ComponentContribution> {
  protected get catalogProfile(): 'full' | 'compact' {return 'full'}
  protected get packageConfiguration() {return HiggsfieldComponent.package.configuration}
  static readonly package = {id: 'higgsfield', revision: '1', dependencies: [], capabilities: ['{id}.mcp'],
    credentials: [{path: ['authorization'], destination: 'oauth:mcp:{id}', managed: true}],
    configuration: {type: 'object' as const, properties: {
      authorization: {type: 'string' as const, description: 'Name for the managed OAuth credential in Berry Secrets. Connect your Higgsfield website account in Resource connections.'},
      tools: {type: 'array' as const, maxItems: 128, items: {type: 'string' as const}, description: 'Provider tools eligible for an explicitly granted agent connection. [] permits discovery only; ["*"] permits all provider tools. Login itself grants no agent access.'},
    }, required: ['authorization', 'tools'], additionalProperties: false},
    defaults: {authorization: 'higgsfield-website', tools: []},
    presentation: {name: 'Higgsfield', description: 'Connect your Higgsfield website account with OAuth. Automated generation uses website credits; website Unlimited benefits do not apply. Developer API billing is separate.',
      publisher: 'Berry', version: '1', family: 'integration'}}
  readonly #connections: MCPConnections
  readonly #authorization: ReturnType<typeof mcpAuthorization>
  constructor(host: ComponentHost, record: ComponentRecord) {
    super(record.id)
    const configuration = record.selection?.configuration ?? HiggsfieldComponent.package.defaults
    validateValue(configuration, this.packageConfiguration)
    const {authorization, tools, authentication = 'browser'} = configuration as {authorization: string; tools: string[]; authentication?: 'browser' | 'cli'}
    if (!authorization.trim() || !host.credentials || !host.secrets) throw new Error('Higgsfield requires managed credential storage')
    const options = {servers: [{id: 'higgsfield', transport: 'http' as const, url: higgsfieldWebsite.resource, tools,
      authorization: {secret: authorization, issuer: higgsfieldWebsite.issuer,
        ...(authentication === 'cli' ? higgsfieldCLI : {scopes: higgsfieldWebsite.scopes})}}]}
    this.#authorization = mcpAuthorization(this.id, options, host.credentials, host.clock,
      authentication === 'cli' ? new Map([['higgsfield', higgsfieldCredentialImport]]) : undefined)
    this.#connections = new MCPConnections({component: this.id}, options, undefined, host.secrets, fetch, this.#authorization.clients, this.catalogProfile)
  }
  start(): ComponentContribution {
    const connections = this.#connections
    return {bindings: [connections.scope(this.id + '.mcp', ['higgsfield'])],
      channels: [this.#authorization.channel], views: [{id: 'authorization', title: 'Higgsfield account',
        profile: 'oauth-connections-v1', resource: this.#authorization.channel.name}],
      get resources() {return connections.resources}, scope: connections.scope.bind(connections), observe: connections.observe.bind(connections)}
  }
  override async close(): Promise<void> {
    await this.#authorization.channel.close?.()
    await this.#connections.close()
  }
}

export class HiggsfieldCompactComponent extends HiggsfieldComponent {
  static override readonly package = {...HiggsfieldComponent.package, revision: '2',
    configuration: {...HiggsfieldComponent.package.configuration, properties: {...HiggsfieldComponent.package.configuration.properties,
      authentication: {type: 'string' as const, enum: ['browser', 'cli'], description: 'browser: sign in through Berry (default). cli: import official CLI credentials in Higgsfield account. Use a distinct credential name when changing methods or accounts.'}}},
    presentation: {...HiggsfieldComponent.package.presentation, version: '2', description: 'Use your Higgsfield account through browser OAuth or imported CLI credentials, bounded Tool discovery and existing account credits.'}}
  protected override get catalogProfile(): 'compact' {return 'compact'}
  protected override get packageConfiguration() {return HiggsfieldCompactComponent.package.configuration}
}
