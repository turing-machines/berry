import {realpathSync, createReadStream} from 'node:fs'
import {delimiter, dirname, join, resolve} from 'node:path'
import type {Clock} from '../../machine/control/clock.ts'
import {address, immutable} from '../../machine/memory/value.ts'
import {Process} from './process.ts'
import {ProcessResource, type ProcessExecutor, type Launch, type ProcessHandle} from '../../machine/computer.ts'
import {Pty} from './pty.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {resolveEnvironment, SecretGuard} from '../../adapters/secrets/environment.ts'
import type {Environment} from '../../machine/secrets.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'
import {DockerSandboxResource} from '../sandbox/resource.ts'
import {ProcessOwners} from './owner.ts'
import {Processes} from './processes.ts'
import {processTools, commandPort} from './tools.ts'
import {fileTools} from '../../adapters/workspace/files.ts'
import {directoryTools} from '../../adapters/workspace/directories.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import type {ComputerWorkspace} from './contract.ts'
import type {ComponentContent, BoundComponent} from '../contracts.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {ResourceInterface} from '../../machine/resource.ts'

function resourceIdentity(component: string, environment: Readonly<Record<string, string>>, secrets?: string, sandbox?: string, directory?: string, workspace?: string): string {
  return address({component, environment, secrets: secrets ?? null, sandbox: sandbox ?? null, owners: directory ? resolve(directory) : null, workspace: workspace ?? null})
}
const workspacePolicy = (workspace: string | undefined, projects: readonly string[]) => projects.length ? address({workspace: workspace ?? null, projects}) : workspace

// The name a launched command uses for this host's Node executable. `node` is
// that name whenever the configured PATH resolves it to this very executable,
// which the desktop host arranges; otherwise only the absolute path is true.
// A model that had to copy a 150-character path with a content hash into
// every command once dropped ten of its characters.
function runtimeName(environment: Readonly<Record<string, string>>): string {
  const path = Object.entries(environment).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? ''
  const real = (file: string) => { try { return realpathSync(file) } catch { return undefined } }
  const own = real(process.execPath)
  for (const directory of path.split(delimiter)) {
    const found = directory ? real(join(directory, process.platform === 'win32' ? 'node.exe' : 'node')) : undefined
    if (found !== undefined) return own !== undefined && (process.platform === 'win32' ? found.toLowerCase() === own.toLowerCase() : found === own) ? 'node' : process.execPath
  }
  return process.execPath
}

function environmentLaunch(launch: Launch): Launch {
  launch = immutable(launch)
  if(launch.orderedOutput && launch.terminal)throw new Refusal('Ordered byte output requires pipes; interactive terminals retain screen observations')
  if (launch.inheritEnvironment === undefined) return launch
  const names = launch.inheritEnvironment
  if (names.length > 64 || names.some(name => !/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(name))
    || new Set(names.map(name => process.platform === 'win32' ? name.toUpperCase() : name)).size !== names.length)
    throw new Refusal('Process environment selection requires at most 64 distinct variable names')
  return launch
}

// One host launch boundary shared by finite commands and owned services.
// Resource custody is configured by the host, never inferred from a caller ID.
export class LocalComputerResource extends ProcessResource implements ProcessExecutor {
  readonly commands: Processes | undefined
  readonly #workspace: Workspace | undefined
  readonly #projects: readonly Workspace[]
  readonly #interfaces: readonly ResourceInterface[]
  #closed = false
  readonly #environment: Readonly<Record<string, string>>
  readonly #clock: Clock
  readonly #secrets: SecretResolver | undefined
  readonly #sandbox: DockerSandboxResource | undefined
  readonly #owners: ProcessOwners | undefined
  readonly #owned = new Map<string, Promise<ProcessHandle>>()
  readonly #reservations = new Map<string, () => void>()
  readonly #runtime: string
  constructor(component: string, environment: Readonly<Record<string, string>>, clock: Clock, secrets?: SecretResolver, sandbox?: DockerSandboxResource, directory?: string, workspace?: Workspace, projects: readonly string[] = []) {
    super(component, 'computer', resourceIdentity(component, environment, secrets?.version, sandbox?.version, directory, workspacePolicy(workspace?.version, projects)),
      LocalComputerResource.bindingVersion(component, environment, secrets?.version, sandbox?.version, directory, workspacePolicy(workspace?.version, projects)))
    this.#environment = Object.freeze({...environment})
    this.#clock = clock
    this.#secrets = secrets
    this.#sandbox = sandbox
    this.#runtime = sandbox ? 'node' : runtimeName(environment)
    /* binding identity is shared with the authenticated durable owner */
    if (directory) this.#owners = new ProcessOwners(directory, {version: this.version, component, directory: resolve(directory), environment: this.#environment, ...(workspace ? {workspace: workspacePolicy(workspace.version, projects)!} : {}),
      ...(secrets ? {secretNamespace: secrets.version} : {})}, clock)
    this.#workspace = workspace
    if (projects.length > 32 || projects.some(path => typeof path !== 'string' || !path) || sandbox && projects.length) throw new Refusal('Additional project roots require a reviewed native Computer')
    this.#projects = projects.map(root => new Workspace(root))
    this.#interfaces = Object.freeze([Object.freeze({name: 'berry.process', version: 1}), Object.freeze({name: 'berry.process.environment', version: 1}),Object.freeze({name:'berry.process.ordered-output',version:1}), ...(directory ? [Object.freeze({name: 'berry.durable-local-process', version: 1})] : []),
      ...(workspace ? [Object.freeze({name: 'berry.workspace', version: 1}),Object.freeze({name:'berry.workspace.text',version:1}),Object.freeze({name:'berry.workspace.select',version:1})] : [])])
    this.commands = workspace ? new Processes(workspace, clock, this) : undefined
  }
  static bindingVersion(component: string, environment: Readonly<Record<string, string>>, secrets?: string, sandbox?: string, directory?: string, workspace?: string): string {
    return address({implementation: 'computer-v3', resource: resourceIdentity(component, environment, secrets, sandbox, directory, workspace)})
  }
  override get interfaces(): readonly ResourceInterface[] {return this.#interfaces}
  get bindings(): readonly Binding[] {
    return [...(this.commands ? processTools(this.component, this.commands).map(tool => ({id: tool.definition.name, version: this.commands!.version, tool,
      ...(tool.definition.name === `${this.component}.exec` ? {port: commandPort} : {})})) : []),
      ...(this.#workspace ? fileTools(this.component, this.#workspace).map(tool => ({id: tool.definition.name, version: this.#workspace!.version, tool})) : [])]
  }
  bind(content: ComponentContent): BoundComponent {return {bindings: this.#workspace ? directoryTools(this.component, this.#workspace, content) : []}}
  async close(): Promise<void> {
    this.#closed = true
    await this.commands?.close()
  }
  #available(): void {if (this.#closed) throw new Refusal('Computer resource is closed; no new process was launched or adopted')}

  async directory(path: string): Promise<string> {
    this.#available()
    if (!this.#workspace) throw new Refusal('This computer has no supplied workspace directory policy; no process was launched')
    const directory = await this.#workspace.directory(path)
    this.#available()
    return directory
  }

  async workspace(path: string, signal: AbortSignal): Promise<ComputerWorkspace> {
    this.#available(); signal.throwIfAborted()
    let selected: Workspace | undefined
    for (const allowed of [this.#workspace, ...this.#projects]) {
      if (!allowed) continue
      try {
        const directory = await allowed.directory(path), candidate = new Workspace(directory)
        if (candidate.root !== directory || await allowed.directory(path) !== directory) throw new Refusal('Project directory changed during selection')
        selected = candidate; break
      } catch (error) {if (!(error instanceof Refusal)) throw error}
    }
    if (!selected) throw new Refusal('Project directory is outside the reviewed Computer roots. Add this root in component settings before opening the session.')
    const workspace = selected
    await workspace.directory('.')
    signal.throwIfAborted()
    return Object.freeze({root: workspace.root, version: workspace.version,
      directory: async (path: string) => {this.#available(); return workspace.directory(path)},
      importFile: async (source: string, path: string, expected: Readonly<{bytes: number; sha256: string}>, signal: AbortSignal) => {
        this.#available(); signal.throwIfAborted()
        if (!this.#workspace) throw new Refusal('File transfer requires the supplied source workspace')
        const file = await this.#workspace.path(source)
        await workspace.createDirectory(dirname(path), signal)
        await workspace.restoreFile(path, createReadStream(file, {highWaterMark: 65536, signal}), expected, signal)
        return workspace.path(path)
      },
      readText: async (path: string, line: number, limit: number | undefined, signal: AbortSignal) => {
        this.#available()
        if (!Number.isSafeInteger(line) || line < 1 || limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new Refusal('Invalid workspace text read')
        const file = await workspace.read(path, signal), lines = file.content.match(/[^\n]*\n|[^\n]+$/g) ?? []
        const content = lines.slice(line - 1, limit === undefined ? undefined : line - 1 + limit).join('')
        if (Buffer.byteLength(content) > 131072) throw new Refusal('Requested text exceeds 128 KiB')
        signal.throwIfAborted(); this.#available(); return {content, version: file.version}
      },
      writeText: async (path: string, content: string, version: string | undefined, signal: AbortSignal) => {
        this.#available()
        if (typeof content !== 'string' || Buffer.byteLength(content) > 131072) throw new Refusal('Workspace text writes require at most 128 KiB')
        return workspace.write(path, content, version, signal)
      },
    })
  }

  async readText(path:string, line:number, limit:number|undefined, signal:AbortSignal) {
    this.#available()
    if(!this.#workspace || !Number.isSafeInteger(line) || line<1 || limit!==undefined && (!Number.isSafeInteger(limit) || limit<1))throw new Refusal('Invalid workspace text read')
    const file=await this.#workspace.read(path,signal), lines=file.content.match(/[^\n]*\n|[^\n]+$/g) ?? []
    const content=lines.slice(line-1,limit===undefined ? undefined : line-1+limit).join('')
    if(Buffer.byteLength(content)>131072)throw new Refusal('Requested text exceeds 128 KiB; request a smaller line window')
    signal.throwIfAborted();this.#available()
    return {content,version:file.version}
  }
  async writeText(path:string, content:string, version:string|undefined, signal:AbortSignal) {
    this.#available()
    if(!this.#workspace || typeof content!=='string' || Buffer.byteLength(content)>131072)throw new Refusal('Workspace text writes require at most 128 KiB')
    return this.#workspace.write(path,content,version,signal)
  }

  get platform() {return this.#sandbox ? 'linux' : process.platform}
  get runtime() {return this.#runtime}
  get sandboxed() {return this.#sandbox !== undefined}
  get durable() {return this.#owners !== undefined}
  get description() {return this.#sandbox?.description ?? 'Execution uses the host account and is not an OS sandbox.'}
  async own(id: string, launch: Launch, added: Environment = [], signal?: AbortSignal, cleanup?: string): Promise<ProcessHandle> {
    this.#available()
    launch = environmentLaunch(launch)
    added = immutable(added)
    if (!this.#owners) return this.start(launch, added, undefined, signal)
    return this.#hold(id, async () => {
      const resolved = await resolveEnvironment(this.#secrets, {}, added)
      const sandbox = await this.#sandbox?.ownerConfiguration(signal)
      signal?.throwIfAborted()
      this.#available()
      return this.#owners!.start(id, launch, Object.entries(resolved.environment).map(([name, value]) => ({name, value})), resolved.values, signal, cleanup, sandbox)
    })
  }
  async attach(id: string): Promise<ProcessHandle> {
    this.#available()
    if (!this.#owners) throw new Error('Durable process ownership is not configured')
    return this.#hold(id, () => this.#owners!.attach(id))
  }
  async inspect(id: string) {
    if (!this.#owners) return undefined
    return this.#owners.inspect(id)
  }
  async termination(id: string) {
    if (!this.#owners || this.#sandbox) return
    return this.#owners.termination(id)
  }
  #hold(id: string, operation: () => Promise<ProcessHandle>): Promise<ProcessHandle> {
    const held = this.#owned.get(id)
    if (held) return held
    const key = address(id).slice(7)
    const pending = (async () => {
      await this.#capacity(key)
      this.#available()
      if (this.#sandbox && !this.#reservations.has(key)) this.#reservations.set(key, this.#sandbox.reserve())
      return operation()
    })().then(handle => {
      void handle.done.then(() => {this.#reservations.get(key)?.(); this.#reservations.delete(key); this.#owned.delete(id)}, () => {this.#owned.delete(id)})
      return handle
    }, async error => {
      // An admission failure can precede any durable owner. Keep the reservation
      // whenever retained evidence is missing or still permits an active subject.
      const active = await this.#owners?.active().catch(() => undefined)
      if (active && !active.has(key)) {this.#reservations.get(key)?.(); this.#reservations.delete(key)}
      this.#owned.delete(id)
      throw error
    })
    this.#owned.set(id, pending)
    return pending
  }
  async #capacity(adopting?: string) {
    if (!this.#sandbox || !this.#owners) return
    const active = await this.#owners.active()
    this.#sandbox.inherit([...active.keys()].filter(key => key !== adopting && !this.#reservations.has(key)).length)
  }
  async start(launch: Launch, added: Environment = [], emit?: ConstructorParameters<typeof Process>[3], signal?: AbortSignal, redactions: readonly string[] = []): Promise<Process | Pty> {
    this.#available()
    signal?.throwIfAborted()
    launch = environmentLaunch(launch)
    added = immutable(added)
    await this.#capacity()
    let environment = this.#sandbox ? {} : {...this.#environment}
    if (launch.inheritEnvironment !== undefined) {
      const key = (name: string) => process.platform === 'win32' ? name.toUpperCase() : name
      const names = new Set(launch.inheritEnvironment.map(key))
      environment = Object.fromEntries(Object.entries(environment).filter(([name]) => names.has(key(name))))
    }
    let filter: (() => {write(text: string): string; end(): string}) | undefined
    try {
      const resolved = await resolveEnvironment(this.#secrets, environment, added)
      environment = resolved.environment
      const guard = new SecretGuard([...resolved.values, ...redactions])
      filter = () => guard.stream()
    } catch (error) {throw new Refusal(error instanceof Error ? error.message : 'Environment resolution refused')}
    signal?.throwIfAborted()
    this.#available()
    const prepared = await this.#sandbox?.prepare(launch, environment)
    try {
      signal?.throwIfAborted()
      this.#available()
      return launch.terminal ? new Pty(prepared?.launch ?? launch, prepared?.environment ?? environment, this.#clock, filter, prepared?.close)
        : new Process(prepared?.launch ?? launch, prepared?.environment ?? environment, this.#clock, emit, filter, prepared?.close, this.#environment)
    }
    catch (error) {await prepared?.close(); throw error}
  }
}
