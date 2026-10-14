import {JavaScriptPool} from '../adapters/code/pool.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool, type StorePool} from '../adapters/stores/pool.ts'
import {Logger, logError} from '../utils/log.ts'
import {Listener} from '../server/listener.ts'
import {observationBridge} from '../server/channel.ts'
import {address} from '../machine/memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {AssemblySource} from './assembly.ts'
import type {Host} from './host.ts'
import {runHost, type HostAnnouncement, type HostStart, type HostRun} from './run-host.ts'

export type HostUse = HostRun & Readonly<{
  readable: Promise<HostAnnouncement>
  ready: Promise<HostAnnouncement>
  close(): Promise<void>
}>
export type PooledStart = Omit<HostStart, 'components' | 'port'> & Readonly<{components: Omit<HostStart['components'], 'codePool'>}>
type Entry = {use: HostUse; host?: Host; ready: boolean; requests: number; state: string; fingerprint: string; identity?: string; account: HostAnnouncement['account']}
export type HostResumePoint = Readonly<{machineId: string; wakeAt?: number; account?: NonNullable<HostAnnouncement['account']>}>
const resumeKey = 'host-resume'
function resumeFingerprint(start: PooledStart): string {
  const {bundle, token: _token, bind: _bind, clientOrigin: _origin, components: {keyProtection, ...components}, ...settings} = start
  const source = bundle instanceof AssemblySource ? bundle : new AssemblySource(bundle)
  return address({source: source.root, components, settings, protection: keyProtection?.id ?? null})
}

// A worker contains only live kernels and their original resource owners.
// The coordinator retains dormant identities and decides when to activate them.
export class ResidentHosts {
  readonly #code: JavaScriptPool
  readonly #storage: StorePool
  readonly #ownedStorage: FileStorePool | undefined
  readonly #hosts = new Map<string, Entry>()
  readonly #log: Logger
  #listener: Listener | undefined
  #listening: Promise<string> | undefined
  #bind: HostStart['bind']
  #failure: unknown
  #closing: Promise<void> | undefined

  constructor(storageRoot: string, codeWorkers: number, codeQueue: number, log = Logger.silent(), storageWorkers = 1, storage?: StorePool) {
    this.#code = new JavaScriptPool(codeWorkers, codeQueue)
    this.#ownedStorage = storage ? undefined : new FileStorePool(storageWorkers, storageRoot, Math.max(256, codeQueue))
    this.#storage = storage ?? this.#ownedStorage!
    this.#log = log
  }
  get(id: string): HostUse | undefined {return this.#hosts.get(id)?.use}
  async statistics() {
    const [code, storage = []] = await Promise.all([this.#code.statistics(), this.#ownedStorage?.statistics()])
    return {machines: this.#hosts.size, code, storage}
  }

  // A disposable scheduling hint, valid only at its exact durable History head.
  // Reading it cannot hydrate, run or grant anything to the machine.
  async resumePoint(start: PooledStart): Promise<HostResumePoint | undefined> {
    if (this.#closing) throw new Error('Host pool is closing')
    const fingerprint = resumeFingerprint(start)
    const store = new FileStore(start.components.state, {checkpointOnly: true}, this.#storage)
    try {
      const saved = await store.checkpoint(resumeKey), point = saved?.value
      if (!isObject(point) || !hasKeys(point, ['version', 'fingerprint', 'machineId'], ['wakeAt', 'account'])
        || point.version !== 1 || point.fingerprint !== fingerprint
        || typeof point.machineId !== 'string' || point.machineId !== saved!.machineId || !/^[a-zA-Z0-9-]{1,128}$/.test(point.machineId)
        || point.wakeAt !== undefined && (typeof point.wakeAt !== 'number' || !Number.isSafeInteger(point.wakeAt) || point.wakeAt < 0)) return
      const account = start.components.hostedAccount
      if (account ? point.account === undefined || address(point.account) !== address(account) : point.account !== undefined) return
      return {machineId: point.machineId, ...(point.wakeAt === undefined ? {} : {wakeAt: point.wakeAt}), ...(account ? {account} : {})}
    } finally {await store.close()}
  }

  open(id: string, start: Omit<PooledStart, 'bundle'> & Pick<HostStart, 'bundle'>): HostUse {
    if (this.#closing) throw new Error('Host pool is closing')
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('Host activation requires a bounded identity')
    if (this.#hosts.has(id)) throw new Error('Host activation is already owned; inspect its original use')
    const cancellation = new AbortController(), readable = Promise.withResolvers<HostAnnouncement>(), ready = Promise.withResolvers<HostAnnouncement>()
    void readable.promise.catch(() => {}); void ready.promise.catch(() => {})
    const execution = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const closed = execution.promise.then(() => {
      readable.reject(new Error('Host activation closed before becoming readable'))
      ready.reject(new Error('Host activation closed before initialization completed'))
    }, error => {readable.reject(error); ready.reject(error); throw error})
    const released = release.promise.then(() => {if (this.#hosts.get(id) === entry) this.#hosts.delete(id)})
    void closed.catch(() => {}); void released.catch(() => {})
    const entry: Entry = {ready: false, requests: 0, account: undefined, state: start.components.state, fingerprint: resumeFingerprint(start), use: Object.freeze({readable: readable.promise, ready: ready.promise, closed, released,
      close: () => {cancellation.abort(); return released}})}
    this.#hosts.set(id, entry)
    const run = runHost({...start, components: {...start.components, codePool: this.#code}}, cancellation.signal, value => {
      entry.identity = value.machineId
      readable.resolve(value)
      if (value.phase === 'running') {entry.ready = true; entry.account = value.account; ready.resolve(value)}
    }, this.#log, () => new FileStore(start.components.state, {}, this.#storage), host => {
      entry.host = host
      return this.#serve(id, host, start.bind)
    })
    void run.closed.then(execution.resolve, execution.reject)
    void run.released.then(release.resolve, release.reject)
    return entry.use
  }

  async reclaim(id: string): Promise<Readonly<{wakeAt?: number}> | undefined> {
    const entry = this.#hosts.get(id)
    if (!entry?.host || !entry.ready || entry.requests || this.#closing) return undefined
    const accepted = await entry.host.hibernate()
    if (!accepted) return undefined
    await entry.use.released
    await entry.use.closed
    const store = new FileStore(entry.state, {}, this.#storage)
    try {
      await store.checkpoint(resumeKey, {version: 1, fingerprint: entry.fingerprint, machineId: entry.identity!, ...accepted,
        ...(entry.account ? {account: entry.account} : {})})
    } catch (error) {
      // A missing hint forces ordinary recovery. It cannot erase accepted work
      // or turn an uncertain external operation into a replayable one.
      this.#log.emit('warn', 'host.resume-checkpoint-failed', logError(error))
    } finally {await store.close()}
    return accepted
  }

  #serve(id: string, host: Host, bind: HostStart['bind']): Promise<string> {
    bind ??= 'loopback'
    if (this.#listener && this.#bind !== bind) return Promise.reject(new Error('Shared listener bind differs'))
    if (!this.#listener) {
      this.#bind = bind
      this.#listener = new Listener(async (request, response, port) => {
        const match = /^\/activations\/([a-zA-Z0-9_-]{1,128})(\/[^#]*)$/.exec(request.url ?? '')
        const entry = match && this.#hosts.get(match[1]!)
        if (!entry?.host || this.#closing) {
          response.writeHead(this.#closing ? 503 : 404, {'content-type': 'application/json', 'cache-control': 'no-store'})
            .end('{"error":"Machine activation is unavailable"}')
          return
        }
        entry.requests++
        let ended = false
        const done = () => {
          if (ended) return
          ended = true; entry.requests--
          response.off('finish', done); response.off('close', done)
        }
        response.once('finish', done); response.once('close', done)
        await entry.host.server.handle(request, response, {port, path: match![2]!,
          ...(request.headers[observationBridge] === '1' ? {observed: done} : {})})
      }, bind, 0)
      this.#listening = this.#listener.listen()
      void this.#listening.catch(error => {this.#failure = error; this.#log.emit('error', 'host.listener-failed', logError(error))})
      void this.#listener.closed.catch(error => {this.#failure = error; void this.close().catch(() => {})})
    }
    return host.open(async () => {
      const address = await this.#listening!
      if (this.#closing) throw new Error('Host pool is closing')
      return address + '/activations/' + id
    })
  }

  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      const results = await Promise.allSettled([...this.#hosts.values()].map(entry => entry.use.close()))
      if (this.#listener) try {await this.#listener.close()} catch (reason) {results.push({status: 'rejected', reason})}
      try {await this.#code.close()} catch (reason) {results.push({status: 'rejected', reason})}
      try {await this.#ownedStorage?.close()} catch (reason) {results.push({status: 'rejected', reason})}
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (this.#failure) failures.push(this.#failure)
      if (failures.length) throw new AggregateError(failures, 'Host pool cleanup is unconfirmed')
    })
  }
}
