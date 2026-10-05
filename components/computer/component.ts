import {ComputerComponent} from './contract.ts'
import {ProcessServiceDriver} from './service.ts'
import type {ComponentContribution, BindingContext} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {Component} from '../../machine/component.ts'
import {LocalComputerResource} from './resource.ts'
import {DockerSandboxComponent} from '../sandbox/component.ts'
import {isObject} from '../../utils/object.ts'
import {address} from '../../machine/memory/value.ts'

export const computerNames = ['exec', 'write_stdin', 'create_directory', 'delete_path', 'list_directory', 'read_text_file', 'read_media_file', 'write_file', 'edit_file', 'import_directory', 'export_directory']

export class LocalComputerComponent extends ComputerComponent {
  static readonly package = {secretUses: ['process'], id: 'computer', revision: '2', optionalDependencies: ['docker-process-sandbox-v1'],
    presentation: {name: 'Berry Local Computer', description: 'Local command execution, persistent terminals and workspace access.', publisher: 'Berry', version: '2', family: 'computer'}, dependencies: [], capabilities: computerNames}
  readonly resource: LocalComputerResource | undefined
  readonly #host: ComponentHost
  constructor(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>> = new Map()) {
    super(installation.id, [...dependencies.values()])
    const sandbox = dependencies.get('docker-process-sandbox-v1')
    if (sandbox && !(sandbox instanceof DockerSandboxComponent)) throw new Error('Local Computer requires the Docker durable-owner sandbox contract; remote providers supply their own Computer/service driver')
    const boundary = (sandbox as DockerSandboxComponent | undefined)?.resource
    if (host.sandbox && (!boundary || address(boundary.configuration) !== address({memoryMB: 512, cpus: 1, pids: 64, temporaryMB: 64, fileMB: 64, processes: 4, ...host.sandbox})))
      throw new Error('Local Computer must retain the sandbox constraints required by its host')
    const configuration = installation.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('Computer has no mutable installation settings; execution constraints belong to the host')
    this.#host = host
    this.resource = host.state ? new LocalComputerResource(installation.id, host.environment, host.clock, host.secrets, boundary, host.state + '.processes', host.workspace) : undefined
  }
  async start(): Promise<ComponentContribution> {
    const resource = this.resource, {workspace, access, clock, permissions} = this.#host
    if (!resource) return {bindings: []}
    return {resources: [resource], environment: workspace ? {'host.platform': resource.platform, 'host.runtime': resource.runtime, 'composition.workspace': workspace.root} : {},
      drivers: workspace && access ? [new ProcessServiceDriver(access.content, clock, workspace, resource, permissions)] : [],
      bindings: resource.bindings, bind: ({content}: BindingContext) => ({value: resource.bind(content)})}
  }
  override async close(): Promise<void> {await this.resource?.close()}
}
