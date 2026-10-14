import {ProcessResource, type Launch, type ProcessHandle, type ProcessObservation} from '../../machine/computer.ts'
import type {Environment} from '../../machine/secrets.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import type {HostBridge} from '../../adapters/discovery/bridge.ts'
import {openHost, hostPath, type HostInformation} from './host-location.ts'
import type {HostEndpoint} from '../../adapters/discovery/locations.ts'
import type {RuntimeCandidate, RuntimeProfile} from '../../adapters/discovery/executables.ts'
import type {ExecutableReview} from '../../adapters/discovery/locations.ts'
import {lstat, mkdir, readdir, rm, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {ownerRead} from './owner.ts'
import {isObject, hasKeys} from '../../utils/object.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'
import type {ComputerTextAccess, ComputerWorkspace} from './contract.ts'

type OwnerRoute = Readonly<{endpoint: HostEndpoint; scope: string; directory: string}>
async function routeDirectory(directory: string) {
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || process.platform !== 'win32' && (info.mode & 0o077))
    throw new Error('Host process routes require a private directory')
}
function ownerRoute(value: unknown): OwnerRoute {
  if (!isObject(value) || !hasKeys(value, ['endpoint', 'scope', 'directory']) || !isObject(value.endpoint)
    || !['windows', 'wsl'].includes(String(value.endpoint.kind)) || typeof value.endpoint.principal !== 'string' || !value.endpoint.principal
    || !hasKeys(value.endpoint, ['kind', 'principal'], value.endpoint.kind === 'wsl' ? ['distribution'] : [])
    || value.endpoint.kind === 'wsl' && (typeof value.endpoint.distribution !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(value.endpoint.distribution))
    || typeof value.scope !== 'string' || !/^[a-f0-9]{64}$/.test(value.scope)
    || typeof value.directory !== 'string' || !value.directory) throw new Error('Invalid original host process route')
  return value as OwnerRoute
}

// Access to the ordinary Computer owner in another host execution scope.
// The bridge owns transport, while the native owner's original journal and
// deadline survive it. It is not a second supervisor or process inventory.
export class HostComputerResource extends ProcessResource {
  readonly platform: string
  readonly runtime: string
  readonly durable = true
  readonly sandboxed = false
  readonly description = 'Execution uses the selected host account and is not an OS sandbox.'
  readonly #bridge: HostBridge
  readonly #endpoint: HostEndpoint
  readonly #directory: string
  readonly #route: OwnerRoute
  #retaining: Promise<void> | undefined
  get location() {return this.#endpoint}
  readonly #handles = new Set<HostProcess>()
  override get interfaces() {return Object.freeze([
    {name: 'berry.process.environment', version: 1},
    {name: 'berry.durable-host-process', version: 1}, {name: 'berry.workspace', version: 1},
    {name: 'berry.host-filesystem', version: 1},
    {name: 'berry.workspace.text', version: 1},
    {name: 'berry.workspace.select', version: 1},
    {name: 'berry.process.ordered-output', version: 1},
  ])}
  private constructor(component: string, endpoint: HostEndpoint, bridge: HostBridge, configuration: Readonly<{version: string; platform: string}>, runtime: string,
    directory: string, route: OwnerRoute) {
    super(component, 'host-computer', address({endpoint, version: configuration.version}),
      address({implementation: 'host-computer-v1', endpoint, native: configuration.version}))
    this.#bridge = bridge
    this.#directory = directory; this.#route = immutable(route)
    this.platform = configuration.platform; this.runtime = runtime; this.#endpoint = endpoint
  }
  static async open(component: string, endpoint: HostEndpoint, directory: string, workspace: string, signal: AbortSignal, projectRoots: readonly string[] = []) {
    const bridge = await openHost(endpoint, signal)
    try {
      const information = await bridge.request<HostInformation>({action: 'info'}, signal)
      const scope = address({directory: resolve(directory), endpoint}).slice(7)
      const configuration = await bridge.request<{version: string; platform: string; directory: string}>({action: 'configure', component, scope, workspace, projectRoots: [...projectRoots]}, signal)
      return new HostComputerResource(component, endpoint, bridge, configuration, information.node,
        directory, {endpoint, scope, directory: configuration.directory})
    } catch (error) {await bridge.close(); throw error}
  }
  static async erase(directory: string): Promise<void> {
    try {await routeDirectory(directory)} catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error}
    const names = await readdir(directory)
    if (names.length > 64 || names.some(name => !/^[a-f0-9]{64}\.json$/.test(name))) throw new Error('Host process routes are incomplete or exceed their allowance')
    const routes = await Promise.all(names.map(async name => {
      const route = ownerRoute(await ownerRead(join(directory, name)))
      if (name !== route.scope + '.json' || route.scope !== address({directory: resolve(directory), endpoint: route.endpoint}).slice(7))
        throw new Error('Host process route does not belong to this machine')
      return route
    }))
    for (const route of routes) {
      const signal = AbortSignal.timeout(45000), bridge = await openHost(route.endpoint, signal)
      try {await bridge.request({action: 'erase', scope: route.scope, directory: route.directory}, signal, 40000)}
      finally {await bridge.close()}
    }
    await rm(directory, {recursive: true})
  }
  physicalPath(path: string, signal: AbortSignal): Promise<string> {return this.#bridge.request({action: 'realpath', path}, signal)}
  hostFile(path: string, signal: AbortSignal): Promise<string> {return hostPath(this.#endpoint, path, signal)}
  inspectRuntime(candidate: RuntimeCandidate, profiles: readonly RuntimeProfile[], workspace: string, signal: AbortSignal): Promise<ExecutableReview> {
    return this.#bridge.request({action: 'review', workspace, candidate, profiles} as Json, signal)
  }
  directory(path: string): Promise<string> {return this.#bridge.request({action: 'directory', path}, AbortSignal.timeout(10000))}
  async workspace(path: string, signal: AbortSignal): Promise<ComputerWorkspace> {
    const selected = await this.#bridge.request<{root: string; version: string}>({action: 'workspace', path}, signal)
    const request = async <T>(value: Json, signal: AbortSignal): Promise<T> => {
      const result = await this.#bridge.request<T | {refused: true}>({...value as object, workspace: selected.root, workspaceVersion: selected.version} as Json, signal)
      if (isObject(result) && result.refused === true) throw new Refusal('Selected native workspace operation was refused')
      return result as T
    }
    return { ...selected,
      directory: path => request({action: 'directory', path}, AbortSignal.timeout(10000)),
      importFile: (source, path, expected, signal) => request({action: 'import-file', source, path, expected}, signal),
      readText: (path, line, limit, signal) => request({action: 'read-text', path, line, ...(limit === undefined ? {} : {limit})}, signal),
      writeText: (path, content, version, signal) => request({action: 'write-text', path, content, ...(version === undefined ? {} : {version})}, signal),
    }
  }
  readonly readText:ComputerTextAccess['readText']=async(path,line,limit,signal)=>{
    const value=await this.#bridge.request<{refused:true}|{content:string;version:string}>({action:'read-text',path,line,...(limit===undefined ? {} : {limit})},signal)
    if('refused' in value)throw new Refusal('Native workspace text read was refused')
    return value
  }
  readonly writeText:ComputerTextAccess['writeText']=async(path,content,version,signal)=>{
    const value=await this.#bridge.request<{refused:true}|{version:string}>({action:'write-text',path,content,...(version===undefined ? {} : {version})},signal)
    if('refused' in value)throw new Refusal('Native workspace write was refused; read its current version before replacing an existing file')
    return value
  }
  async own(id: string, launch: Launch, environment: Environment = [], signal = AbortSignal.timeout(35000)): Promise<ProcessHandle> {
    const captured = immutable(launch), selected = immutable(environment)
    signal.throwIfAborted()
    return this.#open(id, {action: 'own', call: id, launch: captured, environment: selected} as Json, signal)
  }
  attach(id: string): Promise<ProcessHandle> {return this.#open(id, {action: 'attach', call: id}, AbortSignal.timeout(35000))}
  async #retain(): Promise<void> {
    const directory = this.#directory, route = this.#route, name = route.scope + '.json'
    // Discovery and filesystem access own no durable process. Retain the exact
    // cleanup route immediately before acquiring a process, and join that write
    // before dispatch. Reset still reaches removed/disabled original owners.
    await mkdir(directory, {recursive: true, mode: 0o700})
    await routeDirectory(directory)
    const existing = await readdir(directory), file = join(directory, name)
    if (!existing.includes(name) && existing.length >= 64) throw new Error('Host process route capacity reached')
    try {await writeFile(file, JSON.stringify(route), {flag: 'wx', mode: 0o600, flush: true})}
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (address(ownerRoute(await ownerRead(file))) !== address(route)) throw new Error('The original native process owner location changed')
    }
  }
  async #open(id: string, request: Json, signal: AbortSignal): Promise<ProcessHandle> {
    await (this.#retaining ??= this.#retain())
    signal.throwIfAborted()
    const value = await this.#bridge.request<{context: {cwd: string; deadline: number | null} | null}>(request, signal, 35000)
    const handle = new HostProcess(this.#bridge, id, value.context ?? undefined)
    this.#handles.add(handle)
    void handle.done.finally(() => this.#handles.delete(handle)).catch(() => {})
    return handle
  }
  async close(): Promise<void> {
    const outcomes = await Promise.allSettled([...this.#handles].map(handle => handle.stop()))
    await this.#bridge.close()
    if (outcomes.some(outcome => outcome.status === 'rejected')) throw new Error('Native host process cleanup remains unconfirmed')
  }
}

type Observation = Readonly<{observation: ProcessObservation; finished: boolean; cleanupFailure: string | null}>
class HostProcess implements ProcessHandle {
  readonly ready = Promise.resolve()
  readonly done: Promise<void>
  readonly context?: {cwd: string; deadline: number | null}
  readonly #bridge: HostBridge
  readonly #id: string
  readonly #resolve: () => void
  readonly #reject: (error: Error) => void
  #finished = false
  #failure: Error | undefined
  #cursor = 0
  #stopping: Promise<void> | undefined
  constructor(bridge: HostBridge, id: string, context?: {cwd: string; deadline: number | null}) {
    this.#bridge = bridge; this.#id = id
    if (context) this.context = context
    let resolve!: () => void, reject!: (error: Error) => void
    this.done = new Promise<void>((accept, refuse) => {resolve = accept; reject = refuse})
    this.#resolve = resolve; this.#reject = reject
    void this.done.catch(() => {})
  }
  get finished() {return this.#finished}
  get cleanupFailure() {return this.#failure}
  get cursor() {return this.#cursor}
  #observe(value: Observation) {
    if (value.cleanupFailure) this.#failure = new Error(value.cleanupFailure)
    if (value.finished) {
      this.#finished = true
      if (this.#failure) this.#reject(this.#failure); else this.#resolve()
    }
    return value.observation
  }
  async read(after = this.#cursor): Promise<ProcessObservation> {
    return this.#observe(await this.#bridge.request<Observation>({action: 'read', call: this.#id, after}, AbortSignal.timeout(5000)))
  }
  async observe(after: number, milliseconds: number, signal: AbortSignal): Promise<ProcessObservation> {
    return this.#observe(await this.#bridge.request<Observation>({action: 'observe', call: this.#id, after, milliseconds}, signal, 5000))
  }
  async discard(after: number): Promise<void> {
    await this.#bridge.request({action: 'discard', call: this.#id, after}, AbortSignal.timeout(5000)); this.#cursor = after
  }
  async write(chars: string, end: boolean, signal: AbortSignal): Promise<void> {
    await this.#bridge.request({action: 'write', call: this.#id, chars, end}, signal, 5000)
  }
  stop(): Promise<void> {
    return this.#stopping ??= (async () => {
      try {
        const result = await this.#bridge.request<{cleanupFailure: string | null}>({action: 'stop', call: this.#id}, AbortSignal.timeout(35000), 35000)
        if (result.cleanupFailure) throw new Error(result.cleanupFailure)
        this.#finished = true; this.#resolve()
      } catch (error) {
        this.#failure = error instanceof Error ? error : new Error('Host cleanup is unconfirmed')
        this.#reject(this.#failure); throw this.#failure
      }
    })()
  }
}
