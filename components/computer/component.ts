import {Component, type ComponentContext} from '../../machine/component.ts'
import {ProcessServiceDriver} from './service.ts'
import type {ComponentContribution, BindingContext} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {LocalComputerResource} from './resource.ts'
import {DockerSandboxResource} from '../sandbox/resource.ts'
import {sandboxConfiguration} from '../sandbox/contract.ts'
import {isObject} from '../../utils/object.ts'
import {address, immutable} from '../../machine/memory/value.ts'

export const computerNames = ['exec', 'write_stdin', 'create_directory', 'delete', 'list_directory', 'read_text', 'read_media', 'write_text', 'edit_text', 'retain_directory', 'export_directory', 'inspect_directory'].map(operation => '{id}.' + operation)

export class LocalComputerComponent extends Component<ComponentContribution> {
  static readonly package = {secretUses: ['process'], id: 'computer', revision: '3', optionalDependencies: ['docker-process-sandbox-v1'],
    presentation: {name: 'Berry Local Computer', description: 'Local command execution, persistent terminals and workspace access.', publisher: 'Berry', version: '3', family: 'computer'}, dependencies: [], capabilities: computerNames}
  readonly #host: ComponentHost
  readonly #sandbox: Component<ComponentContribution> | undefined
  readonly #requiredSandbox: ReturnType<typeof sandboxConfiguration> | undefined
  #resource: LocalComputerResource | undefined
  constructor(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>> = new Map()) {
    super(installation.id, [...dependencies.values()])
    this.#sandbox = dependencies.get('docker-process-sandbox-v1')
    this.#requiredSandbox = host.sandbox ? sandboxConfiguration(host.sandbox) : undefined
    const configuration = installation.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('Computer has no mutable installation settings; execution constraints belong to the host')
    this.#host = {...host, environment: immutable(host.environment),
      ...(host.permissions === undefined ? {} : {permissions: immutable(host.permissions)})}
  }
  async start(context: ComponentContext): Promise<ComponentContribution> {
    const {workspace, access, clock, permissions, state, environment, secrets} = this.#host
    let boundary: DockerSandboxResource | undefined
    if (this.#sandbox) {
      const resources = (context.get(this.#sandbox).resources ?? []).filter((resource): resource is DockerSandboxResource => resource instanceof DockerSandboxResource)
      if (resources.length !== 1 || resources[0]!.component !== this.#sandbox.id)
        throw new Error('Docker sandbox dependency must supply exactly one owned sandbox resource: ' + this.#sandbox.id)
      boundary = resources[0]
    }
    if (this.#requiredSandbox && (!boundary || address(boundary.configuration) !== address(this.#requiredSandbox)))
      throw new Error('Local Computer must retain the sandbox constraints required by its host')
    const resource = this.#resource = state ? new LocalComputerResource(this.id, environment, clock, secrets, boundary, state + '.processes', workspace) : undefined
    if (!resource) return {bindings: []}
    return {resources: [resource], environment: workspace ? {'host.platform': resource.platform, 'host.runtime': resource.runtime, 'composition.workspace': workspace.root} : {},
      drivers: workspace && access ? [new ProcessServiceDriver(access.content, clock, workspace, resource, permissions)] : [],
      bindings: resource.bindings, bind: ({content}: BindingContext) => ({value: resource.bind(content)})}
  }
  override async close(): Promise<void> {await this.#resource?.close()}
}
