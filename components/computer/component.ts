import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {Workspace} from '../../adapters/workspace/workspace.ts'
import type {SecretVault} from '../../adapters/secrets/vault.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {Computer} from './computer.ts'
import {Processes} from './processes.ts'
import {DockerSandbox, type SandboxConfiguration} from './sandbox.ts'
import {processTools, commandPort} from './tools.ts'
import {fileTools} from '../../adapters/workspace/files.ts'
import {directoryTools} from '../../adapters/workspace/directories.ts'
import type {BindingContext, BoundComponent} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {isObject} from '../../utils/object.ts'

export const computerNames = ['exec', 'write_stdin', 'create_directory', 'delete_path', 'list_directory', 'read_text_file', 'read_media_file', 'write_file', 'edit_file', 'import_directory', 'export_directory']

export type ComputerConfiguration = Readonly<{environment: Readonly<Record<string, string>>; owners: string;
  sandbox?: SandboxConfiguration; dockerEnvironment?: Readonly<Record<string, string>>}>

export class ComputerComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'computer', revision: '1', dependencies: [], capabilities: computerNames}
  readonly #workspace: Workspace | undefined
  readonly #secrets: SecretVault | undefined
  readonly #clock: Clock
  readonly #configuration: ComputerConfiguration | undefined
  #computer: Computer | undefined
  #commands: Processes | undefined
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = installation.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('Computer has no mutable installation settings; execution constraints belong to the host')
    this.#workspace = host.workspace; this.#secrets = host.secrets; this.#clock = host.clock
    this.#configuration = host.state ? {environment: host.environment, owners: host.state + '.processes',
      ...(host.sandbox ? {sandbox: host.sandbox} : {}), ...(host.dockerEnvironment ? {dockerEnvironment: host.dockerEnvironment} : {})} : undefined
  }
  get driver(): Computer | undefined {return this.#computer}
  async start(): Promise<ComponentContribution> {
    const workspace = this.#workspace, secrets = this.#secrets, configuration = this.#configuration
    if (!configuration) return {bindings: []}
    const sandbox = configuration.sandbox && workspace ? await DockerSandbox.open(configuration.sandbox, workspace.root,
      configuration.dockerEnvironment ?? configuration.environment) : undefined
    this.#computer = new Computer(configuration.environment, this.#clock, secrets, sandbox, configuration.owners)
    this.#commands = workspace ? new Processes(workspace, configuration.environment, this.#clock, this.#computer) : undefined
    const commands = this.#commands
    return {bindings: [...(commands ? processTools(commands).map(tool => ({id: tool.definition.name, version: commands.version, tool,
      ...(tool.definition.name === 'exec' ? {port: commandPort} : {})})) : []),
      ...(workspace ? fileTools(workspace).map(tool => ({id: tool.definition.name, version: workspace.version, tool})) : [])], bind: this.bind.bind(this)}
  }
  bind({content}: BindingContext): {value: BoundComponent} {
    return {value: {bindings: this.#workspace ? directoryTools(this.#workspace, content) : []}}
  }
  override async close(): Promise<void> {await this.#commands?.close()}
}
