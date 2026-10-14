import {componentDescriptor} from "../descriptor.ts"
import {Component} from '../../machine/component.ts'
import {HostComputerResource} from './host-resource.ts'
import type {HostEndpoint} from '../../adapters/discovery/locations.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord, ComponentPackage} from '../../machine/components.ts'
import type {ComponentContribution} from '../contracts.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'

export class HostComputerComponent extends Component<ComponentContribution> {
  static readonly package: ComponentPackage = componentDescriptor(new URL("./host-computer/package.yaml", import.meta.url))
  readonly #host: ComponentHost
  readonly #configuration: Readonly<{endpoint: HostEndpoint; workspace: string; projectRoots?: readonly string[]}>
  #resource: HostComputerResource | undefined
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const input = installation.selection?.configuration
    validateValue(input, HostComputerComponent.package.configuration!)
    const value = input as Readonly<{endpoint: HostEndpoint; workspace: string}>
    if (!host.state || !value.endpoint.principal || value.endpoint.kind === 'wsl' && !/^[a-zA-Z0-9._-]{1,128}$/.test(value.endpoint.distribution))
      throw new Error('Host environment requires an exact execution principal and durable machine state')
    this.#host = host; this.#configuration = value
  }
  get resource() {return this.#resource}
  async start(): Promise<ComponentContribution> {
    const {endpoint, workspace, projectRoots} = this.#configuration, signal = AbortSignal.timeout(20000)
    this.#resource = await HostComputerResource.open(this.id, endpoint, this.#host.state! + '.host-processes', workspace, signal, projectRoots)
    return {resources: [this.#resource]}
  }
  override async close(): Promise<void> {await this.#resource?.close()}
}

export class HostComputerV1 extends HostComputerComponent {
  static override readonly package: ComponentPackage = componentDescriptor(new URL("./host-computer/v1/package.yaml", import.meta.url))
}
