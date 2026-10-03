// Components are trusted host factories. Their dependencies are explicit values,
// not names resolved through an ambient registry. Execution authority remains in
// the contributed machine contracts, never in this construction graph.
export type ComponentInstance<T> = Readonly<{value: T; close?(): Promise<void>}>
export type Component<T> = Readonly<{
  id: string
  dependencies: readonly Component<unknown>[]
  create(values: readonly unknown[], signal: AbortSignal): ComponentInstance<T> | Promise<ComponentInstance<T>>
}>
type Values<D extends readonly Component<unknown>[]> = {[K in keyof D]: D[K] extends Component<infer T> ? T : never}

export function component<T, const D extends readonly Component<unknown>[]>(id: string, dependencies: D,
  create: (values: Values<D>, signal: AbortSignal) => ComponentInstance<T> | Promise<ComponentInstance<T>>): Component<T> {
  return Object.freeze({id, dependencies: Object.freeze([...dependencies]),
    create: (values: readonly unknown[], signal: AbortSignal) => create(values as Values<D>, signal)})
}

type Status = 'configured' | 'opening' | 'ready' | 'failed' | 'closing' | 'closed' | 'unknown'
type CapturedComponent = Readonly<{key: Component<unknown>; id: string; dependencies: readonly Component<unknown>[]; create: Component<unknown>['create']}>

// One scope owns one dependency closure. Construction happens once in dependency
// order; cleanup happens once in reverse order, including after partial failure.
// Closing cannot recreate a failed component or retry an uncertain external effect.
export class ComponentScope {
  readonly #order: readonly CapturedComponent[]
  readonly #values = new Map<Component<unknown>, ComponentInstance<unknown>>()
  readonly #status = new Map<Component<unknown>, Status>()
  readonly #lifetime = new AbortController()
  readonly #cleanupErrors: unknown[] = []
  #opening: Promise<void> | undefined
  #closing: Promise<void> | undefined

  constructor(roots: readonly Component<unknown>[]) {
    const names = new Map<string, Component<unknown>>(), visiting = new Set<Component<unknown>>(), order: CapturedComponent[] = []
    const visit = (item: Component<unknown>) => {
      if (!item.id.trim() || typeof item.create !== 'function') throw new Error('Invalid component declaration')
      if (names.has(item.id) && names.get(item.id) !== item) throw new Error('Duplicate component identity: ' + item.id)
      if (visiting.has(item)) throw new Error('Cyclic component dependency: ' + item.id)
      if (names.has(item.id)) return
      names.set(item.id, item)
      visiting.add(item)
      const dependencies = Object.freeze([...item.dependencies])
      for (const dependency of dependencies) visit(dependency)
      visiting.delete(item)
      order.push({key: item, id: item.id, dependencies, create: item.create.bind(item)})
      this.#status.set(item, 'configured')
    }
    for (const root of roots) visit(root)
    this.#order = Object.freeze(order)
  }

  open(): Promise<void> {
    if (this.#closing) return Promise.reject(new Error('Component scope is closing'))
    return this.#opening ??= (async () => {
      try {
        for (const item of this.#order) {
          this.#lifetime.signal.throwIfAborted()
          this.#status.set(item.key, 'opening')
          try {
            const value = await item.create(item.dependencies.map(dependency => this.#values.get(dependency)!.value), this.#lifetime.signal)
            this.#values.set(item.key, {value: value.value, ...(value.close ? {close: value.close.bind(value)} : {})})
            this.#status.set(item.key, 'ready')
          } catch (error) {this.#status.set(item.key, 'failed'); throw error}
        }
        this.#lifetime.signal.throwIfAborted()
      } catch (error) {
        try {await this.#dispose()}
        catch (cleanup) {throw new AggregateError([error, cleanup], 'Component construction and cleanup failed')}
        throw error
      }
    })()
  }

  get<T>(item: Component<T>): T {
    if (this.#closing || this.#status.get(item) !== 'ready') throw new Error('Component is unavailable: ' + item.id)
    return this.#values.get(item)!.value as T
  }

  inspect() {
    const names = new Map(this.#order.map(item => [item.key, item.id]))
    return this.#order.map(item => ({id: item.id, dependencies: item.dependencies.map(dependency => names.get(dependency)!), status: this.#status.get(item.key)!}))
  }

  close(): Promise<void> {
    this.#lifetime.abort()
    return this.#closing ??= (async () => {
      await this.#opening?.catch(() => {})
      await this.#dispose()
    })()
  }

  async #dispose(): Promise<void> {
    for (const item of [...this.#order].reverse()) {
      const value = this.#values.get(item.key)
      if (!value) continue
      this.#values.delete(item.key)
      this.#status.set(item.key, 'closing')
      try {await value.close?.(); this.#status.set(item.key, 'closed')}
      catch (error) {this.#status.set(item.key, 'unknown'); this.#cleanupErrors.push(error)}
    }
    if (this.#cleanupErrors.length) throw new AggregateError(this.#cleanupErrors, 'Component cleanup is unconfirmed')
  }
}
