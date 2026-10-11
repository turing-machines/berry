import {immutable} from '../../server/protocol.ts'

// Optional client fields are absent in a captured value. Only the existing JSON
// codec's validated descendants can be shared; caller-frozen objects are copied.
export function snapshot<T extends object>(value: T): T {
  return immutable(Object.fromEntries(Object.entries(value).filter(([, value]) => value !== undefined))) as T
}

// Concrete owners retain their own operation and persistence lifetimes. This
// base owns only the cached observation consumed by useSyncExternalStore.
export abstract class ObservableState<S extends object> {
  #state: S
  readonly #listeners = new Set<() => void>()

  protected constructor(initial: S) {this.#state = snapshot(initial)}
  protected get state(): S {return this.#state}
  snapshot = (): S => this.#state
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => {this.#listeners.delete(listener)}
  }
  protected replace(value: S): void {
    this.#state = snapshot(value)
    for (const listener of this.#listeners) listener()
  }
  protected publish(change: Partial<S>): void {this.replace({...this.#state, ...change})}
  protected clearSubscribers(): void {this.#listeners.clear()}
}
