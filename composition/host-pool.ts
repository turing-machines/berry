import {JavaScriptPool} from '../adapters/code/pool.ts'
import {Logger} from '../utils/log.ts'
import {runHost, type HostAnnouncement, type HostStart} from './run-host.ts'

export type HostUse = Readonly<{
  readable: Promise<HostAnnouncement>
  ready: Promise<HostAnnouncement>
  closed: Promise<void>
  close(): Promise<void>
}>
type PooledStart = Omit<HostStart, 'components'> & Readonly<{components: Omit<HostStart['components'], 'codePool'>}>

// Trusted process ownership only. Cloud authorizes placement before calling this
// boundary; it is neither an account API nor isolation for native tenant code.
export class HostPool {
  readonly #code: JavaScriptPool
  readonly #hosts = new Map<string, HostUse>()
  readonly #log: Logger
  #closing: Promise<void> | undefined

  constructor(codeWorkers: number, codeQueue: number, log = Logger.silent()) {
    this.#code = new JavaScriptPool(codeWorkers, codeQueue)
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
    const execution = Promise.withResolvers<void>()
    const closed = execution.promise.then(() => {
        readable.reject(new Error('Host activation closed before becoming readable'))
        ready.reject(new Error('Host activation closed before initialization completed'))
        this.#hosts.delete(id)
      }, error => {
        readable.reject(error); ready.reject(error)
        // A failed cleanup is not release evidence. Retain the original use;
        // callers cannot silently replace it under the same activation identity.
        throw error
      })
    void closed.catch(() => {})
    const use: HostUse = Object.freeze({readable: readable.promise, ready: ready.promise, closed,
      close: () => {cancellation.abort(); return closed}})
    this.#hosts.set(id, use)
    void runHost({...start, components: {...start.components, codePool: this.#code}}, cancellation.signal, value => {
      readable.resolve(value)
      if (value.phase === 'running') ready.resolve(value)
    }, this.#log).then(execution.resolve, execution.reject)
    return use
  }

  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      const results = await Promise.allSettled([...this.#hosts.values()].map(host => host.close()))
      try {await this.#code.close()} catch (reason) {results.push({status: 'rejected', reason})}
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length) throw new AggregateError(failures, 'Host pool cleanup is unconfirmed')
    })
  }
}
