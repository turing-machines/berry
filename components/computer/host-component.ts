import {Component} from '../../machine/component.ts'
import {HostComputerResource} from './host-resource.ts'
import type {HostEndpoint} from '../../adapters/discovery/locations.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentContribution} from '../contracts.ts'
import {validateValue, type Schema} from '../../machine/control/tool-definition.ts'

const configuration: Schema = {type: 'object', properties: {
  endpoint: {type: 'object', properties: {kind: {enum: ['wsl', 'windows']}, distribution: {type: 'string'}, principal: {type: 'string'}}, required: ['kind', 'principal'], additionalProperties: false},
  workspace: {type: 'string'},
}, required: ['endpoint', 'workspace'], additionalProperties: false}

export class HostComputerComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'host-computer', revision: '1', dependencies: [], contracts: ['computer'], capabilities: [], configuration,
    presentation: {name: 'Host environment', description: 'Durable process access in an explicitly selected Windows or WSL environment.', publisher: 'Berry', version: '1', family: 'computer'}}
  readonly #host: ComponentHost
  readonly #configuration: Readonly<{endpoint: HostEndpoint; workspace: string}>
  #resource: HostComputerResource | undefined
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const input = installation.selection?.configuration
    validateValue(input, configuration)
    const value = input as Readonly<{endpoint: HostEndpoint; workspace: string}>
    if (!host.state || !value.endpoint.principal || value.endpoint.kind === 'wsl' && !/^[a-zA-Z0-9._-]{1,128}$/.test(value.endpoint.distribution))
      throw new Error('Host environment requires an exact execution principal and durable machine state')
    this.#host = host; this.#configuration = value
  }
  get resource() {return this.#resource}
  async start(): Promise<ComponentContribution> {
    const {endpoint, workspace} = this.#configuration, signal = AbortSignal.timeout(20000)
    this.#resource = await HostComputerResource.open(this.id, endpoint, this.#host.state! + '.host-processes', workspace, signal)
    return {resources: [this.#resource]}
  }
  override async close(): Promise<void> {await this.#resource?.close()}
}
