import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {SandboxConfiguration} from './contract.ts'
import {DockerSandboxResource} from './resource.ts'

export class DockerSandboxComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'docker-sandbox', revision: '1', dependencies: [], capabilities: [], contracts: ['docker-process-sandbox-v1'],
    presentation: {name: 'Berry Docker Sandbox', description: 'Local Linux container isolation for Berry Local Computer. Requires an installed immutable image.', publisher: 'Berry', version: '1', family: 'sandbox'},
    configuration: {type: 'object' as const, properties: {
      image: {type: 'string' as const, description: 'Installed sha256 image ID or repository@sha256 digest. Acquisition does not pull images automatically.'},
      memoryMB: {type: 'integer' as const, minimum: 1, maximum: 65536}, cpus: {type: 'number' as const, minimum: 0.1, maximum: 8},
      pids: {type: 'integer' as const, minimum: 1, maximum: 65536}, temporaryMB: {type: 'integer' as const, minimum: 1, maximum: 65536},
      fileMB: {type: 'integer' as const, minimum: 1, maximum: 65536}, processes: {type: 'integer' as const, minimum: 1, maximum: 8},
      workspaceMB: {type: 'integer' as const, minimum: 1, description: 'Requires the host workspace filesystem to have this preconfigured limit.'},
    }, required: ['image'], additionalProperties: false}}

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
