import {JavaScriptPool} from '../adapters/code/pool.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {Logger} from '../utils/log.ts'
import {runHost, type HostAnnouncement, type HostStart, type HostRun} from './run-host.ts'

export type HostUse = HostRun & Readonly<{
  readable: Promise<HostAnnouncement>
  ready: Promise<HostAnnouncement>
  close(): Promise<void>
}>
type PooledStart = Omit<HostStart, 'components'> & Readonly<{components: Omit<HostStart['components'], 'codePool'>}>

// Trusted process ownership only. Cloud authorizes placement before calling this
// boundary; it is neither an account API nor isolation for native tenant code.
export class HostPool {
  readonly #code: JavaScriptPool
  readonly #storage: FileStorePool
  readonly #hosts = new Map<string, HostUse>()
  readonly #log: Logger
  #closing: Promise<void> | undefined

  constructor(codeWorkers: number, codeQueue: number, log = Logger.silent(), storageWorkers = 1) {
    this.#code = new JavaScriptPool(codeWorkers, codeQueue)
    this.#storage = new FileStorePool(storageWorkers)
    this.#log = log
  }

  get(id: string): HostUse | undefined {return this.#hosts.get(id)}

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
    const released = release.promise.then(() => {this.#hosts.delete(id)})
    void released.catch(() => {})
    void closed.catch(() => {})
    const use: HostUse = Object.freeze({readable: readable.promise, ready: ready.promise, closed, released,
      close: () => {cancellation.abort(); return released}})
    this.#hosts.set(id, use)
    const run = runHost({...start, components: {...start.components, codePool: this.#code}}, cancellation.signal, value => {
      readable.resolve(value)
      if (value.phase === 'running') ready.resolve(value)
    }, this.#log, () => new FileStore(start.components.state, {}, this.#storage))
    void run.closed.then(execution.resolve, execution.reject)
    void run.released.then(release.resolve, release.reject)
    return use
  }

  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      const results = await Promise.allSettled([...this.#hosts.values()].map(host => host.close()))
      try {await this.#code.close()} catch (reason) {results.push({status: 'rejected', reason})}
      try {await this.#storage.close()} catch (reason) {results.push({status: 'rejected', reason})}
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length) throw new AggregateError(failures, 'Host pool cleanup is unconfirmed')
    })
  }
}
