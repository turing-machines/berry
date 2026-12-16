import {resolve} from 'node:path'
import {homedir} from 'node:os'
import type {Clock} from '../../runtime/time/clock.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import type {Process} from '../process/process.ts'
import type {Launch, OwnedLaunch, ProcessHandle, Environment} from '../process/contract.ts'
import {environmentLaunch, inheritedEnvironment, launchProcess, runtimeName} from './launch.ts'
import {resolveEnvironment, type RuntimeEnvironment} from '../secrets/environment.ts'
import {DockerSandboxResource} from '../sandbox/resource.ts'
import type {RemoteSandbox} from './sandbox.ts'
import {ProcessOwners} from './process-owners.ts'
import {Refusal} from '../refusal.ts'
import {Workspace, WorkspaceBoundary} from '../workspace/workspace.ts'
import {computerWorkspaceInterface, type ComputerWorkspace} from './workspace.ts'
import {portForwardingInterface, type PortForwarding} from './forwarded-port.ts'
import {applicationSocket} from './application-socket.ts'
import {Computer} from './computer.ts'
import type {ResourceInterface} from '../resource.ts'
import type {Logger} from '../../utils/log.ts'

type ProcessSecrets = NonNullable<Parameters<typeof resolveEnvironment<Value>>[0]> & {readonly version: string}

const entries = (environment: Readonly<Record<string, string>>): Environment => Object.entries(environment).map(([name, value]) => ({name, value}))

// One host launch boundary shared by finite commands and owned services.
// Resource custody is configured by the host, never inferred from a caller ID.
// A hosted runtime supplies a remote sandbox: tools, files and credential
// custody stay here while every program runs in that sandbox.
export class LocalComputerResource extends Computer {
  readonly version: string
  readonly #forwarding: PortForwarding | undefined
  override get forwarding() {return this.#forwarding}
  override get workspaceAccess() {return this.#workspace && this}
  readonly filesystem = Object.freeze({platform: process.platform, home: homedir(),
    ...process.platform === 'linux' && process.env.WSL_DISTRO_NAME ? {authority: 'wsl.localhost/' + process.env.WSL_DISTRO_NAME} : {}})
  readonly #workspace: Workspace | undefined
  readonly #interfaces: readonly ResourceInterface[]
  readonly #environment: Readonly<Record<string, string>>
  readonly #runtimeEnvironment: RuntimeEnvironment | undefined
  readonly #secrets: ProcessSecrets | undefined
  readonly #sandbox: DockerSandboxResource | undefined
  readonly #remote: RemoteSandbox | undefined
  readonly sandboxed: boolean
  readonly #owners: ProcessOwners | undefined
  readonly #runtime: string
  constructor(pkg: string, environment: Readonly<Record<string, string>>, clock: Clock, secrets?: ProcessSecrets, sandbox?: DockerSandboxResource, directory?: string, workspace?: Workspace, placement?: RemoteSandbox | 'guest', log?: Logger, runtimeEnvironment?: RuntimeEnvironment) {
    const remote = placement === 'guest' ? undefined : placement
    super({package: pkg, id: 'computer', identity: ProcessOwners.identity(pkg, secrets?.version, sandbox?.version ?? remote?.version, directory, workspace?.version)}, clock)
    this.sandboxed = !!(sandbox || placement)
    this.version = ProcessOwners.bindingVersion(this.identity)
    if (remote && (sandbox || directory)) throw new Refusal('A remote sandbox owns process execution, durable owners and roots by itself')
    this.#environment = Object.freeze({...environment})
    this.#runtimeEnvironment = runtimeEnvironment
    this.#secrets = secrets
    this.#sandbox = sandbox
    this.#remote = remote
    // Loopback belongs to this Computer's network, not necessarily this host.
    // A network-disabled per-process sandbox supplies no forwarding capability.
    this.#forwarding = sandbox ? undefined : Object.freeze({
      forwardPort: (port: number, signal: AbortSignal) => this.#port('forwardPort', port, signal),
      reversePort: (port: number, signal: AbortSignal) => this.#port('reversePort', port, signal),
    })
    this.#runtime = this.sandboxed ? 'node' : runtimeName(environment)
    if (directory) this.#owners = new ProcessOwners(directory, {version: this.version, package: pkg, directory: resolve(directory), environment: this.#environment, ...(workspace ? {workspace: workspace.version} : {}),
      ...(secrets ? {secretNamespace: secrets.version} : {}), ...(placement === 'guest' && {guest: true})}, clock, log)
    this.#workspace = workspace
    this.#interfaces = Object.freeze([
      Object.freeze({name: 'berry.process', version: 1}),
      Object.freeze({name: 'berry.process.environment', version: 1}),
      Object.freeze({name: 'berry.process.ordered-output', version: 1}),
      ...(directory || remote ? [Object.freeze({name: 'berry.durable-local-process', version: 1})] : []),
      ...(this.#forwarding ? [portForwardingInterface] : []),
      ...(workspace ? [Workspace.interface, computerWorkspaceInterface] : [])])
  }
  get interfaces(): readonly ResourceInterface[] {return this.#interfaces}
  async close(): Promise<void> {
    this.#owners?.close()
    await this.closeCommands()
    await this.#remote?.close()
  }

  override get applicationEndpoint() {return this.#sandbox ? undefined : this.#endpoint}
  async #endpoint(id: string, signal: AbortSignal) {
    this.requireOpen()
    signal.throwIfAborted()
    if (!this.#remote) return {socketPath: applicationSocket(id)}
    const forward = await this.#remote.forwardApplication(id, signal)
    return {host: '127.0.0.1', port: forward.port, close: forward.close}
  }

  async #port(direction: 'forwardPort' | 'reversePort', port: number, signal: AbortSignal) {
    this.requireOpen(); signal.throwIfAborted()
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Refusal('Invalid Computer port')
    return this.#remote ? this.#remote[direction](port, signal) : {port, close: async () => {}}
  }

  async directory(path: string): Promise<string> {
    this.requireOpen()
    if (!this.#workspace) throw new Refusal('This computer has no supplied workspace directory policy; no process was launched')
    const directory = await this.#workspace.directory(path)
    this.requireOpen()
    return directory
  }

  async workspace(path: string, signal: AbortSignal, scope?: string): Promise<ComputerWorkspace> {
    this.requireOpen(); signal.throwIfAborted()
    if (!this.#workspace) throw new Refusal('This computer has no supplied workspace')
    const base = scope === undefined ? this.#workspace : await this.#workspace.namespace(scope, signal)
    let workspace: Workspace
    try {workspace = await base.select(path)}
    catch (error) {
      if (scope !== undefined || this.sandboxed || !(error instanceof WorkspaceBoundary)) throw error
      // Supplied volumes own identities within their boundary. Native access
      // outside that boundary belongs to the host filesystem instead.
      workspace = new Workspace(resolve(this.#workspace.root, path))
    }
    await workspace.directory('.')
    signal.throwIfAborted()
    return Object.freeze({root: workspace.root, version: workspace.version,
      directory: async (path: string) => {this.requireOpen(); return workspace.directory(path)},
      list: async (path: string, limit: number, signal: AbortSignal, offset?: number) => {this.requireOpen(); return workspace.list(path, limit, signal, offset)},
      file: (path: string, signal: AbortSignal) => {this.requireOpen(); return workspace.file(path, signal)},
      changes: (signal: AbortSignal, recursive: boolean) => {this.requireOpen(); return workspace.changes(signal, recursive)},
      restoreFile: async (path: string, source: AsyncIterable<Uint8Array>, expected: Readonly<{bytes: number; sha256: string}>, signal: AbortSignal, version?: string) => {
        this.requireOpen(); signal.throwIfAborted()
        return workspace.restoreFile(path, source, expected, signal, version)
      },
      move: async (source: string, path: string, signal: AbortSignal) => {this.requireOpen(); await workspace.move(source, path, signal)},
      copy: async (source: string, path: string, signal: AbortSignal) => {this.requireOpen(); await workspace.copy(source, path, signal)},
      readText: async (path: string, line: number, limit: number | undefined, maxBytes: number, signal: AbortSignal) => {
        this.requireOpen()
        const read = await workspace.lines(path, line, limit, maxBytes, signal)
        signal.throwIfAborted(); this.requireOpen(); return read
      },
      writeText: async (path: string, content: string, version: string | undefined, signal: AbortSignal) => {
        this.requireOpen()
        if (typeof content !== 'string') throw new Refusal('Workspace text writes require text')
        return workspace.write(path, content, version, signal)
      },
    })
  }

  async #resolve(launch: Launch, added: Environment, source: Value | undefined, signal = AbortSignal.timeout(30000)) {
    const inherit = launch.inheritEnvironment
    const values = inherit?.length === 0 ? undefined : await this.#runtimeEnvironment?.(signal)
    return resolveEnvironment(this.#secrets, added, 'process', source, values && inheritedEnvironment(this.platform, values, inherit))
  }

  get platform() {return this.sandboxed ? 'linux' : process.platform}
  get runtime() {return this.#runtime}
  get durable() {return this.#owners !== undefined || this.#remote !== undefined}
  get description() {return this.#sandbox?.description ?? this.#remote?.description ?? (this.sandboxed ? 'Execution uses the selected Linux sandbox.' : 'Execution uses the host account and is not an OS sandbox.')}
  async own(id: string, launch: OwnedLaunch, added: Environment = [], signal?: AbortSignal, cleanup?: string, source?: Value, redactions: readonly string[] = []): Promise<ProcessHandle> {
    const remote = this.#remote
    if (!remote && !this.#owners) return this.start(launch, added, undefined, signal, source, {redactions})
    this.requireOpen()
    launch = environmentLaunch(launch, this.platform)
    added = capture(added, Number.MAX_SAFE_INTEGER) as Environment
    source = source === undefined ? undefined : capture(source, Number.MAX_SAFE_INTEGER)
    let resolved: Awaited<ReturnType<typeof resolveEnvironment>>
    try {resolved = await this.#resolve(launch, added, source, signal)}
    catch (error) {throw new Refusal(error instanceof Error ? error.message : 'Environment resolution refused')}
    const sandbox = this.#sandbox && await this.#sandbox.ownerConfiguration(signal)
    signal?.throwIfAborted()
    this.requireOpen()
    const environment = entries(resolved.environment), values = [...resolved.values, ...redactions]
    return remote ? remote.own(id, launch, environment, values, signal, cleanup)
      : this.#owners!.start(id, launch, environment, values, signal, cleanup, sandbox)
  }
  get localProcessOwners() {return !!this.#owners}
  async attach(id: string, matchesVersion?: (version: string) => boolean): Promise<ProcessHandle> {
    this.requireOpen()
    const remote = this.#remote
    // Each attachment owns its cursor and cancellation. Sharing a handle here
    // lets a temporary lookup cancel the original command’s completion promise.
    if (remote) return remote.attach(id)
    if (!this.#owners) throw new Error('Durable process ownership is not configured')
    return this.#owners.attach(id, matchesVersion)
  }
  async inspect(id: string): Promise<Awaited<ReturnType<ProcessOwners['inspect']>> | undefined> {
    if (this.#remote) return this.#remote.inspect(id)
    if (!this.#owners) return undefined
    return this.#owners.inspect(id)
  }
  async termination(id: string): Promise<Awaited<ReturnType<ProcessOwners['termination']>> | undefined> {
    if (this.#remote) return this.#remote.termination(id)
    if (!this.#owners || this.#sandbox) return
    return this.#owners.termination(id)
  }
  async start(launch: Launch, added: Environment = [], emit?: ConstructorParameters<typeof Process>[3], signal?: AbortSignal, source?: Value,
    local: {redactions?: readonly string[]} = {}): Promise<ProcessHandle> {
    this.requireOpen()
    signal?.throwIfAborted()
    launch = environmentLaunch(launch, this.platform)
    added = capture(added, Number.MAX_SAFE_INTEGER) as Environment
    source = source === undefined ? undefined : capture(source, Number.MAX_SAFE_INTEGER)
    const check = () => {signal?.throwIfAborted(); this.requireOpen()}
    let resolved: Awaited<ReturnType<typeof resolveEnvironment>>
    try {resolved = await this.#resolve(launch, added, source, signal)}
    catch (error) {throw new Refusal(error instanceof Error ? error.message : 'Environment resolution refused')}
    check()
    const values = [...resolved.values, ...local.redactions ?? []]
    if (this.#remote) return this.#remote.start(launch, entries(resolved.environment), values, emit, signal)
    return launchProcess(launch, this.platform, this.#environment, this.clock, resolved.environment, values, check, this.#sandbox, emit)
  }
}
