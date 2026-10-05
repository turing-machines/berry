import {DockerClient} from '../../adapters/docker/client.ts'
import {randomUUID} from 'node:crypto'
import {isAbsolute, relative, resolve, sep} from 'node:path'
import {realpathSync} from 'node:fs'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {address} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'
import {WorkspaceDisk} from '../../adapters/workspace/disk.ts'
import type {Launch} from '../../machine/computer.ts'
import {Resource, type ResourceInterface} from '../../machine/resource.ts'

import {SandboxUncertain, type SandboxConfiguration} from './contract.ts'

const interfaces = Object.freeze([Object.freeze({name: 'berry.local-process-sandbox', version: 1})])

type Configuration = Required<Omit<SandboxConfiguration, 'workspaceMB'>> & Pick<SandboxConfiguration, 'workspaceMB'>

// A configured Linux-container boundary. The one Workspace is bind mounted;
// no copied workspace, secondary file API, daemon socket or host home is exposed.
export class DockerSandboxResource extends Resource {
  readonly #component: string
  get component(): string {return this.#component}
  get id(): string {return 'sandbox'}
  get interfaces(): readonly ResourceInterface[] {return interfaces}

  readonly version: string
  readonly configuration: Configuration
  readonly #workspace: string
  readonly #environment: Readonly<Record<string, string>>
  readonly #disk: WorkspaceDisk | undefined
  readonly #docker: DockerClient
  #active = 0
  #inherited = 0

  constructor(component: string, input: SandboxConfiguration, scope: {workspace: string; environment: Readonly<Record<string, string>>; workspaceMB?: number}) {
    if (!isObject(input) || Object.keys(input).some(key => !['image', 'memoryMB', 'cpus', 'pids', 'temporaryMB', 'fileMB', 'processes', 'workspaceMB'].includes(key))
      || typeof input.image !== 'string' || !/^(?:sha256:|[^\s@]+@sha256:)[a-f0-9]{64}$/.test(input.image)) throw new Error('Sandbox requires a local immutable image ID or repository@sha256 digest')
    const configuration = {memoryMB: 512, cpus: 1, pids: 64, temporaryMB: 64, fileMB: 64, processes: 4, ...input}
    for (const key of ['memoryMB', 'pids', 'temporaryMB', 'fileMB', 'processes'] as const)
      if (!Number.isSafeInteger(configuration[key]) || configuration[key] < 1 || configuration[key] > (key === 'processes' ? 8 : 65536)) throw new Error('Invalid sandbox resource allowance: ' + key)
    if (!Number.isFinite(configuration.cpus) || configuration.cpus < 0.1 || configuration.cpus > 8) throw new Error('Sandbox cpus must be from 0.1 through 8')
    if (configuration.workspaceMB !== undefined && configuration.workspaceMB !== scope.workspaceMB)
      throw new Error('Sandbox workspace limit must match the host filesystem boundary')
    const workspace = realpathSync(scope.workspace), environment = Object.freeze({...scope.environment})
    super(address({component, configuration, workspace, environment}))
    if (!component.trim()) throw new Error('Sandbox resource requires its supplying component')
    this.#component = component
    this.configuration = Object.freeze(configuration)
    this.#workspace = workspace
    this.#environment = environment
    this.#docker = new DockerClient(this.#environment)
    this.#disk = configuration.workspaceMB === undefined ? undefined : new WorkspaceDisk(this.#workspace, configuration.workspaceMB)
    this.version = address({implementation: 'docker-sandbox-v2', resource: this.identity})
  }

  async open(): Promise<this> {
    await this.#docker.local()
    const system = JSON.parse(await this.#docker.run(['info', '--format', '{{json .}}'])) as {OSType?: string; MemoryLimit?: boolean; PidsLimit?: boolean; CpuCfsQuota?: boolean}
    if (system.OSType !== 'linux' || !system.MemoryLimit || !system.PidsLimit || !system.CpuCfsQuota) throw new Error('Sandbox requires a Linux Docker engine with memory, PID and CPU quota enforcement')
    const image = JSON.parse(await this.#docker.run(['image', 'inspect', this.configuration.image, '--format', '{{json .}}'])) as {Id?: string; Os?: string}
    if (image.Os !== 'linux' || typeof image.Id !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(image.Id)) throw new Error('Sandbox image must be an installed Linux image')
    return this
  }

  get description(): string {
    const c = this.configuration
    return `Execution uses a Linux Docker sandbox at /workspace, image ${c.image}, network disabled, read-only image, ${c.memoryMB} MiB RAM without swap, ${c.cpus} CPUs, ${c.pids} PIDs, ${c.temporaryMB} MiB temporary filesystem and ${c.fileMB} MiB per-file limit. At most ${c.processes} processes run concurrently. Workspace is the same mounted host directory; ${this.#disk ? `its aggregate allocated storage is bounded by ${c.workspaceMB} MiB, including filesystem overhead. list_directory reports disk capacity and availability` : 'its aggregate disk usage is not capped'}. Absolute workspace arguments are translated; paths embedded in code are not. HTTP ports are not published.`
  }

  get ownerConfiguration() {return {component: this.component, configuration: this.configuration, workspace: this.#workspace, environment: this.#environment}}
  inherit(count: number) {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid inherited sandbox reservation count')
    this.#inherited = count
  }
  reserve(): () => void {
    if (this.#active + this.#inherited >= this.configuration.processes) throw new Refusal('Sandbox process capacity reached; inspect existing commands and services before starting more')
    this.#active++
    let held = true
    return () => {if (held) {held = false; this.#active--}}
  }

  async prepare(launch: Launch, environment: Readonly<Record<string, string>>) {
    this.#disk?.observe()
    if (this.#active + this.#inherited >= this.configuration.processes) throw new Refusal('Sandbox process capacity reached; inspect existing commands and services before starting more')
    const cwd = this.#path(launch.cwd, this.#workspace, '/workspace')
    if (cwd === undefined) throw new Refusal('Sandbox cwd must be inside the configured workspace')
    const name = 'berry-process-' + randomUUID(), c = this.configuration
    const mount = (source: string, target: string, readonly = false) => {
      if (/[\r\n,]/.test(source)) throw new Refusal('Sandbox mount paths must not contain commas or line breaks')
      return `type=bind,source=${source},target=${target},bind-propagation=rprivate,bind-recursive=disabled${readonly ? ',readonly' : ''}`
    }
    const args = ['create', '--pull=never', '-i', '--init', '--name', name, '--network=none', '--read-only',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory', c.memoryMB + 'm', '--memory-swap', c.memoryMB + 'm',
      '--cpus', String(c.cpus), '--pids-limit', String(c.pids), '--ulimit', `fsize=${c.fileMB * 1048576}:${c.fileMB * 1048576}`,
      '--tmpfs', `/tmp:rw,nosuid,nodev,size=${c.temporaryMB}m`, '--shm-size', '1m',
      '--mount', mount(this.#workspace, '/workspace'), '--workdir', cwd,
      '--user', process.platform === 'win32' ? '1000:1000' : `${process.getuid!()}:${process.getgid!()}`]
    if (launch.program) args.push('--mount', mount(realpathSync(launch.program), '/program', true))
    if (launch.terminal) args.push('--tty')
    // Caller environment must never configure the Docker client itself (PATH,
    // DOCKER_HOST, loader variables, etc.). A private file supplies only the
    // container environment without exposing values in process arguments.
    for (const value of Object.values(environment)) if (/[\r\n\0]/.test(value)) throw new Refusal('Sandbox environment values must be single-line strings')
    const translate = (value: string) => value === process.execPath ? 'node'
      : this.#path(value, this.#workspace, '/workspace')
        ?? (launch.program ? this.#path(value, launch.program, '/program') : undefined) ?? value
    const command = translate(launch.command)
    this.#active++
    let directory: string | undefined, container: string | undefined, dispatched = false
    try {
      directory = await mkdtemp(join(tmpdir(), 'berry-container-'))
      await writeFile(join(directory, 'environment'), Object.entries(environment).map(([key, value]) => `${key}=${value}`).join('\n'), {mode: 0o600, flag: 'wx'})
      args.push('--env-file', join(directory, 'environment'), '--entrypoint', command, c.image, ...(launch.args ?? []).map(translate))
      // Only an acknowledged daemon ID can become an execution/cleanup handle.
      // A generated name is a diagnostic locator, never replacement authority.
      dispatched = true
      const created = (await this.#docker.run(args)).trim()
      if (!/^[a-f0-9]{64}$/.test(created)) throw new Error('Container creation returned no exact identity')
      container = created
      await rm(directory, {recursive: true, force: true})
    } catch (error) {
      try {
        if (!container && dispatched) throw new SandboxUncertain('Sandbox creation has no acknowledged container identity; capacity remains reserved', {cause: error})
        if (container) {
          try {await this.#docker.remove(container)}
          catch (cleanup) {throw new SandboxUncertain('Sandbox container cleanup is unconfirmed; capacity remains reserved', {cause: new AggregateError([error, cleanup])})}
        }
        this.#active--
        throw error
      } finally {
        if (directory) {
          try {await rm(directory, {recursive: true, force: true})}
          catch (cleanup) {throw new SandboxUncertain('Sandbox startup cleanup is unconfirmed', {cause: new AggregateError([error, cleanup])})}
        }
      }
    }
    const owned = container!
    let closing: Promise<void> | undefined
    return {launch: {...launch, command: 'docker', args: ['start', '--attach', '--interactive', owned]}, environment: this.#environment,
      close: () => closing ??= (async () => {
        // Cleanup is one owned operation. An uncertain result stays uncertain
        // for later callers and cannot release capacity for another process.
        try {await this.#docker.remove(owned)}
        catch (error) {throw new SandboxUncertain('Sandbox container cleanup is unconfirmed; capacity remains reserved', {cause: error})}
        this.#active--
      })()}
  }

  #path(value: string, root: string, target: string): string | undefined {
    if (!isAbsolute(value)) return undefined
    const rel = relative(resolve(root), resolve(value))
    return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) ? undefined : target + (rel ? '/' + rel.split(sep).join('/') : '')
  }
}
