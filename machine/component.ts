import {Logger, logError} from '../utils/log.ts'
import {address} from './memory/value.ts'

export type ComponentInstance<T> = Readonly<{value: T; close?(): Promise<void>}>
export interface ComponentContext {
  get<T>(component: Component<T>): T
}

// A concrete component owns its implementation and cleanup. The scope controls
// when these objects activate and closes them in reverse dependency order.
export abstract class Component<T> {
  readonly id: string
  readonly dependencies: readonly Component<unknown>[]
  constructor(id: string, dependencies: readonly Component<unknown>[] = []) {
    this.id = id
    this.dependencies = Object.freeze([...dependencies])
  }
  abstract start(context: ComponentContext, signal: AbortSignal): T | Promise<T>
  async close(): Promise<void> {}
}

type Status = 'configured' | 'opening' | 'ready' | 'failed' | 'closing' | 'closed' | 'unknown'

// The captured use owns one component's activation and joined release. Its
// identity and callbacks cannot change after admission; a rejected or uncertain
// use cannot publish a late value, restart, or report a second successful close.
class ComponentActivation {
  readonly #log: Logger
  readonly id: string
  readonly dependencies: readonly Component<unknown>[]
  readonly #start: Component<unknown>['start']
  readonly #close: Component<unknown>['close']
  readonly #lifetime = new AbortController()
  #status: Status = 'configured'
  #value: unknown
  #started = false
  #opening: Promise<unknown> | undefined
  #activation: Promise<unknown> | undefined
  #closing: Promise<void> | undefined
  #failure: {reason: unknown} | undefined

  constructor(component: Component<unknown>, id: string, log: Logger) {
    this.#log = log.with({targetId: address(id)})
    this.id = id; this.dependencies = Object.freeze([...component.dependencies])
    this.#start = component.start.bind(component); this.#close = component.close.bind(component)
  }
  get status(): Status {return this.#status}
  get value(): unknown {
    if (this.#status !== 'ready') throw new Error('Component is unavailable: ' + this.id)
    return this.#value
  }
  activate(context: () => Promise<ComponentContext>, signal: AbortSignal): Promise<unknown> {
    if (this.#closing) return Promise.reject(this.#failure ? this.#failure.reason : new Error('Component is unavailable: ' + this.id))
    if (this.#activation) return this.#activation
    const lifetime = AbortSignal.any([signal, this.#lifetime.signal])
    const started = this.#log.time()
    this.#log.emit('info', 'component.opening', {count: this.dependencies.length})
    this.#status = 'opening'
    this.#opening = Promise.resolve().then(async () => {
      lifetime.throwIfAborted()
      const dependencies = await context()
      lifetime.throwIfAborted()
      this.#started = true
      return this.#start(dependencies, lifetime)
    })
    return this.#activation = this.#opening.then(value => {
      lifetime.throwIfAborted()
      this.#value = value; this.#status = 'ready'
      this.#log.emit('info', 'component.opened', {outcome: 'completed', durationMs: this.#log.elapsed(started)})
      return value
    }).catch(async error => {
      // Independent acquisition can fail before ordered contribution admission
      // reaches it. Cleanup must not replace that original refusal with "closed".
      this.#failure = {reason: error}
      this.#log.emit('warn', 'component.opened', {...logError(error), outcome: lifetime.aborted ? 'cancelled' : 'failed', durationMs: this.#log.elapsed(started)})
      try {await this.close(true)}
      catch (cleanup) {
        this.#failure = {reason: new AggregateError([error, cleanup], 'Component initialization and cleanup failed')}
        throw this.#failure.reason
      }
      throw error
    })
  }
  async settle(): Promise<void> {await this.#activation?.catch(() => {})}
  close(rejected = false): Promise<void> {
    if (this.#closing) return this.#closing
    const started = this.#log.time()
    this.#status = 'closing'; this.#value = undefined
    // Publish the joined release before abort listeners can reject this use again.
    this.#closing = Promise.resolve().then(async () => {
      // Construction may still return an allocation after withdrawal. Join its
      // raw result, never the public continuation that itself joins this close.
      await this.#opening?.catch(() => {})
      try {
        if (this.#started) await this.#close()
        this.#status = rejected ? 'failed' : 'closed'
        this.#log.emit('info', 'component.closed', {outcome: 'completed', durationMs: this.#log.elapsed(started)})
      } catch (error) {
        this.#log.emit('error', 'component.closed', {...logError(error), outcome: 'unknown', durationMs: this.#log.elapsed(started)})
        this.#status = 'unknown'; throw error
      }
    })
    this.#lifetime.abort(new Error('Component is unavailable: ' + this.id))
    return this.#closing
  }
}

// One scope owns one dependency closure. Each captured activation owns its
// lifetime; this graph orders construction and reverse cleanup of those uses.
export class ComponentScope {
  readonly #log: Logger
  readonly #entries = new Map<Component<unknown>, ComponentActivation>()
  readonly #lifetime = new AbortController()
  readonly #signal: AbortSignal
  #opening: Promise<void> | undefined
  #closing: Promise<void> | undefined

  constructor(roots: readonly Component<unknown>[], log = Logger.silent(), parent?: AbortSignal) {
    this.#signal = parent ? AbortSignal.any([parent, this.#lifetime.signal]) : this.#lifetime.signal
    this.#log = log.scope('component'); this.add(roots)
  }

  // Admit the complete extension atomically. Existing objects retain their
  // original identity, factory and dependency edges even if the source mutates.
  add(roots: readonly Component<unknown>[]): void {
    if (this.#signal.aborted) throw new Error('Component scope is closing')
    const names = new Set([...this.#entries.values()].map(item => item.id))
    const visiting = new Set<Component<unknown>>(), entries = new Map<Component<unknown>, ComponentActivation>()
    const visit = (component: Component<unknown>) => {
      if (visiting.has(component)) throw new Error('Cyclic component dependency: ' + component.id)
      if (this.#entries.has(component) || entries.has(component)) return
      const id = component.id
      if (typeof id !== 'string' || !id.trim() || typeof component.start !== 'function' || typeof component.close !== 'function')
        throw new Error('Invalid component declaration')
      if (names.has(id)) throw new Error('Duplicate component identity: ' + id)
      names.add(id); visiting.add(component)
      const entry = new ComponentActivation(component, id, this.#log)
      for (const dependency of entry.dependencies) visit(dependency)
      visiting.delete(component); entries.set(component, entry)
    }
    for (const root of roots) visit(root)
    for (const [component, entry] of entries) this.#entries.set(component, entry)
  }

  open(): Promise<void> {
    if (this.#closing) return Promise.reject(new Error('Component scope is closing'))
    return this.#opening ??= (async () => {
      try {
        for (const component of this.#entries.keys()) {
          this.#signal.throwIfAborted()
          await this.activate(component)
        }
        this.#signal.throwIfAborted()
      } catch (error) {
        this.#lifetime.abort()
        await Promise.all([...this.#entries.values()].map(entry => entry.settle()))
        try {await this.#dispose()}
        catch (cleanup) {throw new AggregateError([error, cleanup], 'Component construction and cleanup failed')}
        throw error
      }
    })()
  }

  // Optional roots share their declared dependencies. A failed root stays
  // unavailable without withdrawing an independent peer's accepted use.
  activate<T>(component: Component<T>): Promise<T> {
    if (this.#signal.aborted) return Promise.reject(new Error('Component scope is closing'))
    const entry = this.#entries.get(component)
    if (!entry) return Promise.reject(new Error('Component is outside this scope: ' + component.id))
    return entry.activate(async () => {
      for (const dependency of entry.dependencies) await this.activate(dependency)
      return {get: <V>(dependency: Component<V>): V => {
        if (!entry.dependencies.includes(dependency)) throw new Error('Undeclared component dependency: ' + dependency.id)
        return this.get(dependency)
      }}
    }, this.#signal) as Promise<T>
  }

  get<T>(component: Component<T>): T {
    const entry = this.#entries.get(component)
    if (this.#signal.aborted || !entry) throw new Error('Component is unavailable: ' + component.id)
    return entry.value as T
  }

  // Rejection withdraws this provisional use immediately, but retains ownership
  // until its original construction and cleanup settle. Every caller joins it.
  reject(component: Component<unknown>): Promise<void> {
    const entry = this.#entries.get(component)
    if (!entry) return Promise.reject(new Error('Component is outside this scope: ' + component.id))
    if ([...this.#entries.values()].some(dependent => dependent.dependencies.includes(component)
      && ['opening', 'ready', 'closing', 'unknown'].includes(dependent.status)))
      return Promise.reject(new Error('Component is still used by an admitted dependent: ' + entry.id))
    return entry.close(true)
  }

  inspect() {
    return [...this.#entries.values()].map(entry => ({id: entry.id,
      dependencies: entry.dependencies.map(dependency => this.#entries.get(dependency)!.id), status: entry.status}))
  }

  close(): Promise<void> {
    this.#lifetime.abort()
    return this.#closing ??= (async () => {
      await this.#opening?.catch(() => {})
      await Promise.all([...this.#entries.values()].map(entry => entry.settle()))
      await this.#dispose()
    })()
  }

  async #dispose(): Promise<void> {
    const errors: unknown[] = []
    for (const entry of [...this.#entries.values()].reverse()) try {await entry.close()} catch (error) {errors.push(error)}
    if (errors.length) throw new AggregateError(errors, 'Component cleanup is unconfirmed')
  }
}
