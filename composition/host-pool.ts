import {fork, type ChildProcess} from 'node:child_process'
import {isAbsolute, join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {once} from 'node:events'
import {readEvents, eventText} from '../adapters/http/events.ts'
import {observationReady, observationBridge} from '../server/channel.ts'
import {createHash} from 'node:crypto'
import {Agent, request as httpRequest, type IncomingMessage, type ServerResponse, type OutgoingHttpHeaders} from 'node:http'
import {Listener} from '../server/listener.ts'
import {authorizationCallback, checkBearer, checkOrigin, checkHost} from '../server/admission.ts'
import {HTTPError} from '../server/request.ts'
import {journalLayout} from '../adapters/stores/layout.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {HostStorage} from './host-storage.ts'
import {immutable} from '../machine/memory/value.ts'
import type {SecretKeyProtection} from '../machine/secrets.ts'
import {Logger, logError} from '../utils/log.ts'
import {Deadlines} from '../utils/deadlines.ts'
import {AssemblySource} from './assembly.ts'
import type {HostAnnouncement} from './run-host.ts'
import type {HostUse, PooledStart, RuntimeSource} from './resident-hosts.ts'
import {hostResumeKey, resumeFingerprint, resumePoint} from './host-resume.ts'
import type {GroupConfiguration, GroupMessage, GroupRequest, GroupStart, GroupReply} from './host-pool-worker.ts'
import {inspectRuntime, type CandidateInspection} from './runtime-inspection.ts'
import {heapLimit, modulePreloads} from '../utils/node-arguments.ts'
export type {HostUse} from './resident-hosts.ts'

type GroupUse = Readonly<{
  announce(value: HostAnnouncement): void
  closed(error?: Error): void
  released(error?: Error): void
  protection?: SecretKeyProtection
}>
const runtimeKey = (runtime?: RuntimeSource) => runtime ? JSON.stringify([runtime.identity, runtime.directory]) : ''

// One shared process is a scheduling, GC and address-space domain. Many machines
// borrow it; retiring the last use returns native pages to the OS as well as JS
// objects. Process loss never fabricates clean machine releases.
class Group {
  readonly runtime: string
  readonly #worker: ChildProcess
  readonly #uses = new Map<number, {use: GroupUse; artifact: string; path: string; closed: boolean; released: boolean}>()
  readonly #paths = new Map<string, number>()
  readonly #journals: HostStorage
  readonly #artifacts = new Map<string, number>()
  readonly #requests = new Map<number, ReturnType<typeof Promise.withResolvers<GroupReply>>>()
  readonly #exited = Promise.withResolvers<void>()
  #unusedCallback: () => void
  #sequence = 0
  #failure: Error | undefined
  #closing: Promise<void> | undefined

  constructor(configuration: GroupConfiguration, storage: FileStorePool, log: Logger, unused: () => void, runtime?: RuntimeSource) {
    this.runtime = runtimeKey(runtime)
    this.#unusedCallback = unused
    this.#journals = new HostStorage(storage, path => this.#paths.has(path))
    // Cached compiled modules reduce a group's start from about 750 to 400 ms
    // (measured 2026-10-15); Node validates each entry against its source.
    this.#worker = fork(runtime ? pathToFileURL(join(runtime.directory, 'composition/host-pool-worker.ts')) : new URL('./host-pool-worker.ts', import.meta.url), [], {
      serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: {...process.env, NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? join(configuration.root, 'compile-cache')},
      execArgv: [...modulePreloads(process.execArgv), ...heapLimit(process.execArgv)],
    })
    this.#worker.on('message', (message: GroupMessage) => {
      if (message.kind === 'storage') {
        void this.#journals.receive(message).then(reply => {
          if (!this.#failure && this.#worker.connected) this.#send(reply)
        }).catch(error => this.#fail(error instanceof Error ? error : new Error('Journal transport failed')))
        return
      }
      if (message.kind === 'log') {
        const record = message.record
        log.scope(record.scope).emit(record.severityText, record.name, record.attributes)
        return
      }
      if (message.kind === 'reply') {
        const request = this.#requests.get(message.request)
        if (!request) {this.#fail(new Error('Unexpected machine group acknowledgement')); return}
        this.#requests.delete(message.request)
        if (message.error) request.reject(new Error(message.error))
        else request.resolve(message)
        this.#unused()
        return
      }
      const held = this.#uses.get(message.handle)
      if (!held) {this.#fail(new Error('Unexpected machine group handle')); return}
      const {use} = held
      if (message.kind === 'announcement') use.announce(message.value)
      else if (message.kind === 'closed') {
        held.closed = true
        use.closed(message.error ? new Error(message.error) : undefined)
        if (held.released) this.#release(message.handle)
      }
      else if (message.kind === 'released') {
        held.released = true
        use.released(message.error ? new Error(message.error) : undefined)
        if (held.closed) this.#release(message.handle)
      } else if (message.kind === 'protection') {
        void (async () => {
          try {
            if (!use.protection || !['seal', 'open'].includes(message.operation) || !(message.bytes instanceof Uint8Array))
              throw new Error('Key protection is unavailable')
            const bytes = await use.protection[message.operation](new Uint8Array(message.bytes))
            this.#send({kind: 'protection-result', request: message.request, bytes: new Uint8Array(bytes)})
          } catch {
            this.#send({kind: 'protection-result', request: message.request, error: 'Key protection operation failed'})
          }
        })().catch(error => this.#fail(error instanceof Error ? error : new Error('Key protection transport failed')))
      }
    })
    this.#worker.on('error', error => this.#fail(error))
    this.#worker.on('exit', (code, signal) => {
      if (!this.#closing || this.#uses.size || this.#requests.size)
        log.emit('error', 'host.group-exited', {processId: this.#worker.pid, exitCode: code ?? undefined, reason: signal ?? 'exit'})
      this.#fail(new Error('Machine group exited before its original release (' + (signal ?? code) + ')'))
    })
    this.#worker.once('close', () => {
      void this.#journals.close().then(() => this.#exited.resolve(), error => {
        this.#fail(error instanceof Error ? error : new Error('Journal release failed'))
        this.#exited.reject(error)
      })
    })
    void this.#exited.promise.catch(() => {})
    this.#worker.once('disconnect', () => {if (!this.#closing) this.#fail(new Error('Machine group disconnected'))})
    this.#send({kind: 'configure', configuration})
  }

  #fail(error: Error): void {
    if (this.#failure) return
    this.#failure = error
    for (const request of this.#requests.values()) request.reject(error)
    this.#requests.clear()
    for (const {use, closed, released} of this.#uses.values()) {
      if (!closed) use.closed(error)
      if (!released) use.released(error)
    }
    this.#uses.clear()
    this.#paths.clear()
    this.#artifacts.clear()
    if (this.#worker.exitCode === null && this.#worker.signalCode === null) this.#worker.kill()
  }

  #send(message: GroupRequest): void {
    if (this.#failure) throw this.#failure
    if (!this.#worker.connected) throw new Error('Machine group transport is closed')
    this.#worker.send(message, error => {if (error) this.#fail(error)})
  }

  open(handle: number, id: string, artifact: string, start: GroupStart, use: GroupUse): void {
    if (this.#closing) throw new Error('Machine group is closing')
    const {bundle, ...settings} = start
    const uses = this.#artifacts.get(artifact) ?? 0
    this.#artifacts.set(artifact, uses + 1)
    const path = start.components.state
    this.#paths.set(path, (this.#paths.get(path) ?? 0) + 1)
    this.#uses.set(handle, {use, artifact, path, closed: false, released: false})
    try {this.#send({kind: 'open', handle, id, start: {...settings, artifact, ...(uses ? {} : {bundle: new Uint8Array(bundle)})}})}
    catch (error) {this.#release(handle); throw error}
  }
  #release(handle: number): void {
    const held = this.#uses.get(handle)
    if (!held) return
    this.#uses.delete(handle)
    this.#dropPath(held.path)
    const remaining = this.#artifacts.get(held.artifact)! - 1
    if (remaining) this.#artifacts.set(held.artifact, remaining)
    else {
      this.#artifacts.delete(held.artifact)
      if (!this.#failure && this.#worker.connected) {
        try {this.#send({kind: 'release-source', artifact: held.artifact})}
        catch (error) {this.#fail(error instanceof Error ? error : new Error('Source release failed'))}
      }
    }
    this.#unused()
  }
  stop(handle: number): void {this.#send({kind: 'stop', handle})}
  #unused(): void {
    if (!this.#uses.size && !this.#requests.size && !this.#failure && !this.#closing) this.#unusedCallback()
  }
  get empty(): boolean {return !this.#uses.size && !this.#requests.size}
  get available(): boolean {return !this.#failure && !this.#closing && this.#worker.connected}
  // A prepared group serves no machine until a compute slot adopts it.
  adopt(unused: () => void): void {this.#unusedCallback = unused}
  get size(): number {return this.#uses.size}
  #dropPath(path: string): void {
    const remaining = (this.#paths.get(path) ?? 1) - 1
    if (remaining) this.#paths.set(path, remaining)
    else this.#paths.delete(path)
  }
  #request(command: {kind: 'statistics' | 'shutdown'} | {kind: 'reclaim'; handle: number}): Promise<GroupReply> {
    const request = ++this.#sequence, result = Promise.withResolvers<GroupReply>()
    this.#requests.set(request, result)
    try {this.#send({...command, request})}
    catch (error) {this.#requests.delete(request); result.reject(error)}
    return result.promise
  }
  async reclaim(handle: number) {
    const path = this.#uses.get(handle)?.path
    if (!path) return undefined
    // Hibernation closes the active use before publishing its sleep checkpoint.
    // Its original storage grant lasts until that complete operation returns.
    this.#paths.set(path, (this.#paths.get(path) ?? 0) + 1)
    try {return (await this.#request({kind: 'reclaim', handle})).reclaimed}
    finally {this.#dropPath(path)}
  }
  async statistics() {
    if (this.#failure || this.#closing || !this.#worker.connected) return undefined
    try {
      return (await this.#request({kind: 'statistics'})).statistics
    } catch (error) {
      if (this.#failure || this.#closing || (error as NodeJS.ErrnoException).code === 'ERR_WORKER_NOT_RUNNING') return undefined
      throw error
    }
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      let failure: unknown
      try {await this.#request({kind: 'shutdown'})} catch (error) {failure = error}
      await this.#exited.promise
      if (failure) throw failure
    })()
  }
}

type Completion = readonly [PromiseSettledResult<void>, PromiseSettledResult<void>]
type Activation = {
  handle: number
  group: Group
  endpoint: HostAnnouncement | undefined
  ready: boolean
  hibernating: boolean
  retirement: Promise<boolean> | undefined
  readable: ReturnType<typeof Promise.withResolvers<HostAnnouncement>>
  closed: ReturnType<typeof Promise.withResolvers<void>>
  released: ReturnType<typeof Promise.withResolvers<void>>
  settled: Promise<Completion>
}
type Record = {
  id: string
  use: HostUse
  start: GroupStart | undefined
  protection: SecretKeyProtection | undefined
  artifact: string | undefined
  namespace: string | undefined
  index: number
  active: Activation | undefined
  opening: Promise<void> | undefined
  inspecting: boolean
  transition: Promise<boolean> | undefined
  identity: string | undefined
  readable: ReturnType<typeof Promise.withResolvers<HostAnnouncement>>
  ready: ReturnType<typeof Promise.withResolvers<HostAnnouncement>>
  closed: ReturnType<typeof Promise.withResolvers<void>>
  released: ReturnType<typeof Promise.withResolvers<void>>
  wakeAt: number | undefined
  requests: number
  lastUsed: number
  stopping: boolean
  finished: boolean
}
type Artifact = {bytes: Uint8Array<SharedArrayBuffer>; root: string; uses: number}
type Observer = Readonly<{response: ServerResponse; wake(): void; close(): void}>

// The coordinator retains logical uses, immutable source and wake intent. Only
// active kernels enter V8 groups; an empty group releases its complete heap
// once its idle residence ends.
export class HostPool {
  readonly #root: string
  readonly #storage: FileStorePool
  readonly #queue: number
  readonly #workers: number
  readonly #idleMs: number
  // Bounds memory: at most this many machines hold a kernel at once.
  readonly #residentLimit: number
  readonly #roomWaiters = new Set<() => void>()
  readonly #activations: (() => void)[] = []
  #activating = 0
  #reserved = 0
  #trimming: Promise<void> | undefined
  #residents = 0
  readonly #log: Logger
  readonly #layout: ReturnType<typeof journalLayout>
  readonly #groups: (Group | undefined)[]
  readonly #standby = new Map<string, Group>()
  readonly #idleGroups = new Map<Group, ReturnType<typeof setTimeout>>()
  readonly #members = new Map<Group, Set<Record>>()
  // Logical machines per runtime that are not stopping, kept on their
  // transitions so residency maintenance never enumerates the inventory.
  readonly #served = new Map<string, {runtime: RuntimeSource | undefined; machines: number}>()
  readonly #retiring: (Promise<void> | undefined)[]
  readonly #runtimeSlots: (string | undefined)[]
  readonly #records = new Map<string, Record>()
  readonly #namespaces = new Map<string, string>()
  readonly #artifacts = new Map<string, Artifact>()
  readonly #sourceKeys = new WeakMap<AssemblySource, string>()
  readonly #agent = new Agent({keepAlive: true, maxFreeSockets: 16})
  #sequence = 0
  #listener: Listener | undefined
  #listening: Promise<string> | undefined
  #bind: PooledStart['bind']
  #failure: unknown
  #closing: Promise<void> | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #deadline = Infinity
  readonly #maintenance = new Map<number, {task: Promise<void>; pending: Set<Record>}>()
  readonly #idle = new Deadlines<Record>()
  readonly #scheduled = new Deadlines<Record>()
  readonly #observers = new Map<Record, Set<Observer>>()
  #heartbeat: ReturnType<typeof setInterval> | undefined
  #openingCount = 0
  #inspecting = 0
  #storageRetiring: Promise<void> | undefined
  readonly #bootstrap = new Map<Record, ReturnType<typeof Promise.withResolvers<void>>>()
  #candidate: {stop: AbortController; task: Promise<CandidateInspection>} | undefined

  constructor(root: string, codeWorkers: number, codeQueue: number, log = Logger.silent(), storageWorkers = 1, idleMs = 0, residentLimit = Infinity) {
    if (![codeWorkers, storageWorkers, codeQueue].every(value => Number.isSafeInteger(value) && value > 0))
      throw new Error('Machine pool requires positive worker and queue counts')
    if (!Number.isSafeInteger(idleMs) || idleMs < 0) throw new Error('Idle residence must be a nonnegative millisecond duration')
    if (residentLimit !== Infinity && (!Number.isSafeInteger(residentLimit) || residentLimit < 1)) throw new Error('Resident machine limit must be a positive integer')
    this.#idleMs = idleMs
    this.#residentLimit = residentLimit
    this.#workers = codeWorkers
    this.#root = root; this.#storage = new FileStorePool(storageWorkers, root, Math.max(256, codeQueue), true); this.#queue = codeQueue; this.#log = log
    this.#layout = journalLayout(root, storageWorkers)
    this.#groups = Array(codeWorkers).fill(undefined)
    this.#retiring = Array(this.#groups.length).fill(undefined)
    this.#runtimeSlots = Array(this.#groups.length).fill(undefined)
  }
  get(id: string): HostUse | undefined {return this.#records.get(id)?.use}

  inspect(path: string, runtime: RuntimeSource, signal: AbortSignal): Promise<CandidateInspection> {
    if (this.#closing || this.#candidate) throw new HTTPError(429, 'Pool candidate inspection is busy')
    if (this.#namespaces.has(this.#layout(path).namespace)) throw new HTTPError(409, 'Original machine writer is still owned')
    const stop = new AbortController()
    const task = inspectRuntime(this.#storage, path, runtime, AbortSignal.any([signal, stop.signal]))
      .finally(() => {if (this.#candidate?.task === task) this.#candidate = undefined; void this.#retireStorage().catch(() => {})})
    this.#candidate = {stop, task}
    return task
  }

  async statistics() {
    const groups = await Promise.all(this.#groups.map(group => group?.statistics()))
    const resident = [...this.#records.values()].filter(record => record.active).length
    return {machines: this.#records.size, resident, sleeping: this.#records.size - resident,
      retiring: this.#retiring.filter(Boolean).length + Number(!!this.#storageRetiring), idleGroups: this.#idleGroups.size, groups,
      restoring: {queued: this.#bootstrap.size, active: this.#inspecting},
      activating: {active: this.#activating, queued: this.#activations.length},
      observations: [...this.#observers.values()].reduce((sum, values) => sum + values.size, 0),
      artifacts: {count: this.#artifacts.size, bytes: [...this.#artifacts.values()].reduce((sum, artifact) => sum + artifact.bytes.byteLength, 0)},
      code: {uses: groups.reduce((sum, group) => sum + (group?.resident?.code.uses ?? 0), 0),
        queued: groups.reduce((sum, group) => sum + (group?.resident?.code.queued ?? 0), 0),
        workers: groups.flatMap(group => group?.resident?.code.workers ?? [])},
      storage: await this.#storage.statistics()}
  }

  open(id: string, start: PooledStart): HostUse {
    if (this.#closing) throw new Error('Host pool is closing')
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('Host activation requires a bounded identity')
    if (this.#records.has(id)) throw new Error('Host activation is already owned; inspect its original use')
    const readable = Promise.withResolvers<HostAnnouncement>(), ready = Promise.withResolvers<HostAnnouncement>()
    const closed = Promise.withResolvers<void>(), released = Promise.withResolvers<void>()
    for (const result of [readable, ready, closed, released]) void result.promise.catch(() => {})
    const record: Record = {id, start: undefined, protection: undefined, artifact: undefined, namespace: undefined, index: this.#records.size % this.#groups.length,
      active: undefined, opening: undefined, inspecting: false, transition: undefined, identity: undefined, wakeAt: undefined,
      readable, ready, closed, released, requests: 0, lastUsed: performance.now(), stopping: false, finished: false,
      use: Object.freeze({readable: readable.promise, ready: ready.promise, closed: closed.promise, released: released.promise,
        close: () => this.#stop(record)})}
    this.#records.set(id, record)
    try {
      const {bundle: input, components: {keyProtection, ...components}, ...options} = start
      if (options.runtime && (!/^sha256:[a-f0-9]{64}$/.test(options.runtime.identity) || !isAbsolute(options.runtime.directory)))
        throw new Error('Runtime source requires an admitted artifact and absolute directory')
      const settings = immutable({...options, components})
      const location = this.#layout(components.state)
      if (this.#namespaces.has(location.namespace)) throw new Error('Machine state is already owned by its logical use')
      record.namespace = location.namespace
      this.#namespaces.set(location.namespace, record.id)
      let key = input instanceof AssemblySource ? this.#sourceKeys.get(input) : undefined
      let artifact = key === undefined ? undefined : this.#artifacts.get(key)
      if (!artifact) {
        // A verified source cannot change between logical machines. Mutable
        // bytes still cross the snapshot boundary on every acquisition.
        const bytes = input instanceof AssemblySource ? input.bundle() : new Uint8Array(input)
        key = createHash('sha256').update(bytes).digest('hex')
        artifact = this.#artifacts.get(key)
        if (!artifact) {
          const shared = new Uint8Array(new SharedArrayBuffer(bytes.byteLength)); shared.set(bytes)
          artifact = {bytes: shared, root: input instanceof AssemblySource ? input.root : new AssemblySource(bytes).root, uses: 0}; this.#artifacts.set(key, artifact)
        }
        if (input instanceof AssemblySource) this.#sourceKeys.set(input, key)
      }
      artifact.uses++; record.artifact = key!
      record.protection = keyProtection && {id: keyProtection.id, seal: keyProtection.seal.bind(keyProtection), open: keyProtection.open.bind(keyProtection)}
      record.start = {...settings, bundle: artifact.bytes, ...(keyProtection ? {protection: keyProtection.id} : {})}
      const served = this.#served.get(runtimeKey(record.start.runtime))
      if (served) served.machines++; else this.#served.set(runtimeKey(record.start.runtime), {runtime: record.start.runtime, machines: 1})
      void this.#begin(record, () => this.#inspectWhenReady(record)).catch(() => {})
    } catch (error) {this.#finish(record, [{status: 'rejected', reason: error}, {status: 'fulfilled', value: undefined}])}
    return record.use
  }

  #group(index: number, runtime?: RuntimeSource): Group {
    if (this.#closing) throw new Error('Host pool is closing')
    const existing = this.#groups[index]
    if (existing) {
      if (existing.runtime !== runtimeKey(runtime)) throw new Error('Compute group belongs to another runtime')
      return existing
    }
    const key = runtimeKey(runtime), prepared = this.#standby.get(key)
    this.#standby.delete(key)
    let group!: Group
    if (prepared?.available) {group = prepared; group.adopt(() => this.#retire(index, group))}
    else {
      if (prepared) void prepared.close().catch(() => {})
      group = new Group(this.#configuration(), this.#storage, this.#log, () => this.#retire(index, group), runtime)
    }
    this.#groups[index] = group
    this.#runtimeSlots[index] = group.runtime
    if (prepared) this.#prepare(key)
    return group
  }

  #retire(index: number, group: Group, idle = false): void {
    if (this.#closing || this.#groups[index] !== group || !group.empty) return
    // An emptied group stays idle for the pool's idle residence, as a machine
    // does: a wake in that window reuses its process instead of paying another
    // start (about 3 CPU-seconds per sparse wake on staging, 2026-10-17). A
    // runtime without machines keeps no process.
    if (!idle && this.#idleMs && this.#serves(group.runtime)) {
      if (!this.#idleGroups.has(group)) {
        const timer = setTimeout(() => {this.#idleGroups.delete(group); this.#retire(index, group, true)}, this.#idleMs)
        timer.unref()
        this.#idleGroups.set(group, timer)
      }
      return
    }
    clearTimeout(this.#idleGroups.get(group)); this.#idleGroups.delete(group)
    this.#groups[index] = undefined
    const stopped: Promise<void> = group.close().then(() => {
      if (this.#retiring[index] === stopped) {this.#retiring[index] = undefined; this.#runtimeSlots[index] = undefined}
      // Prepare first: a prepared group keeps journal storage warm for its wake.
      this.#prepare(group.runtime)
      return this.#retireStorage()
    })
    this.#retiring[index] = stopped
    void stopped.catch(error => {
      this.#failure ??= error
      this.#log.emit('error', 'host.group-release-failed', logError(error))
    })
  }

  #configuration() {return {root: this.#root, codeWorkers: 1, codeQueue: this.#queue, logging: this.#log.configuration}}

  #halt(record: Record): void {
    if (record.stopping) return
    record.stopping = true
    if (!record.start) return
    const key = runtimeKey(record.start.runtime), served = this.#served.get(key)!
    if (--served.machines === 0) this.#served.delete(key)
  }

  #serves(key: string): boolean {return this.#served.has(key)}

  // While a compute slot is free, one fresh process waits for the next wake of
  // that runtime, keeping process start (about 0.8 s, measured 2026-10-15) off
  // the wake path. It exists only while a logical machine of that runtime remains.
  #prepare(key: string): void {
    if (this.#closing || this.#standby.has(key) || this.#runtimeSlots.filter(slot => slot === key).length >= this.#workers) return
    const served = this.#served.get(key)
    if (!served) return
    this.#standby.set(key, new Group(this.#configuration(), this.#storage, this.#log, () => {}, served.runtime))
  }

  #discard(key: string): void {
    // A runtime without machines keeps no idle process either.
    if (!this.#serves(key)) this.#groups.forEach((group, index) => {if (group?.runtime === key) this.#retire(index, group)})
    const prepared = this.#standby.get(key)
    if (!prepared || this.#serves(key)) return
    this.#standby.delete(key)
    void prepared.close().then(() => this.#retireStorage()).catch(() => {})
  }

  #retireStorage(): Promise<void> {
    // A prepared group keeps journal storage warm for the wake it awaits.
    if (this.#openingCount || this.#candidate || this.#groups.some(Boolean) || this.#standby.size || this.#closing) return Promise.resolve()
    if (this.#storageRetiring) return this.#storageRetiring
    const retiring = this.#storage.retireIdle().finally(() => {
      if (this.#storageRetiring === retiring) this.#storageRetiring = undefined
    })
    this.#storageRetiring = retiring
    void retiring.catch(error => {this.#failure ??= error; this.#log.emit('error', 'host.storage-release-failed', logError(error))})
    return retiring
  }

  #begin(record: Record, operation: () => Promise<unknown>): Promise<void> {
    if (record.opening) return record.opening
    this.#openingCount++
    record.opening = Promise.resolve().then(operation).then(() => {}).catch(error => {
      if (!record.active) this.#finish(record, [record.stopping ? {status: 'fulfilled', value: undefined}
        : {status: 'rejected', reason: error}, {status: 'fulfilled', value: undefined}])
      throw error
    }).finally(() => {
      record.opening = undefined; this.#openingCount--
      if (record.stopping && !record.active) this.#finish(record, [{status: 'fulfilled', value: undefined}, {status: 'fulfilled', value: undefined}])
      this.#arm(record); void this.#retireStorage().catch(() => {})
    })
    this.#arm(record)
    return record.opening
  }

  #inspectWhenReady(record: Record): Promise<void> {
    if (record.stopping || this.#closing) return Promise.resolve()
    const pending = Promise.withResolvers<void>()
    this.#bootstrap.set(record, pending); this.#inspectNext()
    return pending.promise
  }

  #inspectNext(): void {
    while (!this.#closing && this.#inspecting < this.#queue && this.#bootstrap.size) {
      const [record, pending] = this.#bootstrap.entries().next().value!
      this.#bootstrap.delete(record); this.#inspecting++
      void this.#restore(record).then(pending.resolve, pending.reject).finally(() => {this.#inspecting--; this.#inspectNext()})
    }
  }

  async #restore(record: Record): Promise<void> {
    const {bundle: _bundle, protection: _protection, ...configuration} = record.start!
    const fingerprint = resumeFingerprint(this.#artifacts.get(record.artifact!)!.root, {...configuration,
      components: {...configuration.components, ...(record.protection ? {keyProtection: record.protection} : {})}})
    record.inspecting = true
    const store = new FileStore(configuration.components.state, {checkpointOnly: true}, this.#storage)
    let point: ReturnType<typeof resumePoint>
    try {point = resumePoint(await store.checkpoint(hostResumeKey), fingerprint, configuration.components.hostedAccount)}
    catch (error) {this.#log.emit('warn', 'host.resume-checkpoint-unavailable', logError(error))}
    finally {
      try {await store.close()} catch (error) {
        this.#finish(record, [{status: 'rejected', reason: error}, {status: 'rejected', reason: error}])
        throw error
      } finally {record.inspecting = false}
    }
    if (record.stopping || this.#closing) return
    if (!point) {
      // Opening has no request to refuse; it waits for room as long as needed.
      await this.#room(record, Infinity)
      try {await this.#activate(record)} finally {this.#reserved--; this.#trim()}
      return
    }
    record.identity = point.machineId; record.wakeAt = point.wakeAt
    const origin = await this.#listen(record.start!.bind)
    if (record.stopping || this.#closing) return
    const published: HostAnnouncement = {machineId: point.machineId, url: origin + '/activations/' + record.id, phase: 'running',
      ...(point.account ? {account: point.account} : {})}
    record.readable.resolve(published); record.ready.resolve(published)
  }

  async #wake(record: Record): Promise<Activation> {
    await record.transition
    while (record.opening) await record.opening
    if (record.stopping || this.#closing) throw new Error('Host use is closing')
    if (record.active) {const active = record.active; await active.readable.promise; return active}
    await this.#room(record, 10_000)
    // The reservation overlaps the new kernel's own count until activation ends.
    try {await this.#begin(record, () => this.#activate(record))}
    finally {this.#reserved--; this.#trim()}
    if (!record.active) throw new Error('Host activation is unavailable')
    return record.active
  }

  // Near the bound, the least recently used idle machines go to sleep in the
  // background, so a wake normally finds room without waiting for a reclaim.
  #trim(): void {
    // Five percent of the bound stays free; small bounds reclaim on demand only.
    const headroom = Math.floor(this.#residentLimit / 20)
    if (!headroom || this.#residentLimit === Infinity) return
    if (this.#trimming || this.#closing || this.#residents + this.#reserved <= this.#residentLimit - headroom) return
    this.#trimming = (async () => {
      while (!this.#closing && this.#residents + this.#reserved > this.#residentLimit - headroom) {
        const victim = this.#idle.take(Infinity)
        if (!victim) return
        if (!await this.reclaim(victim.id)) {this.#schedule(victim); return}
      }
    })().catch(error => {this.#log.emit('warn', 'host.residency-failed', logError(error))}).finally(() => {this.#trimming = undefined})
  }

  #resident(record: Record, active: Activation | undefined): void {
    this.#residents += Number(!!active) - Number(!!record.active)
    if (record.active) {
      const members = this.#members.get(record.active.group)!
      members.delete(record)
      if (!members.size) this.#members.delete(record.active.group)
    }
    if (active) {
      const members = this.#members.get(active.group)
      if (members) members.add(record); else this.#members.set(active.group, new Set([record]))
    }
    record.active = active
  }

  // Requests a group is serving, counting a wake until its kernel is ready.
  #load(group: Group | undefined): number {
    let load = 0
    for (const record of group && this.#members.get(group) || []) load += record.requests + Number(!record.active!.ready)
    return load
  }

  // A kernel beyond the resident bound first returns the least recently used
  // idle machine to sleep. With none idle it waits for one, up to `waitMs`; a
  // refusal ends only that request, never the logical machine.
  async #room(record: Record, waitMs: number): Promise<void> {
    const deadline = performance.now() + waitMs, refused: Record[] = []
    try {
      for (;;) {
        if (this.#residents + this.#reserved < this.#residentLimit) {this.#reserved++; return}
        const victim = this.#idle.take(Infinity)
        if (victim && victim !== record) {
          if (await this.reclaim(victim.id)) continue
          refused.push(victim); continue
        }
        for (const item of refused.splice(0)) this.#schedule(item)
        const remaining = deadline - performance.now()
        if (remaining <= 0 || this.#closing) throw new Error('Machine pool residency is at capacity')
        await new Promise<void>(resolve => {
          const wake = () => {this.#roomWaiters.delete(wake); clearTimeout(timer); resolve()}
          const timer = setTimeout(wake, Math.min(remaining, 2 ** 31 - 1))
          this.#roomWaiters.add(wake)
        })
      }
    } finally {for (const item of refused) this.#schedule(item)}
  }

  // Restoring a machine is CPU and storage work in its group. At most two
  // restores per compute group run at once and later ones wait in arrival
  // order: 64 concurrent restores of 1k-10k-message machines on staging
  // (2026-10-17) exhausted group memory, and held storage event loops past the
  // 30 s journal request bound.
  async #activate(record: Record): Promise<Activation> {
    while (this.#activating >= this.#workers * 2) await new Promise<void>(resolve => this.#activations.push(resolve))
    this.#activating++
    try {return await this.#place(record)}
    finally {this.#activating--; this.#activations.shift()?.()}
  }

  async #place(record: Record): Promise<Activation> {
    const origin = await this.#listen(record.start!.bind)
    // Physical journal placement never selects a compute address space.
    // A wake may borrow another group without moving or reopening its shard.
    const runtime = record.start!.runtime, key = runtimeKey(runtime)
    for (;;) {
      const matching = this.#runtimeSlots.flatMap((runtime, index) => runtime === key ? [index] : [])
      // A live group of this runtime that serves no request takes the wake; a
      // process start costs about 3 CPU-seconds (staging, 2026-10-17), so
      // another starts only when every live group is busy. Among live groups the
      // one with the fewest machines wins: filling the fullest first saved 7–12%
      // more CPU per wake but raised p50 at 5 requests/s from about 4 to 25–31
      // ms in three of four runs, as resident machines waited behind wakes in
      // one event loop.
      let packed: number | undefined
      for (const index of matching) {
        const group = this.#groups[index]
        if (group && !this.#load(group) && (packed === undefined || group.size < this.#groups[packed]!.size)) packed = index
      }
      if (packed !== undefined) record.index = packed
      else if (matching.length < this.#workers) {
        let free = this.#groups.findIndex((group, index) => !group && !this.#retiring[index])
        if (free < 0) {free = this.#groups.length; this.#groups.push(undefined); this.#retiring.push(undefined); this.#runtimeSlots.push(undefined)}
        record.index = free
      } else record.index = matching.reduce((selected, index) => this.#load(this.#groups[index]) < this.#load(this.#groups[selected]) ? index : selected)
      const retiring = this.#retiring[record.index]
      if (!retiring) break
      await retiring
    }
    if (record.stopping || this.#closing) throw new Error('Host use is closing')
    // Selection and registration are one synchronous admission. A cancelled
    // waiter cannot retire an empty group already selected by another waiter.
    const group = this.#group(record.index, runtime)
    clearTimeout(this.#idleGroups.get(group)); this.#idleGroups.delete(group)
    const readable = Promise.withResolvers<HostAnnouncement>(), closed = Promise.withResolvers<void>(), released = Promise.withResolvers<void>()
    void readable.promise.catch(() => {})
    const settled = Promise.allSettled([closed.promise, released.promise])
    const active: Activation = {handle: ++this.#sequence, group, endpoint: undefined, ready: false, hibernating: false, retirement: undefined, readable, closed, released, settled}
    this.#resident(record, active); record.wakeAt = undefined
    void settled.then(async results => {
      readable.reject(new Error('Host activation closed before becoming readable'))
      await record.transition?.catch(() => {})
      if (active.hibernating && !record.stopping && results.every(result => result.status === 'fulfilled')) return
      this.#finish(record, results)
    })
    try {
      group.open(active.handle, record.id, record.artifact!, {...record.start!, bind: 'loopback', clientOrigin: record.start!.clientOrigin ?? origin}, {
        announce: value => {
          if (record.identity !== undefined && record.identity !== value.machineId) {
            closed.reject(new Error('Retained machine identity changed while waking'))
            group.stop(active.handle)
            return
          }
          record.identity = value.machineId; active.endpoint = value
          const published = {...value, url: origin + '/activations/' + record.id}
          readable.resolve(published); record.readable.resolve(published)
          for (const observer of this.#observers.get(record) ?? []) observer.wake()
          if (value.phase === 'running') {
            active.ready = true; record.lastUsed = performance.now(); record.ready.resolve(published); this.#arm(record)
          }
        },
        closed: error => {error ? closed.reject(error) : closed.resolve()},
        released: error => {error ? released.reject(error) : released.resolve()},
        ...(record.protection ? {protection: record.protection} : {}),
      })
    } catch (error) {closed.reject(error); released.resolve()}
    await readable.promise
    return active
  }

  #finish(record: Record, results: Completion): void {
    if (record.finished) return
    record.finished = true; this.#halt(record)
    for (const observer of this.#observers.get(record) ?? []) observer.close()
    const failure = results[0].status === 'rejected' ? results[0].reason : undefined
    const release = results[1].status === 'rejected' ? results[1].reason : undefined
    record.readable.reject(failure ?? new Error('Host use closed before becoming readable'))
    record.ready.reject(failure ?? new Error('Host use closed before initialization completed'))
    if (failure !== undefined) record.closed.reject(failure); else record.closed.resolve()
    if (release !== undefined) record.released.reject(release)
    else {
      this.#records.delete(record.id); this.#resident(record, undefined)
      this.#discard(runtimeKey(record.start?.runtime))
      if (record.namespace && this.#namespaces.get(record.namespace) === record.id) this.#namespaces.delete(record.namespace)
      if (record.artifact) {
        const held = this.#artifacts.get(record.artifact)!
        if (--held.uses === 0) this.#artifacts.delete(record.artifact)
      }
      record.start = undefined; record.protection = undefined; record.artifact = undefined; record.namespace = undefined
      record.released.resolve()
    }
    this.#arm(record)
  }

  #stop(record: Record): Promise<void> {
    if (!record.stopping) {
      this.#halt(record)
      this.#arm(record)
      if (record.active) {
        try {record.active.group.stop(record.active.handle)}
        catch (error) {record.active.closed.reject(error); record.active.released.reject(error)}
      } else if (!record.inspecting) this.#finish(record, [{status: 'fulfilled', value: undefined}, {status: 'fulfilled', value: undefined}])
      const queued = this.#bootstrap.get(record)
      if (queued) {this.#bootstrap.delete(record); queued.resolve()}
    }
    return record.released.promise
  }

  reclaim(id: string): Promise<boolean> {
    const record = this.#records.get(id), active = record?.active
    if (!record || !active?.ready || record.stopping || this.#closing || record.requests || record.transition || record.opening)
      return Promise.resolve(false)
    active.hibernating = true
    const transition = Promise.resolve().then(async () => {
      const accepted = await active.group.reclaim(active.handle)
      if (!accepted) {active.hibernating = false; record.lastUsed = performance.now(); return false}
      const results = await active.settled
      const failure = results.find(result => result.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
      this.#resident(record, undefined); record.wakeAt = accepted.wakeAt
      return true
    }).finally(() => {record.transition = undefined; this.#arm(record)})
    record.transition = transition; active.retirement = transition
    this.#arm(record)
    return transition
  }

  #due(record: Record, now: number): number {
    if (record.stopping || record.transition || record.opening) return Infinity
    if (!record.active && record.wakeAt !== undefined) return now + record.wakeAt - Date.now()
    if (this.#idleMs && record.active?.ready && !record.requests) return record.lastUsed + this.#idleMs
    return Infinity
  }

  #arm(changed?: Record): void {
    if (this.#closing) return
    if (changed) this.#schedule(changed)
    for (const wake of [...this.#roomWaiters]) wake()
    const now = performance.now()
    // Idle residence uses a monotonic clock; retained schedules use wall time.
    // Clock changes adjust the earliest wall deadline without visiting machines.
    let deadline = Math.min(this.#idle.next, now + this.#scheduled.next - Date.now())
    if (!Number.isFinite(deadline)) {
      clearTimeout(this.#timer); this.#timer = undefined; this.#deadline = Infinity
      return
    }
    deadline = Math.min(deadline, now + 60000)
    if (deadline >= this.#deadline) return
    clearTimeout(this.#timer); this.#deadline = deadline
    this.#timer = setTimeout(() => {
      this.#timer = undefined; this.#deadline = Infinity
      // One automatic transition per existing process group. A slow storage
      // release cannot hold another group's due work, and a wake storm never
      // starts a second maintenance task in the same scheduling domain.
      const due = new Map<number, Set<Record>>()
      const collect = (record: Record) => {
        const pending = this.#maintenance.get(record.index)?.pending
        if (pending) {pending.add(record); return}
        const queue = due.get(record.index) ?? new Set<Record>()
        queue.add(record); due.set(record.index, queue)
      }
      let record: Record | undefined
      const now = performance.now(), wall = Date.now()
      while ((record = this.#idle.take(now)) !== undefined) collect(record)
      while ((record = this.#scheduled.take(wall)) !== undefined) collect(record)
      for (const [index, records] of due) {
        const pending = new Set(records)
        const task = Promise.resolve().then(async () => {
          for (const record of records) {
            if (this.#closing) break
            const now = performance.now()
            if (this.#due(record, now) > now) continue
            try {
              if (!record.active) await this.#wake(record)
              else await this.reclaim(record.id)
            } catch (error) {
              this.#log.emit('warn', 'host.residency-failed', {...logError(error), targetId: record.id})
            }
          }
        }).finally(() => {
          if (this.#maintenance.get(index)?.task === task) this.#maintenance.delete(index)
          for (const record of pending) this.#schedule(record)
          this.#arm()
        })
        this.#maintenance.set(index, {task, pending})
      }
      this.#arm()
    }, Math.max(1, deadline - now))
    this.#timer.unref()
  }

  #schedule(record: Record): void {
    this.#idle.delete(record); this.#scheduled.delete(record)
    if (record.stopping || record.transition || record.opening || this.#closing) return
    const maintenance = this.#maintenance.get(record.index)
    if (maintenance) {maintenance.pending.add(record); return}
    if (!record.active && record.wakeAt !== undefined) this.#scheduled.set(record, record.wakeAt)
    else if (this.#idleMs && record.active?.ready && !record.requests) this.#idle.set(record, record.lastUsed + this.#idleMs)
  }

  #listen(bind: PooledStart['bind'] = 'loopback'): Promise<string> {
    if (this.#listener && this.#bind !== bind) return Promise.reject(new Error('Shared listener bind differs'))
    if (!this.#listener) {
      this.#bind = bind
      this.#listener = new Listener(async (request, response, port) => {
        try {checkHost(request, port)} catch (error) {
          response.writeHead((error as HTTPError).status, {'content-type': 'application/json', 'cache-control': 'no-store'})
            .end(JSON.stringify({error: (error as Error).message}))
          return
        }
        const match = /^\/activations\/([a-zA-Z0-9_-]{1,128})(\/[^#]*)$/.exec(request.url ?? '')
        const record = match && this.#records.get(match[1]!)
        if (!record || record.stopping || this.#closing) {
          response.writeHead(this.#closing ? 503 : 404, {'content-type': 'application/json', 'cache-control': 'no-store'}).end('{"error":"Machine activation is unavailable"}')
          return
        }
        try {
          if (checkOrigin(request, response, port, match![2]!, record.start!.clientOrigin ?? `http://127.0.0.1:${port}`)) return
          if (request.method !== 'GET' || !authorizationCallback(match![2]!)) checkBearer(request, record.start!.token)
        } catch (error) {
          if (!(error instanceof HTTPError)) throw error
          response.writeHead(error.status, {'content-type': 'application/json', 'cache-control': 'no-store'})
            .end(JSON.stringify({error: error.message}))
          return
        }
        const finish = this.#hold(record)
        response.once('close', finish); response.once('finish', finish)
        try {
          const active = await this.#wake(record)
          if (!response.destroyed) {
            const path = new URL(match![2]!, active.endpoint!.url).pathname
            if (request.method === 'GET' && !request.headers['transfer-encoding']
              && (!request.headers['content-length'] || request.headers['content-length'] === '0')
              && (path === '/observations' || /^\/(?:machine|(?:resources|ports)\/[^/]+)\/events$/.test(path)))
              await this.#observe(record, request, response, active, finish, path.startsWith('/ports/'))
            else await this.#forward(request, response, active.endpoint!.url)
          }
        } catch (error) {
          this.#log.emit('warn', 'host.wake-failed', {...logError(error), targetId: record.id})
          if (!response.headersSent) response.writeHead(503, {'content-type': 'application/json', 'cache-control': 'no-store'}).end('{"error":"Machine activation is unavailable"}')
          else response.destroy()
        } finally {
          response.off('close', finish); response.off('finish', finish)
          finish()
        }
      }, bind, 0)
      this.#listening = this.#listener.listen()
      void this.#listener.closed.catch(error => {this.#failure = error; void this.close().catch(() => {})})
      void this.#listening.catch(error => {this.#failure = error; this.#log.emit('error', 'host.listener-failed', logError(error))})
    }
    return this.#listening!
  }

  #hold(record: Record): () => void {
    record.requests++
    this.#arm(record)
    let held = true
    return () => {
      if (!held) return
      held = false; record.requests--; record.lastUsed = performance.now(); this.#arm(record)
    }
  }

  // A logical subscription waits here while its execution kernel is absent.
  // It resumes only after another admitted operation wakes that same machine.
  async #observe(record: Record, request: IncomingMessage, response: ServerResponse, active: Activation,
    initialRelease: () => void, port: boolean): Promise<void> {
    const cancellation = new AbortController(), signal = cancellation.signal
    let notification = Promise.withResolvers<void>(), cursor: string | undefined
    const wake = () => {const previous = notification; notification = Promise.withResolvers<void>(); previous.resolve()}
    const close = () => {cancellation.abort(); wake(); response.destroy()}
    const observer: Observer = {response, wake, close}, observers = this.#observers.get(record) ?? new Set<Observer>()
    observers.add(observer); this.#observers.set(record, observers)
    response.once('close', close); request.once('aborted', close)
    if (!this.#heartbeat) {
      this.#heartbeat = setInterval(() => {
        for (const observers of this.#observers.values()) for (const {response, close} of observers) {
          if (response.headersSent && !response.destroyed && !response.writableEnded && !response.writableLength) {
            try {response.write(': keep-alive\n\n')} catch {close()}
          }
        }
      }, 5000)
      this.#heartbeat.unref()
    }
    let first = true
    try {
      for (;;) {
        signal.throwIfAborted()
        const release = first ? initialRelease : this.#hold(record)
        first = false
        try {
          await this.#eventForward(request, response, active.endpoint!.url, signal, port, cursor, value => {cursor = value}, release)
          response.end()
          return
        } catch (error) {
          if (signal.aborted) return
          // Socket loss alone never means successful hibernation. Wait for
          // the exact activation's positive release, including its writer.
          if (!active.retirement || !await active.retirement) throw error
        } finally {release()}
        for (;;) {
          signal.throwIfAborted()
          const changed = notification.promise, next = record.active
          if (next && next !== active && !next.hibernating) {
            await next.readable.promise
            active = next
            break
          }
          await changed
        }
      }
    } finally {
      cancellation.abort(); wake()
      response.off('close', close); request.off('aborted', close)
      observers.delete(observer)
      if (!observers.size) this.#observers.delete(record)
      if (!this.#observers.size) {clearInterval(this.#heartbeat); this.#heartbeat = undefined}
    }
  }

  async #eventForward(request: IncomingMessage, response: ServerResponse, endpoint: string, signal: AbortSignal,
    port: boolean, cursor: string | undefined, advance: (cursor: string) => void, observed: () => void): Promise<void> {
    const target = new URL(request.url!, endpoint)
    const headers: OutgoingHttpHeaders = {...request.headers, host: target.host, connection: 'keep-alive', [observationBridge]: '1'}
    if (port && cursor !== undefined) {
      target.searchParams.set('after', cursor)
      delete headers['last-event-id']
    }
    const upstream = httpRequest(target, {method: 'GET', headers, agent: this.#agent, signal})
    // IncomingMessage carries stream failures after headers. Keep a request
    // error listener too so cancellation never becomes an uncaught event.
    upstream.on('error', () => {})
    const opened = once(upstream, 'response', {signal}) as Promise<[IncomingMessage]>
    upstream.end()
    let incoming: IncomingMessage | undefined
    const write = async (bytes: string | Uint8Array) => {
      signal.throwIfAborted()
      if (!response.write(bytes)) await once(response, 'drain', {signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])})
    }
    try {
      const [received] = await opened
      incoming = received
      const events = incoming.statusCode === 200 && /^text\/event-stream(?:;|$)/i.test(String(incoming.headers['content-type']))
        && !incoming.headers['content-encoding']
      if (!response.headersSent) response.writeHead(incoming.statusCode ?? 502, incoming.headers)
      else if (!events) throw new Error('Machine observation could not resume')
      if (!events) {
        for await (const bytes of incoming) await write(bytes)
        return
      }
      for await (const frame of readEvents(incoming, port ? 20_971_520 : 2_097_152)) {
        if ('comment' in frame && frame.comment === observationReady) observed()
        else {
          if ('event' in frame && port && (frame.event.id === undefined || !/^\d+$/.test(frame.event.id)
            || !Number.isSafeInteger(Number(frame.event.id)) || cursor !== undefined && Number(frame.event.id) < Number(cursor)))
            throw new Error('Machine observation cursor is invalid')
          await write(eventText(frame))
          if ('event' in frame && port) {cursor = frame.event.id!; advance(cursor)}
        }
      }
    } finally {incoming?.destroy(); upstream.destroy()}
  }

  #forward(request: IncomingMessage, response: ServerResponse, endpoint: string): Promise<void> {
    return new Promise(resolve => {
      const target = new URL(request.url ?? '/', endpoint)
      const headers: OutgoingHttpHeaders = {...request.headers, host: target.host, connection: 'keep-alive'}
      delete headers[observationBridge]
      // A pooled connection can meet a machine listener that closed as the
      // machine slept. A safe request without a body that failed on a reused
      // connection before any response is sent once more on a fresh one.
      const safe = ['GET', 'HEAD'].includes(request.method ?? '') && !request.headers['transfer-encoding']
        && (!request.headers['content-length'] || request.headers['content-length'] === '0')
      let ended = false, complete = false, upstream: ReturnType<typeof httpRequest>
      const finish = () => {if (!ended) {ended = true; if (!complete) upstream.destroy(); resolve()}}
      const failure = () => {
        if (ended || response.destroyed || response.writableEnded) {finish(); return}
        if (!response.headersSent) response.writeHead(502, {'content-type': 'application/json', 'cache-control': 'no-store'}).end('{"error":"Machine transport is unavailable"}')
        else response.destroy()
        finish()
      }
      const send = (retry: boolean) => {
        let responded = false
        upstream = httpRequest(target, {method: request.method, headers, agent: retry ? this.#agent : false})
        upstream.on('error', () => {
          if (retry && safe && !responded && upstream.reusedSocket && !ended && !response.headersSent) {send(false); return}
          failure()
        })
        upstream.once('response', incoming => {
          responded = true
          response.writeHead(incoming.statusCode ?? 502, incoming.headers)
          incoming.once('end', () => {complete = true}); incoming.once('error', failure); incoming.pipe(response)
        })
        if (safe) upstream.end(); else request.pipe(upstream)
      }
      request.once('aborted', finish); response.once('close', finish); response.once('finish', finish)
      send(true)
    })
  }

  close(): Promise<void> {
    return this.#closing ??= (async () => {
      const candidate = this.#candidate
      candidate?.stop.abort()
      clearTimeout(this.#timer); clearInterval(this.#heartbeat)
      for (const timer of this.#idleGroups.values()) clearTimeout(timer)
      this.#idleGroups.clear()
      this.#idle.clear(); this.#scheduled.clear()
      for (const observers of this.#observers.values()) for (const observer of observers) observer.close()
      const results = await Promise.allSettled([...this.#records.values()].map(record => record.use.close()).concat([...this.#maintenance.values()].map(value => value.task), candidate ? [candidate.task.then(() => {})] : []))
      const groups = await Promise.allSettled([...this.#retiring.filter((value): value is Promise<void> => !!value),
        ...this.#groups.flatMap(group => group ? [group.close()] : []), ...[...this.#standby.values()].map(group => group.close())])
      this.#standby.clear()
      try {await this.#storage.close()} catch (reason) {results.push({status: 'rejected', reason})}
      this.#agent.destroy()
      if (this.#listener) try {await this.#listener.close()} catch (reason) {results.push({status: 'rejected', reason})}
      const failures = [...results, ...groups].flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (this.#failure) failures.push(this.#failure)
      if (failures.length) throw new AggregateError(failures, 'Host pool cleanup is unconfirmed')
    })()
  }
}
