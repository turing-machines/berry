import {componentDescriptor} from "../descriptor.ts"
import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {SandboxConfiguration} from './contract.ts'
import {DockerSandboxResource} from './resource.ts'

export class DockerSandboxComponent extends Component<ComponentContribution> {
  static readonly package = componentDescriptor(new URL("./package.yaml", import.meta.url))

  readonly resource: DockerSandboxResource
  constructor(host: Pick<ComponentHost, 'environment' | 'dockerEnvironment' | 'sandbox'> & {workspace?: {root: string}}, installation: ComponentRecord) {
    super(installation.id)
    if (!host.workspace) throw new Error('Docker sandbox requires a local workspace')
    this.resource = new DockerSandboxResource(installation.id, installation.selection?.configuration as SandboxConfiguration,
      {workspace: host.workspace.root, environment: host.dockerEnvironment ?? host.environment,
        ...(host.sandbox?.workspaceMB === undefined ? {} : {workspaceMB: host.sandbox.workspaceMB})})
  }
  async start(): Promise<ComponentContribution> {
    await this.resource.open()
    return {bindings: [], resources: [this.resource]}
  }
}
