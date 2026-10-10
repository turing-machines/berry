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
type CapturedComponent = Readonly<{key: Component<unknown>; id: string; dependencies: readonly Component<unknown>[]; start: Component<unknown>['start']; close: Component<unknown>['close']}>

// One scope owns one dependency closure. Construction happens once in dependency
// order; cleanup happens once in reverse order, including after partial failure.
// Closing cannot recreate a failed component or retry an uncertain external effect.
export class ComponentScope {
  readonly #order: CapturedComponent[] = []
  readonly #values = new Map<Component<unknown>, unknown>()
  readonly #pending = new Map<Component<unknown>, Promise<unknown>>()
  readonly #started = new Set<Component<unknown>>()
  readonly #status = new Map<Component<unknown>, Status>()
  readonly #lifetime = new AbortController()
  readonly #cleanupErrors: unknown[] = []
  #opening: Promise<void> | undefined
  #closing: Promise<void> | undefined

  constructor(roots: readonly Component<unknown>[]) {this.add(roots)}

  // Extend the same owner after bootstrap storage has made consumer settings
  // available. Existing objects keep their captured lifecycle and identity.
  add(roots: readonly Component<unknown>[]): void {
    if (this.#lifetime.signal.aborted) throw new Error('Component scope is closing')
    const names = new Map(this.#order.map(item => [item.id, item.key])), visiting = new Set<Component<unknown>>(), order: CapturedComponent[] = []
    const visit = (item: Component<unknown>) => {
      if (!item.id.trim() || typeof item.start !== 'function' || typeof item.close !== 'function') throw new Error('Invalid component declaration')
      if (names.has(item.id) && names.get(item.id) !== item) throw new Error('Duplicate component identity: ' + item.id)
      if (visiting.has(item)) throw new Error('Cyclic component dependency: ' + item.id)
      if (names.has(item.id)) return
      names.set(item.id, item)
      visiting.add(item)
      const dependencies = Object.freeze([...item.dependencies])
      for (const dependency of dependencies) visit(dependency)
      visiting.delete(item)
      order.push({key: item, id: item.id, dependencies, start: item.start.bind(item), close: item.close.bind(item)})
      this.#status.set(item, 'configured')
    }
    for (const root of roots) visit(root)
    this.#order.push(...order)
  }

  open(): Promise<void> {
    if (this.#closing) return Promise.reject(new Error('Component scope is closing'))
    return this.#opening ??= (async () => {
      try {
        for (const item of this.#order) {
          this.#lifetime.signal.throwIfAborted()
          await this.activate(item.key)
        }
        this.#lifetime.signal.throwIfAborted()
      } catch (error) {
        // Failed construction ends this scope's lifetime too. Join every
        // admitted opening before releasing dependencies or reporting failure.
        this.#lifetime.abort()
        await Promise.allSettled(this.#pending.values())
        try {await this.#dispose()}
        catch (cleanup) {throw new AggregateError([error, cleanup], 'Component construction and cleanup failed')}
        throw error
      }
    })()
  }

  // Installation selection can activate independent roots in this captured
  // graph. A failed optional root remains failed; its peers can still be opened.
  // Shared dependencies belong to this scope until its final reverse cleanup.
  activate<T>(key: Component<T>): Promise<T> {
    if (this.#lifetime.signal.aborted) return Promise.reject(new Error('Component scope is closing'))
    if (['failed', 'unknown'].includes(this.#status.get(key) ?? '')) return Promise.reject(new Error('Component activation failed: ' + key.id))
    const item = this.#order.find(item => item.key === key)
    if (!item) return Promise.reject(new Error('Component is outside this scope: ' + key.id))
    let opening = this.#pending.get(key)
    if (!opening) {
      opening = Promise.resolve().then(async () => {
        this.#lifetime.signal.throwIfAborted()
        this.#status.set(key, 'opening')
        for (const dependency of item.dependencies) await this.activate(dependency)
        this.#lifetime.signal.throwIfAborted()
        const context: ComponentContext = {get: <V>(dependency: Component<V>): V => {
          if (!item.dependencies.includes(dependency)) throw new Error('Undeclared component dependency: ' + dependency.id)
          return this.get(dependency)
        }}
        this.#started.add(key)
        const value = await item.start(context, this.#lifetime.signal)
        this.#values.set(key, value)
        this.#status.set(key, 'ready')
        return value
      }).catch(async error => {
        this.#status.set(key, 'failed')
        if (this.#started.delete(key)) {
          this.#values.delete(key)
          try {await item.close()}
          catch (cleanup) {
            this.#status.set(key, 'unknown'); this.#cleanupErrors.push(cleanup)
            throw new AggregateError([error, cleanup], 'Component initialization and cleanup failed')
          }
        }
        throw error
      })
      this.#pending.set(key, opening)
    }
    return opening as Promise<T>
  }

  get<T>(item: Component<T>): T {
    if (this.#lifetime.signal.aborted || this.#status.get(item) !== 'ready') throw new Error('Component is unavailable: ' + item.id)
    return this.#values.get(item) as T
  }

  // Admission can reject a constructed contribution before publication. Release
  // that owner once; retain its dependencies for other accepted consumers.
  async reject(key: Component<unknown>): Promise<void> {
    const item = this.#order.find(item => item.key === key)
    if (!item) throw new Error('Component is outside this scope: ' + key.id)
    await this.#pending.get(key)?.catch(() => {})
    if (!this.#started.delete(key)) return
    this.#values.delete(key)
    this.#status.set(key, 'failed')
    try {await item.close()}
    catch (error) {this.#status.set(key, 'unknown'); this.#cleanupErrors.push(error); throw error}
  }

  inspect() {
    const names = new Map(this.#order.map(item => [item.key, item.id]))
    return this.#order.map(item => ({id: item.id, dependencies: item.dependencies.map(dependency => names.get(dependency)!), status: this.#status.get(item.key)!}))
  }

  close(): Promise<void> {
    this.#lifetime.abort()
    return this.#closing ??= (async () => {
      await this.#opening?.catch(() => {})
      await Promise.allSettled(this.#pending.values())
      await this.#dispose()
    })()
  }

  async #dispose(): Promise<void> {
    for (const item of [...this.#order].reverse()) {
      if (!this.#started.delete(item.key)) continue
      this.#values.delete(item.key)
      this.#status.set(item.key, 'closing')
      try {await item.close(); this.#status.set(item.key, 'closed')}
      catch (error) {this.#status.set(item.key, 'unknown'); this.#cleanupErrors.push(error)}
    }
    if (this.#cleanupErrors.length) throw new AggregateError(this.#cleanupErrors, 'Component cleanup is unconfirmed')
  }
}
