import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import {MCPConnections} from '../mcp/connections.ts'
import {mcpAuthorization} from '../mcp/authorization.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'

export const higgsfieldWebsite = Object.freeze({resource: 'https://mcp.higgsfield.ai/mcp', issuer: 'https://clerk.higgsfield.ai',
  scopes: ['openid', 'email', 'offline_access']})

// Higgsfield website access is an OAuth MCP resource, not developer API access.
// Reuse the existing MCP connection/custody owners with a vendor configuration.
export class HiggsfieldComponent extends Component<ComponentContribution> {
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
    validateValue(configuration, HiggsfieldComponent.package.configuration)
    const {authorization, tools} = configuration as {authorization: string; tools: string[]}
    if (!authorization.trim() || !host.credentials || !host.secrets) throw new Error('Higgsfield requires managed credential storage')
    const options = {servers: [{id: 'higgsfield', transport: 'http' as const, url: higgsfieldWebsite.resource, tools,
      authorization: {secret: authorization, issuer: higgsfieldWebsite.issuer, scopes: higgsfieldWebsite.scopes}}]}
    this.#authorization = mcpAuthorization(this.id, options, host.credentials, host.clock)
    this.#connections = new MCPConnections({component: this.id}, options, undefined, host.secrets, fetch, this.#authorization.clients)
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
