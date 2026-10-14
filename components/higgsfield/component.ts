import {componentDescriptor} from "../descriptor.ts"
import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import {MCPConnections} from '../mcp/connections.ts'
import {mcpAuthorization} from '../mcp/authorization.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import {higgsfieldCLI, higgsfieldCredentialImport} from './authorization.ts'
import {higgsfieldJobs} from './jobs.ts'
import type {Clock} from '../../machine/control/clock.ts'

export const higgsfieldWebsite = Object.freeze({resource: 'https://mcp.higgsfield.ai/mcp', issuer: 'https://clerk.higgsfield.ai',
  scopes: ['openid', 'email', 'offline_access']})

// Higgsfield website access is an OAuth MCP resource, not developer API access.
// Reuse the existing MCP connection/custody owners with a vendor configuration.
export class HiggsfieldComponent extends Component<ComponentContribution> {
  static readonly package = componentDescriptor(new URL("./package.yaml", import.meta.url))
  readonly #connections: MCPConnections
  readonly #authorization: ReturnType<typeof mcpAuthorization>
  readonly #clock: Clock
  constructor(host: ComponentHost, record: ComponentRecord) {
    super(record.id)
    this.#clock = host.clock
    const configuration = record.selection?.configuration ?? HiggsfieldComponent.package.defaults
    validateValue(configuration, HiggsfieldComponent.package.configuration!)
    const {authorization, tools, authentication = 'browser'} = configuration as {authorization: string; tools: string[]; authentication?: 'browser' | 'cli'}
    if (!authorization.trim() || !host.credentials || !host.secrets) throw new Error('Higgsfield requires managed credential storage')
    const options = {servers: [{id: 'higgsfield', transport: 'http' as const, url: higgsfieldWebsite.resource, tools,
      authorization: {secret: authorization, issuer: higgsfieldWebsite.issuer,
        ...(authentication === 'cli' ? higgsfieldCLI : {scopes: higgsfieldWebsite.scopes})}}]}
    this.#authorization = mcpAuthorization(this.id, options, host.credentials, host.clock,
      authentication === 'cli' ? new Map([['higgsfield', higgsfieldCredentialImport]]) : undefined, id => this.#connections.reconnect(id))
    if (!host.access) throw new Error('Higgsfield requires component State and Content')
    this.#connections = new MCPConnections({component: this.id}, options, undefined, host.secrets, fetch, host.access, this.#authorization.clients,
      {higgsfield: ['balance', 'job_status', 'jobs_wait', 'show_generation_by_ids', 'transactions', 'models_explore', 'list_workspaces',
        'list_voices', 'get_preferences', 'animation_actions', 'apps_search', 'apps_describe']})
  }
  start(): ComponentContribution {
    const connections = this.#connections
    const opening = connections.open()
    const scope = (id: string, servers: readonly string[]) => higgsfieldJobs(connections.scope(id, servers), this.#clock)
    return {bindings: [scope(this.id + '.mcp', ['higgsfield'])],
      channels: [{...this.#authorization.channel, open: () => opening}], views: [{id: 'authorization', title: 'Higgsfield account',
        profile: 'oauth-connections-v1', resource: this.#authorization.channel.name}],
      get resources() {return connections.resources}, scope, observe: connections.observe.bind(connections)}
  }
  override async close(): Promise<void> {
    await this.#authorization.channel.close?.()
    await this.#connections.close()
  }
}
