import {logError, type Logger} from '../utils/log.ts'
import type {Extension} from '../adapters/extension.ts'

type Status = 'configured' | 'opening' | 'ready' | 'closing' | 'closed' | 'unknown'

// One selected extension may start once. Its activation publishes the result
// after dependency acquisition and retains the outcome of a failed release.
export class ExtensionActivation {
  // A configured supplier owns one set of handles across all scopes.
  static readonly #acquired = new WeakSet<object>()
  readonly id: string
  readonly dependencies: readonly Extension<unknown>[]
  readonly #supplier: Extension<unknown>
  readonly #start: Extension<unknown>['start']
  readonly #release: Extension<unknown>['close']
  readonly #log: Logger | undefined
  #status: Status = 'configured'
  #value: unknown
  #opening?: Promise<void>

  constructor(supplier: Extension<unknown>, log?: Logger) {
    this.id = supplier.id
    if (typeof this.id !== 'string' || !this.id || this.id.trim() !== this.id) throw new Error('Invalid extension identity')
    this.dependencies = Object.freeze([...supplier.dependencies])
    this.#supplier = supplier
    this.#start = supplier.start.bind(supplier)
    this.#release = supplier.close.bind(supplier)
    this.#log = log?.with({targetId: this.id})
  }

  get status(): Status {return this.#status}
  get value(): unknown {
    if (this.#status !== 'ready') throw new Error('Extension is unavailable: ' + this.id)
    return this.#value
  }

  open(entries: ReadonlyMap<Extension<unknown>, ExtensionActivation>, signal: AbortSignal) {
    return this.#opening ??= this.#acquire(entries, signal)
  }

  async #acquire(entries: ReadonlyMap<Extension<unknown>, ExtensionActivation>, signal: AbortSignal) {
    try {
      signal.throwIfAborted()
      await Promise.all(this.dependencies.map(dependency => entries.get(dependency)!.#opening))
      signal.throwIfAborted()
      this.#log?.emit('trace', 'extension.starting')
      signal.throwIfAborted()
      if (ExtensionActivation.#acquired.has(this.#supplier)) throw new Error('Extension was already acquired: ' + this.id)
      ExtensionActivation.#acquired.add(this.#supplier)
      // From this point even a partially failed start belongs to this activation.
      this.#status = 'opening'
      // Each supplier can set its own onabort handler on the scope's lifetime.
      const value = await this.#start({get: <T>(dependency: Extension<T>) => {
        if (!this.dependencies.includes(dependency)) throw new Error('Undeclared extension dependency: ' + dependency.id)
        signal.throwIfAborted()
        return entries.get(dependency)!.value as T
      }}, AbortSignal.any([signal]))
      signal.throwIfAborted()
      this.#value = value
      this.#status = 'ready'
      this.#log?.emit('debug', 'extension.ready')
      // An observer may withdraw the scope during publication.
      signal.throwIfAborted()
    } catch (error) {
      this.#log?.emit('warn', 'extension.refused', {outcome: signal.aborted ? 'cancelled' : 'failed', ...logError(error)})
      throw error
    }
  }

  async close(): Promise<void> {
    await this.#opening?.catch(() => {})
    if (this.#status === 'configured') {
      this.#status = 'closed'
      return
    }
    this.#status = 'closing'
    this.#value = undefined
    const operation = this.#log?.start('extension.release')
    try {
      await this.#release()
      this.#status = 'closed'
      operation?.end('debug', {outcome: 'completed'})
    } catch (error) {
      this.#status = 'unknown'
      operation?.end('error', {outcome: 'unknown', ...logError(error)})
      throw error
    }
  }
}
