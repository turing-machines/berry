import {addAbortListener} from 'node:events'
import type {Logger} from '../utils/log.ts'
import type {Extension, ExtensionContext} from '../adapters/extension.ts'
import {ExtensionActivation} from './extension-activation.ts'

// The dependency graph is fixed before acquisition. Replacing a selection opens
// a new scope; existing borrowers retain their original implementation objects.
export class ExtensionScope implements ExtensionContext {
  readonly #entries = new Map<Extension<unknown>, ExtensionActivation>()
  readonly #lifetime = new AbortController()
  #opening: Promise<void> | undefined
  #closing: Promise<void> | undefined

  get signal(): AbortSignal {return this.#lifetime.signal}
  get closing(): Promise<void> | undefined {return this.#closing}

  constructor(roots: readonly Extension<unknown>[], log?: Logger) {
    const names = new Set<string>(), visiting = new Set<Extension<unknown>>()
    const visit = (extension: Extension<unknown>): void => {
      if (visiting.has(extension)) throw new Error('Cyclic extension dependency: ' + extension.id)
      if (this.#entries.has(extension)) return
      const use = new ExtensionActivation(extension, log)
      if (names.has(use.id)) throw new Error('Duplicate extension identity: ' + use.id)
      names.add(use.id)
      visiting.add(extension)
      for (const dependency of use.dependencies) visit(dependency)
      visiting.delete(extension)
      this.#entries.set(extension, use)
    }
    for (const root of roots) visit(root)
  }

  get<T>(extension: Extension<T>): T {
    if (this.#lifetime.signal.aborted) throw new Error('Extension scope is closed')
    const activation = this.#entries.get(extension)
    if (!activation) throw new Error('Extension is outside this scope: ' + extension.id)
    return activation.value as T
  }

  open(signal: AbortSignal): Promise<void> {
    if (this.#closing) return Promise.reject(new Error('Extension scope is closed'))
    if (this.#opening) return this.#opening
    this.#opening = Promise.resolve().then(async () => {
      // The caller cancels acquisition. Once it succeeds, the scope's own
      // lifetime governs resources, independently of that client's timeout.
      signal.throwIfAborted()
      const listener = addAbortListener(signal, () => {void this.close(signal.reason).catch(() => {})})
      try {
        // Dependencies precede their borrowers. Each acquisition receipt is
        // also the fence for closing that particular activation.
        await Promise.all(Array.from(this.#entries.values(), use => use.open(this.#entries, this.signal)))
        this.#lifetime.signal.throwIfAborted()
      } finally {listener[Symbol.dispose]()}
    }).catch(async error => {
      try {await this.close(error)} catch (cleanup) {throw new AggregateError([error, cleanup], 'Extension scope acquisition and release failed')}
      throw error
    })
    return this.#opening
  }

  inspect() {return Array.from(this.#entries.values(), ({id, status}) => ({id, status: this.signal.aborted && status === 'ready' ? 'retained' : status}))}

  close(reason: unknown = new Error('Extension scope is closed')): Promise<void> {
    if (this.#closing) return this.#closing
    this.#closing = Promise.resolve().then(() => this.#release())
    this.#lifetime.abort(reason)
    return this.#closing
  }

  async #release(): Promise<void> {
    const borrowers = new Map<Extension<unknown>, Promise<void>[]>(), errors: unknown[] = []
    const releases = [...this.#entries].reverse().map(([extension, use]) => {
      // Only this activation's acquisition and its actual borrowers can hold
      // it. A refused release propagates to its prerequisites through the edge.
      const release = Promise.all(borrowers.get(extension) ?? []).then(async () => {
        try {await use.close()} catch (error) {errors.push(error); throw error}
      })
      for (const dependency of use.dependencies) {
        const uses = borrowers.get(dependency)
        if (uses) uses.push(release)
        else borrowers.set(dependency, [release])
      }
      return release
    })
    await Promise.allSettled(releases)
    if (errors.length) throw new AggregateError(errors, 'Extension release is unconfirmed')
  }
}
