import {DockerClient, dockerSelection} from '../docker/client.ts'
import {randomUUID} from 'node:crypto'
import {isAbsolute, relative, resolve, sep} from 'node:path'
import {realpathSync} from 'node:fs'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Resource} from '../resource.ts'
import {Content} from '../../runtime/memory/content.ts'
import {Refusal} from '../refusal.ts'
import {WorkspaceDisk} from '../workspace/disk.ts'
import type {Launch} from '../process/contract.ts'

import {SandboxUncertain, sandboxConfiguration, type SandboxConfiguration} from './contract.ts'

const interfaces = Object.freeze([Object.freeze({name: 'berry.local-process-sandbox', version: 1})])

// A configured Linux-container boundary. The one Workspace is bind mounted;
// no copied workspace, secondary file API, daemon socket or host home is exposed.
export class DockerSandboxResource extends Resource {
  readonly interfaces = interfaces

  readonly version: string
  readonly configuration: ReturnType<typeof sandboxConfiguration>
  readonly #workspace: string
  readonly #environment: Readonly<Record<string, string>>
  readonly #disk: WorkspaceDisk | undefined
  readonly #docker: DockerClient

  constructor(pkg: string, input: SandboxConfiguration, scope: {workspace: string; environment: Readonly<Record<string, string>>; workspaceMB?: number; endpoint?: string}) {
    const configuration = sandboxConfiguration(input)
    if (configuration.workspaceMB !== undefined && configuration.workspaceMB !== scope.workspaceMB)
      throw new Error('Sandbox workspace limit must match the host filesystem boundary')
    const workspace = realpathSync(scope.workspace), environment = Object.freeze({...scope.environment})
    super({package: pkg, id: 'sandbox', identity: new Content({component: pkg, configuration, workspace, docker: dockerSelection(environment)}, Number.MAX_SAFE_INTEGER).ref})
    this.configuration = configuration
    this.#workspace = workspace
    this.#environment = environment
    this.#docker = new DockerClient(this.#environment, scope.endpoint)
    this.#disk = configuration.workspaceMB === undefined ? undefined : new WorkspaceDisk(this.#workspace, configuration.workspaceMB)
    this.version = new Content({implementation: 'docker-sandbox-v1', resource: this.identity}, Number.MAX_SAFE_INTEGER).ref
    Object.freeze(this)
  }

  async open(signal?: AbortSignal): Promise<this> {
    const system = JSON.parse(await this.#docker.run(['info', '--format', '{{json .}}'], signal)) as {OSType?: string; MemoryLimit?: boolean; PidsLimit?: boolean; CpuCfsQuota?: boolean}
    if (system.OSType !== 'linux' || !system.MemoryLimit || !system.PidsLimit || !system.CpuCfsQuota) throw new Error('Sandbox requires a Linux Docker engine with memory, PID and CPU quota enforcement')
    const image = JSON.parse(await this.#docker.run(['image', 'inspect', this.configuration.image, '--format', '{{json .}}'], signal)) as {Id?: string; Os?: string}
    if (image.Os !== 'linux' || typeof image.Id !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(image.Id)) throw new Error('Sandbox image must be an installed Linux image')
    return this
  }

  get description(): string {
    const c = this.configuration
    return `Execution uses a Linux Docker sandbox at /workspace, image ${c.image}, network disabled, read-only image, ${c.memoryMB} MiB RAM without swap, ${c.cpus} CPUs, ${c.pids} PIDs, ${c.temporaryMB} MiB temporary filesystem and ${c.fileMB} MiB per-file limit. Workspace is the same mounted host directory; ${this.#disk ? `its aggregate allocated storage is bounded by ${c.workspaceMB} MiB, including filesystem overhead. computer.list_directory reports disk capacity and availability` : 'its aggregate disk usage is not capped'}. Absolute workspace arguments are translated; paths embedded in code are not. HTTP ports are not published.`
  }

  async ownerConfiguration(signal?: AbortSignal) {
    await this.#docker.local(signal)
    return {package: this.package, configuration: this.configuration, workspace: this.#workspace, environment: this.#environment, endpoint: this.#docker.endpoint}
  }
  async prepare(launch: Launch, environment: Readonly<Record<string, string>>, mountWorkspace = true) {
    if (mountWorkspace) this.#disk?.observe()
    const cwd = mountWorkspace ? this.#path(launch.cwd, this.#workspace, '/workspace') : '/tmp'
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
      '--workdir', cwd,
      '--user', process.platform === 'win32' ? '1000:1000' : `${process.getuid!()}:${process.getgid!()}`]
    if (mountWorkspace) args.push('--mount', mount(this.#workspace, '/workspace'))
    if (launch.program) args.push('--mount', mount(realpathSync(launch.program), '/program', true))
    if (launch.terminal) args.push('--tty')
    // Caller environment must never configure the Docker client itself (PATH,
    // DOCKER_HOST, loader variables, etc.). A private file supplies only the
    // container environment without exposing values in process arguments.
    const lines: string[] = [], restore: string[] = []
    for (const [key, value] of Object.entries(environment)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || value.includes('\0')) throw new Refusal('Invalid sandbox process environment')
      if (/[\r\n]/.test(value)) {
        // Docker env files use one physical line per value. The guest shell
        // decodes escapes before exec. The dot preserves trailing newlines.
        lines.push(key + '=' + value.replaceAll('\\', '\\\\').replaceAll('\r', '\\015').replaceAll('\n', '\\012'))
        restore.push(key + '=$(printf "%b." "$' + key + '")', 'export ' + key + '="${' + key + '%.}"')
      } else lines.push(key + '=' + value)
    }
    const translate = (value: string) => value === process.execPath ? 'node'
      : this.#path(value, this.#workspace, '/workspace')
        ?? (launch.program ? this.#path(value, launch.program, '/program') : undefined) ?? value
    const command = translate(launch.command)
    let directory: string | undefined, container: string | undefined, dispatched = false
    try {
      directory = await mkdtemp(join(tmpdir(), 'berry-container-'))
      await writeFile(join(directory, 'environment'), lines.join('\n'), {mode: 0o600, flag: 'wx'})
      args.push('--env-file', join(directory, 'environment'), '--entrypoint')
      if (restore.length) args.push('/bin/sh', c.image, '-ec', [...restore, 'exec "$@"'].join('\n'), 'berry', command)
      else args.push(command, c.image)
      args.push(...(launch.args ?? []).map(translate))
      // Only an acknowledged daemon ID can become an execution/cleanup handle.
      // A generated name is a diagnostic locator, never replacement authority.
      dispatched = true
      const created = (await this.#docker.run(args)).trim()
      if (!/^[a-f0-9]{64}$/.test(created)) throw new Error('Container creation returned no exact identity')
      container = created
      await rm(directory, {recursive: true, force: true})
    } catch (error) {
      try {
        if (!container && dispatched) throw new SandboxUncertain('Sandbox creation has no acknowledged container identity', {cause: error})
        if (container) {
          try {await this.#docker.remove(container)}
          catch (cleanup) {throw new SandboxUncertain('Sandbox container cleanup is unconfirmed', {cause: new AggregateError([error, cleanup])})}
        }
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
    return {launch: {...launch, command: 'docker', args: ['start', '--attach', '--interactive', owned]}, environment: this.#docker.launchEnvironment,
      close: () => closing ??= (async () => {
        // Concurrent closers observe the same acknowledged removal or the same uncertainty.
        try {await this.#docker.remove(owned)}
        catch (error) {throw new SandboxUncertain('Sandbox container cleanup is unconfirmed', {cause: error})}
      })()}
  }

  #path(value: string, root: string, target: string): string | undefined {
    if (!isAbsolute(value)) return undefined
    const rel = relative(resolve(root), resolve(value))
    return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) ? undefined : target + (rel ? '/' + rel.split(sep).join('/') : '')
  }
}
