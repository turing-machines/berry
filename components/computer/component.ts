import {ComputerComponent} from './contract.ts'
import {ProcessServiceDriver} from './service.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {Workspace} from '../../adapters/workspace/workspace.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {Computer} from './computer.ts'
import {Processes} from './processes.ts'
import {DockerSandbox} from '../sandbox/component.ts'
import {processTools, commandPort} from './tools.ts'
import {fileTools} from '../../adapters/workspace/files.ts'
import {directoryTools} from '../../adapters/workspace/directories.ts'
import type {BindingContext, BoundComponent} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {isObject} from '../../utils/object.ts'
import {address} from '../../machine/memory/value.ts'
import type {Component} from '../../machine/component.ts'

export const computerNames = ['exec', 'write_stdin', 'create_directory', 'delete_path', 'list_directory', 'read_text_file', 'read_media_file', 'write_file', 'edit_file', 'import_directory', 'export_directory']

type ComputerConfiguration = Readonly<{environment: Readonly<Record<string, string>>; owners: string}>

export class LocalComputerComponent extends ComputerComponent {
  static readonly package = {secretUses: ['process'], id: 'computer', revision: '2', optionalDependencies: ['docker-process-sandbox-v1'],
    presentation: {name: 'Berry Local Computer', description: 'Local command execution, persistent terminals and workspace access.', publisher: 'Berry', version: '2', family: 'computer'}, dependencies: [], capabilities: computerNames}
  readonly #workspace: Workspace | undefined
  readonly #secrets: SecretResolver | undefined
  readonly #access: BindingContext | undefined
  readonly #permissions: readonly string[] | undefined
  readonly #clock: Clock
  readonly #configuration: ComputerConfiguration | undefined
  #computer: Computer | undefined
  #commands: Processes | undefined
  readonly #sandbox: DockerSandbox | undefined
  constructor(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>> = new Map()) {
    super(installation.id, [...dependencies.values()])
    const sandbox = dependencies.get('docker-process-sandbox-v1')
    if (sandbox && !(sandbox instanceof DockerSandbox)) throw new Error('Local Computer requires the Docker durable-owner sandbox contract; remote providers supply their own Computer/service driver')
    this.#sandbox = sandbox as DockerSandbox | undefined
    if (host.sandbox && (!sandbox || address((sandbox as DockerSandbox).configuration) !== address({memoryMB: 512, cpus: 1, pids: 64, temporaryMB: 64, fileMB: 64, processes: 4, ...host.sandbox})))
      throw new Error('Local Computer must retain the sandbox constraints required by its host')
    const configuration = installation.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('Computer has no mutable installation settings; execution constraints belong to the host')
    this.#access = host.access; this.#permissions = host.permissions
    this.#workspace = host.workspace; this.#secrets = host.secrets; this.#clock = host.clock
    this.#configuration = host.state ? {environment: host.environment, owners: host.state + '.processes'} : undefined
  }
  get processExecutor(): Computer | undefined {return this.#computer}
  async start(): Promise<ComponentContribution> {
    const workspace = this.#workspace, secrets = this.#secrets, configuration = this.#configuration
    if (!configuration) return {bindings: []}
    this.#computer = new Computer(configuration.environment, this.#clock, secrets, this.#sandbox, configuration.owners)
    this.#commands = workspace ? new Processes(workspace, configuration.environment, this.#clock, this.#computer) : undefined
    const commands = this.#commands
    return {environment: workspace ? {'host.platform': this.#computer.platform, 'host.runtime': this.#computer.runtime, 'composition.workspace': workspace.root} : {},
      drivers: workspace && this.#access ? [new ProcessServiceDriver(this.#access.content, this.#clock, workspace, this.#computer, this.#permissions)] : [],
      bindings: [...(commands ? processTools(commands).map(tool => ({id: tool.definition.name, version: commands.version, tool,
      ...(tool.definition.name === 'exec' ? {port: commandPort} : {})})) : []),
      ...(workspace ? fileTools(workspace).map(tool => ({id: tool.definition.name, version: workspace.version, tool})) : [])], bind: this.bind.bind(this)}
  }
  bind({content}: BindingContext): {value: BoundComponent} {
    return {value: {bindings: this.#workspace ? directoryTools(this.#workspace, content) : []}}
  }
  override async close(): Promise<void> {await this.#commands?.close()}
}
