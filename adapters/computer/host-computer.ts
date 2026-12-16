import {Computer} from './computer.ts'
import type {ProcessContext, ProcessExecutor, ProcessHandle, Launch, OwnedLaunch, Environment} from '../process/contract.ts'
import {HostProcess, hostProcessError} from './host-process.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import {Content} from '../../runtime/memory/content.ts'
import {hostFrames, type HostBridge} from './host-bridge.ts'
import {openHost, hostPath, type HostInformation} from './host-location.ts'
import {isHostEndpoint, type HostEndpoint, type ExecutableInventory, type ExecutableReview} from '../discovery/locations.ts'
import type {RuntimeCandidate, RuntimeProfile} from '../discovery/executables.ts'
import {lstat, mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {ownerRead} from './owner.ts'
import {isObject, hasKeys} from '../../utils/object.ts'
import {Refusal} from '../refusal.ts'
import {Workspace} from '../workspace/workspace.ts'
import {computerWorkspaceInterface, type ComputerWorkspace} from './workspace.ts'
import {validateBase64} from '../../utils/base64.ts'

// A request the host channel refused before sending is a certain refusal.
const refused = <T>(work: Promise<T>): Promise<T> => work.catch(error => {throw hostProcessError(error)})

type OwnerRoute = Readonly<{endpoint: HostEndpoint; scope: string; directory: string}>
function ownerScope(directory: string, endpoint: HostEndpoint) {
  return new Content({directory: resolve(directory), endpoint}, hostFrames.request).ref.slice(7)
}
async function routeDirectory(directory: string) {
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || process.platform !== 'win32' && (info.mode & 0o077))
    throw new Error('Host process routes require a private directory')
}
function ownerRoute(value: unknown): OwnerRoute {
  if (!isObject(value) || !hasKeys(value, ['endpoint', 'scope', 'directory']) || !isHostEndpoint(value.endpoint)
    || typeof value.scope !== 'string' || !/^[a-f0-9]{64}$/.test(value.scope)
    || typeof value.directory !== 'string' || !value.directory) throw new Error('Invalid original host process route')
  return value as OwnerRoute
}

// Access to the ordinary Computer owner in another host execution scope.
// The bridge owns transport, while the native owner's original journal and
// deadline survive it. It is not a second supervisor or process inventory.
export class HostComputer extends Computer {
  readonly version: string
  override get workspaceAccess() {return this}
  readonly platform: string
  readonly home: string
  readonly runtime: string
  readonly modulePreloads: readonly string[]
  override get durable() {return true}
  readonly sandboxed = false
  readonly description = 'Execution uses the selected host account and is not an OS sandbox.'
  #bridge: HostBridge
  readonly #reopen: (signal: AbortSignal) => Promise<HostBridge>
  #connecting: Promise<HostBridge> | undefined
  #closing: Promise<void> | undefined
  readonly #endpoint: HostEndpoint
  readonly #directory: string
  readonly #route: OwnerRoute
  #retaining: Promise<void> | undefined
  get location() {return this.#endpoint}
  get filesystem() {return {platform: this.platform, home: this.home,
    ...this.#endpoint.kind === 'wsl' ? {authority: 'wsl.localhost/' + this.#endpoint.distribution} : {}}}
  readonly #handles = new Set<HostProcess>()
  override get interfaces() {return Object.freeze([
    {name: 'berry.process', version: 1},
    {name: 'berry.process.environment', version: 1},
    {name: 'berry.durable-host-process', version: 1}, Workspace.interface,
    {name: 'berry.host-filesystem', version: 1},
    computerWorkspaceInterface,
    {name: 'berry.process.ordered-output', version: 1},
  ])}
  private constructor(pkg: string, endpoint: HostEndpoint, bridge: HostBridge, configuration: Readonly<{version: string; platform: string}>, information: HostInformation,
    directory: string, route: OwnerRoute, reopen: (signal: AbortSignal) => Promise<HostBridge>) {
    super({package: pkg, id: 'host-computer', identity: new Content({endpoint, version: configuration.version}, hostFrames.reply).ref})
    this.version = new Content({implementation: 'host-computer-v1', endpoint, native: configuration.version}, hostFrames.reply).ref
    this.#bridge = bridge; this.#reopen = reopen
    this.#directory = directory; this.#route = Object.freeze(route)
    this.platform = configuration.platform; this.runtime = information.node; this.home = information.home; this.#endpoint = endpoint
    this.modulePreloads = Object.freeze([...information.preloads])
  }
  static async open(pkg: string, endpoint: HostEndpoint, directory: string, workspace: string, signal: AbortSignal,
    connect = openHost) {
    endpoint = capture(endpoint, hostFrames.request) as HostEndpoint
    const scope = ownerScope(directory, endpoint)
    const request = {action: 'configure', package: pkg, scope, workspace}
    const acquire = async (signal: AbortSignal) => {
      const {bridge, information} = await connect(endpoint, signal)
      try {
        const configuration = await bridge.request<{version: string; platform: string; directory: string}>(request, signal)
        return {bridge, information, configuration, identity: new Content({information, configuration}, hostFrames.reply).ref}
      } catch (error) {await bridge.close(); throw error}
    }
    const original = await acquire(signal)
    return new HostComputer(pkg, endpoint, original.bridge, original.configuration, original.information,
      directory, {endpoint, scope, directory: original.configuration.directory}, async signal => {
        const next = await acquire(signal)
        if (next.identity !== original.identity) {
          await next.bridge.close()
          throw new Error('The original execution host or Computer configuration changed')
        }
        return next.bridge
      })
  }
  async #connection(signal: AbortSignal): Promise<HostBridge> {
    signal.throwIfAborted()
    if (this.closed) throw new Refusal('This host Computer is closed; nothing was started')
    if (!this.#bridge.failed) return this.#bridge
    // Connection acquisition is shared and bounded. Each caller sends its own
    // request once; a transport loss never repeats an uncertain command.
    const bridge = await (this.#connecting ??= (async () => {
      await this.#bridge.close()
      const reopened = await this.#reopen(AbortSignal.timeout(35000))
      if (this.closed) {await reopened.close(); throw new Refusal('This host Computer is closed; nothing was started')}
      return this.#bridge = reopened
    })().finally(() => {this.#connecting = undefined}))
    signal.throwIfAborted()
    return bridge
  }
  async #request<T>(value: Value, signal: AbortSignal, milliseconds?: number | null): Promise<T> {
    const bridge = await this.#connection(signal)
    if (this.#closing) throw new Refusal('This host Computer is closing; nothing was started')
    return refused(bridge.request<T>(value, signal, milliseconds))
  }
  static async erase(directory: string): Promise<void> {
    try {await routeDirectory(directory)} catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error}
    const names = await readdir(directory)
    if (names.length > 64 || names.some(name => !/^[a-f0-9]{64}\.json$/.test(name))) throw new Error('Host process routes are incomplete or exceed their allowance')
    const routes = await Promise.all(names.map(async name => {
      const route = ownerRoute(await ownerRead(join(directory, name)))
      if (name !== route.scope + '.json' || route.scope !== ownerScope(directory, route.endpoint))
        throw new Error('Host process route does not belong to this runtime')
      return route
    }))
    for (const route of routes) {
      const signal = AbortSignal.timeout(45000), {bridge} = await openHost(route.endpoint, signal)
      try {await bridge.request({action: 'erase', scope: route.scope, directory: route.directory}, signal, 40000)}
      finally {await bridge.close()}
    }
    await rm(directory, {recursive: true})
  }
  physicalPath(path: string, signal: AbortSignal): Promise<string> {return this.#request({action: 'realpath', path}, signal)}
  hostFile(path: string, signal: AbortSignal): Promise<string> {return hostPath(this.#endpoint, path, signal)}
  scanRuntimes(profiles: readonly RuntimeProfile[], workspace: string, signal: AbortSignal): Promise<ExecutableInventory> {
    return this.#request({action: 'scan', workspace, profiles} as Value, signal)
  }
  inspectRuntime(candidate: RuntimeCandidate, profiles: readonly RuntimeProfile[], workspace: string, signal: AbortSignal): Promise<ExecutableReview> {
    return this.#request({action: 'review', workspace, candidate, profiles} as Value, signal)
  }
  directory(path: string): Promise<string> {return this.#request({action: 'directory', path}, AbortSignal.timeout(10000))}
  async workspace(path: string, signal: AbortSignal, scope?: string): Promise<ComputerWorkspace> {
    const selected = await this.#request<{root: string; version: string}>({action: 'workspace', path, ...(scope === undefined ? {} : {scope})}, signal)
    // File size does not become a transport deadline. The caller owns the
    // operation's cancellation and budget, just as on a local Computer.
    const request = <T>(value: Value, signal: AbortSignal) => this.#request<T>(
      {...value as object, workspace: selected.root, workspaceVersion: selected.version} as Value, signal, null)
    return { ...selected,
      directory: path => request({action: 'directory', path}, AbortSignal.timeout(10000)),
      list: (path, limit, signal) => request({action: 'list', path, limit}, signal),
      file: async (path, signal) => {
        const metadata = await request<{size: number; etag: string}>({action: 'file', path}, signal)
        if (!Number.isSafeInteger(metadata.size) || metadata.size < 0 || typeof metadata.etag !== 'string') throw new Error('Invalid native file metadata')
        const lifetime = new AbortController()
        return {...metadata, close: async () => lifetime.abort(), async *read(offset, length, cancellation) {
          const active = AbortSignal.any([signal, lifetime.signal, cancellation])
          active.throwIfAborted()
          if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > metadata.size)
            throw new Refusal('Invalid file range')
          const end = offset + length
          while (offset < end) {
            active.throwIfAborted()
            const size = Math.min(2097152, end - offset)
            const part = await request<{raw: string}>({action: 'file', path, offset, length: size, etag: metadata.etag}, active)
            validateBase64(part.raw)
            const bytes = Buffer.from(part.raw, 'base64')
            if (bytes.length !== size) throw new Error('Native file range ended before its declared length')
            yield bytes
            offset += size
          }
          // The local reader checks again after the consumer resumes from its
          // last block. Keep that fence for native and empty captures too;
          // otherwise changed bytes could receive a complete retained manifest.
          await request({action: 'file', path, offset: end, length: 0, etag: metadata.etag}, active)
        }}
      },
      changes: (signal, recursive) => this.#changes(selected, signal, recursive),
      restoreFile: async (path, source, expected, signal, version) => {
        const directory = await mkdtemp(join(tmpdir(), 'berry-transfer-')), staging = new Workspace(directory)
        try {
          await staging.restoreFile('content', source, expected, signal)
          const file = await this.hostFile(join(directory, 'content'), signal)
          // Staging creates new transport bytes. Only the destination owner
          // compares the version of the document being replaced.
          return await request<Awaited<ReturnType<ComputerWorkspace['restoreFile']>>>({action: 'restore-file', source: file, path, expected, ...version === undefined ? {} : {version}}, signal)
        } finally {await staging.close(); await rm(directory, {recursive: true, force: true})}
      },
      move: (source, path, signal) => request({action: 'move', source, path}, signal),
      copy: (source, path, signal) => request({action: 'copy', source, path}, signal),
      readText: (path, line, limit, maxBytes, signal) => request({action: 'read-text', path, line, ...(limit === undefined ? {} : {limit}), maxBytes}, signal),
      writeText: (path, content, version, signal) => request({action: 'write-text', path, content, ...(version === undefined ? {} : {version})}, signal),
    }
  }
  async *#changes(selected: {root: string; version: string}, signal: AbortSignal, recursive: boolean): AsyncIterable<readonly string[]> {
    const bridge = await this.#connection(signal)
    for await (const value of bridge.stream({action: 'changes', workspace: selected.root, workspaceVersion: selected.version, recursive}, signal)) {
      if (!Array.isArray(value) || value.some(path => typeof path !== 'string')) throw new Error('Invalid host workspace changes')
      yield value as string[]
    }
  }
  async own(id: string, launch: OwnedLaunch, environment: Environment = [], signal = AbortSignal.timeout(35000)): Promise<ProcessHandle> {
    const captured = capture(launch, hostFrames.request), selected = capture(environment, hostFrames.request)
    signal.throwIfAborted()
    return this.#open(id, {action: 'own', call: id, launch: captured, environment: selected}, signal)
  }
  async start(launch: Launch, environment: Environment = [], emit?: Parameters<ProcessExecutor['start']>[2], signal = AbortSignal.timeout(35000)): Promise<ProcessHandle> {
    const id = crypto.randomUUID()
    // Finite processes live with this bridge. Reconnecting cannot recover their
    // output or turn them into durable owners; the native Computer owns cleanup.
    return this.#open(id, {action: 'start', call: id, launch: capture(launch, hostFrames.request), environment: capture(environment, hostFrames.request), redactions: []}, signal, emit)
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
      if (new Content(ownerRoute(await ownerRead(file)), hostFrames.request).ref !== new Content(route, hostFrames.request).ref) throw new Error('The original native process owner location changed')
    }
  }
  protected override requireOpen(): void {
    if (this.#closing) throw new Refusal('This host Computer is closing; nothing was started')
    super.requireOpen()
  }
  async #open(id: string, request: {action: 'start' | 'own' | 'attach'; [field: string]: Value}, signal: AbortSignal, emit?: Parameters<ProcessExecutor['start']>[2]): Promise<HostProcess> {
    this.requireOpen()
    await (this.#retaining ??= this.#retain())
    signal.throwIfAborted()
    const bridge = await this.#connection(signal)
    this.requireOpen()
    const value = await refused(bridge.request<{context: ProcessContext | null}>(request, signal, 35000))
    const handle = new HostProcess(bridge, id, value.context ?? undefined,
      request.action === 'start' ? undefined : signal => this.#connection(signal), emit)
    // Closing this Computer stops work it launched. A borrowed attachment
    // to another owner must survive the observer's transport closing.
    if (request.action !== 'attach') this.#handles.add(handle)
    // Only uncertain cleanup retains an original owner for close() to reconcile.
    // A failed output consumer cannot keep a confirmed terminated process alive.
    void handle.done.finally(() => {if (!handle.cleanupFailure) this.#handles.delete(handle)}).catch(() => {})
    return handle
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      const outcomes = await Promise.allSettled([...this.#handles].map(async handle => {
        await handle.stop()
        await handle.done.catch(() => {})
      }))
      await this.closeCommands()
      await this.#connecting?.catch(() => {})
      await this.#bridge.close()
      if (outcomes.some(outcome => outcome.status === 'rejected')) throw new Error('Native host process cleanup remains unconfirmed')
    })()
  }
}
