import {JavaScriptPool} from '../adapters/code/pool.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {Logger, logError} from '../utils/log.ts'
import {Listener} from '../server/listener.ts'
import type {Server} from '../server/http.ts'
import type {Host} from './host.ts'
import {runHost, type HostAnnouncement, type HostStart, type HostRun} from './run-host.ts'

export type HostUse = HostRun & Readonly<{
  readable: Promise<HostAnnouncement>
  ready: Promise<HostAnnouncement>
  close(): Promise<void>
}>
export type PooledStart = Omit<HostStart, 'components' | 'port'> & Readonly<{components: Omit<HostStart['components'], 'codePool'>}>

// Trusted process ownership only. Cloud authorizes placement before calling this
// boundary; it is neither an account API nor isolation for native tenant code.
export class ResidentHosts {
  readonly #code: JavaScriptPool
  readonly #storage: FileStorePool
  readonly #hosts = new Map<string, HostUse>()
  readonly #routes = new Map<string, Server>()
  readonly #log: Logger
  #listener: Listener | undefined
  #listening: Promise<string> | undefined
  #bind: HostStart['bind']
  #failure: unknown
  #closing: Promise<void> | undefined

  constructor(storageRoot: string, codeWorkers: number, codeQueue: number, log = Logger.silent(), storageWorkers = 1) {
    this.#code = new JavaScriptPool(codeWorkers, codeQueue)
    this.#storage = new FileStorePool(storageWorkers, storageRoot, Math.max(256, codeQueue))
    this.#log = log
  }

  get(id: string): HostUse | undefined {return this.#hosts.get(id)}

  async statistics() {
    const [code, storage] = await Promise.all([this.#code.statistics(), this.#storage.statistics()])
    return {machines: this.#hosts.size, code, storage}
  }

  open(id: string, start: PooledStart): HostUse {
    if (this.#closing) throw new Error('Host pool is closing')
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('Host activation requires a bounded identity')
    if (this.#hosts.has(id)) throw new Error('Host activation is already owned; inspect its original use')
    const cancellation = new AbortController(), readable = Promise.withResolvers<HostAnnouncement>(), ready = Promise.withResolvers<HostAnnouncement>()
    void readable.promise.catch(() => {}); void ready.promise.catch(() => {})
    // Publish ownership before dispatch. Duplicate openings cannot race past a
    // slow disk or component activation and create a second owner for this ID.
    const execution = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const closed = execution.promise.then(() => {
        readable.reject(new Error('Host activation closed before becoming readable'))
        ready.reject(new Error('Host activation closed before initialization completed'))
      }, error => {
        readable.reject(error); ready.reject(error)
        throw error
      })
    const released = release.promise.then(() => {this.#hosts.delete(id); this.#routes.delete(id)})
    void released.catch(() => {})
    void closed.catch(() => {})
    const use: HostUse = Object.freeze({readable: readable.promise, ready: ready.promise, closed, released,
      close: () => {cancellation.abort(); return released}})
    this.#hosts.set(id, use)
    const run = runHost({...start, components: {...start.components, codePool: this.#code}}, cancellation.signal, value => {
      readable.resolve(value)
      if (value.phase === 'running') ready.resolve(value)
    }, this.#log, () => new FileStore(start.components.state, {}, this.#storage), host => this.#serve(id, host, start.bind))
    void run.closed.then(execution.resolve, execution.reject)
    void run.released.then(release.resolve, release.reject)
    return use
  }

  #serve(id: string, host: Host, bind: HostStart['bind']): Promise<string> {
    bind ??= 'loopback'
    if (this.#listener && this.#bind !== bind) return Promise.reject(new Error('Shared listener bind differs'))
    if (!this.#listener) {
      this.#bind = bind
      this.#listener = new Listener(async (request, response, port) => {
        const match = /^\/activations\/([a-zA-Z0-9_-]{1,128})(\/[^#]*)$/.exec(request.url ?? '')
        const server = match && this.#routes.get(match[1]!)
        if (!server || this.#closing) {
          response.writeHead(this.#closing ? 503 : 404, {'content-type': 'application/json', 'cache-control': 'no-store'})
            .end('{"error":"Machine activation is unavailable"}')
          return
        }
        await server.handle(request, response, {port, path: match![2]!})
      }, bind, 0)
      this.#listening = this.#listener.listen()
      void this.#listening.catch(error => {
        this.#failure = error
        this.#log.emit('error', 'host.listener-failed', logError(error))
      })
      void this.#listener.closed.catch(error => {this.#failure = error; void this.close().catch(() => {})})
    }
    return host.open(async server => {
      const address = await this.#listening!
      if (this.#closing) throw new Error('Host pool is closing')
      this.#routes.set(id, server)
      return address + '/activations/' + id
    })
  }

  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      const results = await Promise.allSettled([...this.#hosts.values()].map(host => host.close()))
      if (this.#listener) try {await this.#listener.close()} catch (reason) {results.push({status: 'rejected', reason})}
      try {await this.#code.close()} catch (reason) {results.push({status: 'rejected', reason})}
      try {await this.#storage.close()} catch (reason) {results.push({status: 'rejected', reason})}
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (this.#failure) failures.push(this.#failure)
      if (failures.length) throw new AggregateError(failures, 'Host pool cleanup is unconfirmed')
    })
  }
}
