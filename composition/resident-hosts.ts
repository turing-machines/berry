import {JavaScriptPool} from '../adapters/code/pool.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {Logger, logError} from '../utils/log.ts'
import {Listener} from '../server/listener.ts'
import type {Host} from './host.ts'
import {immutable} from '../machine/memory/value.ts'
import {createHash} from 'node:crypto'
import {runHost, type HostAnnouncement, type HostStart, type HostRun} from './run-host.ts'

export type HostUse = HostRun & Readonly<{
  readable: Promise<HostAnnouncement>
  ready: Promise<HostAnnouncement>
  close(): Promise<void>
}>
export type PooledStart = Omit<HostStart, 'components' | 'port'> & Readonly<{components: Omit<HostStart['components'], 'codePool'>}>
type Completion = readonly [PromiseSettledResult<void>, PromiseSettledResult<void>]
type Activation = {
  host?: Host
  readable: ReturnType<typeof Promise.withResolvers<HostAnnouncement>>
  completed: Promise<Completion>
  cancel: AbortController
  ready: boolean
  hibernating: boolean
}
type Entry = {
  id: string
  start: PooledStart
  artifact: string
  use: HostUse
  readable: ReturnType<typeof Promise.withResolvers<HostAnnouncement>>
  ready: ReturnType<typeof Promise.withResolvers<HostAnnouncement>>
  closed: ReturnType<typeof Promise.withResolvers<void>>
  released: ReturnType<typeof Promise.withResolvers<void>>
  current: Activation | undefined
  transition: Promise<boolean> | undefined
  identity?: string
  wakeAt: number | undefined
  requests: number
  lastUsed: number
  stopping: boolean
  finished: boolean
}

// Logical uses outlive disposable kernel activations. Only joined writer and
// component release permits a later activation to open the same retained state.
export class ResidentHosts {
  readonly #code: JavaScriptPool
  readonly #storage: FileStorePool
  readonly #hosts = new Map<string, Entry>()
  readonly #bundles = new Map<string, {bytes: Uint8Array; uses: number}>()
  readonly #log: Logger
  readonly #idleMs: number
  #listener: Listener | undefined
  #listening: Promise<string> | undefined
  #bind: HostStart['bind']
  #failure: unknown
  #closing: Promise<void> | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #deadline = Infinity
  #sweeping = false

  constructor(storageRoot: string, codeWorkers: number, codeQueue: number, log = Logger.silent(), storageWorkers = 1, idleMs = 0) {
    if (!Number.isSafeInteger(idleMs) || idleMs < 0) throw new Error('Idle residence must be a nonnegative millisecond duration')
    this.#code = new JavaScriptPool(codeWorkers, codeQueue)
    this.#storage = new FileStorePool(storageWorkers, storageRoot, Math.max(256, codeQueue))
    this.#log = log; this.#idleMs = idleMs
  }

  get(id: string): HostUse | undefined {return this.#hosts.get(id)?.use}

  async statistics() {
    const [code, storage] = await Promise.all([this.#code.statistics(), this.#storage.statistics()])
    const resident = [...this.#hosts.values()].filter(entry => entry.current).length
    return {machines: this.#hosts.size, resident, sleeping: this.#hosts.size - resident,
      artifacts: {count: this.#bundles.size, bytes: [...this.#bundles.values()].reduce((sum, held) => sum + held.bytes.byteLength, 0)}, code, storage}
  }

  open(id: string, start: PooledStart): HostUse {
    if (this.#closing) throw new Error('Host pool is closing')
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('Host activation requires a bounded identity')
    if (this.#hosts.has(id)) throw new Error('Host activation is already owned; inspect its original use')
    const {bundle, components: {keyProtection, ...components}, ...settings} = start
    const configuration = immutable({...settings, components}), bytes = new Uint8Array(bundle)
    const artifact = createHash('sha256').update(bytes).digest('hex')
    let held = this.#bundles.get(artifact)
    if (!held) {held = {bytes, uses: 0}; this.#bundles.set(artifact, held)}
    held.uses++
    const captured = {...configuration, bundle: held.bytes,
      components: {...immutable(components), ...(keyProtection ? {keyProtection: {id: keyProtection.id,
        seal: keyProtection.seal.bind(keyProtection), open: keyProtection.open.bind(keyProtection)}} : {})}}
    const readable = Promise.withResolvers<HostAnnouncement>(), ready = Promise.withResolvers<HostAnnouncement>()
    const closed = Promise.withResolvers<void>(), released = Promise.withResolvers<void>()
    for (const value of [readable, ready, closed, released]) void value.promise.catch(() => {})
    const entry: Entry = {id, start: captured, artifact, readable, ready, closed, released, requests: 0,
      current: undefined, transition: undefined, wakeAt: undefined,
      lastUsed: performance.now(), stopping: false, finished: false,
      use: Object.freeze({readable: readable.promise, ready: ready.promise, closed: closed.promise, released: released.promise,
        close: () => this.#stop(entry)})}
    this.#hosts.set(id, entry)
    void this.#wake(entry).catch(() => {})
    return entry.use
  }

  async #wake(entry: Entry): Promise<Activation> {
    await entry.transition
    if (entry.stopping || this.#closing) throw new Error('Host use is closing')
    if (entry.current) {await entry.current.readable.promise; return entry.current}
    const cancel = new AbortController(), readable = Promise.withResolvers<HostAnnouncement>()
    void readable.promise.catch(() => {})
    const activation: Activation = {cancel, readable, ready: false, hibernating: false, completed: undefined!}
    entry.current = activation; entry.wakeAt = undefined
    const run = runHost({...entry.start, components: {...entry.start.components, codePool: this.#code}}, cancel.signal, value => {
      if (entry.identity !== undefined && entry.identity !== value.machineId) throw new Error('Retained machine identity changed while waking')
      entry.identity = value.machineId
      readable.resolve(value); entry.readable.resolve(value)
      if (value.phase === 'running') {
        activation.ready = true; entry.lastUsed = performance.now(); entry.ready.resolve(value); this.#arm(entry)
      }
    }, this.#log, () => new FileStore(entry.start.components.state, {}, this.#storage), host => {
      activation.host = host
      return this.#serve(entry, host)
    })
    activation.completed = Promise.allSettled([run.closed, run.released])
    void activation.completed.then(async results => {
      readable.reject(new Error('Host activation closed before becoming readable'))
      await entry.transition?.catch(() => {})
      if (activation.hibernating && !entry.stopping && results.every(result => result.status === 'fulfilled')) return
      this.#finish(entry, results)
    })
    await readable.promise
    return activation
  }

  #finish(entry: Entry, results: Completion): void {
    if (entry.finished) return
    entry.finished = true; entry.stopping = true
    const failure = results[0].status === 'rejected' ? results[0].reason : undefined
    const release = results[1].status === 'rejected' ? results[1].reason : undefined
    entry.readable.reject(failure ?? new Error('Host use closed before becoming readable'))
    entry.ready.reject(failure ?? new Error('Host use closed before initialization completed'))
    if (failure !== undefined) entry.closed.reject(failure); else entry.closed.resolve()
    if (release !== undefined) entry.released.reject(release)
    else {
      this.#hosts.delete(entry.id); entry.current = undefined
      const held = this.#bundles.get(entry.artifact)!
      if (--held.uses === 0) this.#bundles.delete(entry.artifact)
      entry.released.resolve()
    }
    this.#arm(entry)
  }

  #stop(entry: Entry): Promise<void> {
    if (!entry.stopping) {
      entry.stopping = true
      const activation = entry.current
      if (activation) activation.cancel.abort()
      else this.#finish(entry, [{status: 'fulfilled', value: undefined}, {status: 'fulfilled', value: undefined}])
    }
    return entry.released.promise
  }

  // The outer owner can request reclamation; the kernel and resource owners
  // decide eligibility under the same admission fence as new accepted work.
  reclaim(id: string): Promise<boolean> {
    const entry = this.#hosts.get(id), activation = entry?.current
    if (!entry || !activation?.host || !activation.ready || entry.stopping || this.#closing || entry.requests || entry.transition)
      return Promise.resolve(false)
    const host = activation.host
    activation.hibernating = true
    const transition = Promise.resolve().then(async () => {
      const accepted = await host.hibernate()
      if (!accepted) {activation.hibernating = false; entry.lastUsed = performance.now(); return false}
      const results = await activation.completed
      const failure = results.find(result => result.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
      entry.current = undefined; entry.wakeAt = accepted.wakeAt
      return true
    }).finally(() => {entry.transition = undefined; this.#arm(entry)})
    entry.transition = transition
    return transition
  }

  #arm(changed?: Entry): void {
    if (this.#closing || this.#sweeping) return
    const now = performance.now()
    const due = (entry: Entry) => {
      if (entry.stopping || entry.transition) return Infinity
      if (!entry.current && entry.wakeAt !== undefined) return now + entry.wakeAt - Date.now()
      if (this.#idleMs && entry.current?.ready && !entry.requests) return entry.lastUsed + this.#idleMs
      return Infinity
    }
    let deadline = changed ? due(changed) : Infinity
    if (!changed) for (const entry of this.#hosts.values()) deadline = Math.min(deadline, due(entry))
    if (!Number.isFinite(deadline)) return
    deadline = Math.min(deadline, now + 60000)
    if (deadline >= this.#deadline) return
    clearTimeout(this.#timer)
    this.#deadline = deadline
    this.#timer = setTimeout(() => {
      this.#timer = undefined; this.#deadline = Infinity
      this.#sweeping = true
      void (async () => {
        for (const entry of this.#hosts.values()) {
          if (this.#closing) break
          try {
            if (!entry.current && entry.wakeAt !== undefined && entry.wakeAt <= Date.now()) await this.#wake(entry)
            else if (this.#idleMs && entry.current?.ready && entry.lastUsed + this.#idleMs <= performance.now()) await this.reclaim(entry.id)
          } catch (error) {this.#log.emit('warn', 'host.residency-failed', {...logError(error), targetId: entry.id})}
        }
      })().finally(() => {this.#sweeping = false; this.#arm()})
    }, Math.max(1, deadline - now))
    this.#timer.unref()
  }

  #serve(entry: Entry, host: Host): Promise<string> {
    const bind = entry.start.bind ?? 'loopback'
    if (this.#listener && this.#bind !== bind) return Promise.reject(new Error('Shared listener bind differs'))
    if (!this.#listener) {
      this.#bind = bind
      this.#listener = new Listener(async (request, response, port) => {
        const match = /^\/activations\/([a-zA-Z0-9_-]{1,128})(\/[^#]*)$/.exec(request.url ?? '')
        const target = match && this.#hosts.get(match[1]!)
        if (!target || target.stopping || this.#closing) {
          response.writeHead(this.#closing ? 503 : 404, {'content-type': 'application/json', 'cache-control': 'no-store'})
            .end('{"error":"Machine activation is unavailable"}')
          return
        }
        target.requests++
        let finished = false
        const finish = () => {
          if (finished) return
          finished = true; target.requests--; target.lastUsed = performance.now(); this.#arm(target)
          response.off('close', finish); response.off('finish', finish)
        }
        response.once('close', finish); response.once('finish', finish)
        try {
          const activation = await this.#wake(target)
          if (!response.destroyed) await activation.host!.server.handle(request, response, {port, path: match![2]!})
        } catch (error) {
          this.#log.emit('warn', 'host.wake-failed', {...logError(error), targetId: target.id})
          if (!response.headersSent) response.writeHead(503, {'content-type': 'application/json', 'cache-control': 'no-store'})
            .end('{"error":"Machine activation is unavailable"}')
          else response.destroy()
        } finally {if (response.destroyed || response.writableFinished) finish()}
      }, bind, 0)
      this.#listening = this.#listener.listen()
      void this.#listening.catch(error => {
        this.#failure = error
        this.#log.emit('error', 'host.listener-failed', logError(error))
      })
      void this.#listener.closed.catch(error => {this.#failure = error; void this.close().catch(() => {})})
    }
    return host.open(async () => {
      const address = await this.#listening!
      if (this.#closing) throw new Error('Host pool is closing')
      return address + '/activations/' + entry.id
    })
  }

  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      clearTimeout(this.#timer)
      const results = await Promise.allSettled([...this.#hosts.values()].map(entry => entry.use.close()))
      if (this.#listener) try {await this.#listener.close()} catch (reason) {results.push({status: 'rejected', reason})}
      try {await this.#code.close()} catch (reason) {results.push({status: 'rejected', reason})}
      try {await this.#storage.close()} catch (reason) {results.push({status: 'rejected', reason})}
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (this.#failure) failures.push(this.#failure)
      if (failures.length) throw new AggregateError(failures, 'Host pool cleanup is unconfirmed')
    })
  }
}
