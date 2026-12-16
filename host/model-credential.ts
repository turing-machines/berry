import {secretInput} from './secret-input.ts'
import {Content} from '../runtime/memory/content.ts'
import type {ModelAccess} from '../adapters/models/access.ts'
import type {Logger} from '../utils/log.ts'
import {Extension, type ExtensionContext} from '../adapters/extension.ts'

type Selection = Readonly<{revision: string; destination: string}>
type Snapshot = Readonly<{revision: string; value: string; uses: readonly string[]}>

// One configured use borrows a narrow read of the selected custody item. The
// custody owner keeps values and grants; this owner pins the accepted revision
// and fences later dispatch. Closing a use never deletes the original secret.
export class ModelCredential extends Extension<ModelAccess> {
  readonly #identity: string
  readonly #selection: Selection
  readonly #read: (signal: AbortSignal) => Promise<Snapshot | null>
  readonly #stop = new AbortController()
  readonly #log: Logger | undefined

  constructor(id: string, selection: Selection, read: (signal: AbortSignal) => Promise<Snapshot | null>, log?: Logger) {
    super(id)
    if (!selection.revision?.trim() || !selection.destination?.trim()) throw new Error('Credential use requires an exact revision and destination')
    this.#selection = Object.freeze({revision: selection.revision, destination: selection.destination})
    this.#identity = new Content({id, ...this.#selection}, 8192).ref
    this.#read = read
    this.#log = log?.scope('credential').with({targetId: id})
  }

  get identity(): string {return this.#identity}

  async start(_context: ExtensionContext, signal: AbortSignal): Promise<ModelAccess> {
    // Scope withdrawal fences dispatch immediately, before reverse cleanup
    // reaches this dependency. A late custody read must not publish its key.
    const lifetime = AbortSignal.any([signal, this.#stop.signal])
    await this.#key(lifetime)
    // Do not cache the value obtained during opening: grants and custody can
    // change while this host is running. Each dispatch checks the same selection.
    return Object.freeze({identity: this.#identity, key: (request: AbortSignal) => this.#key(AbortSignal.any([request, lifetime]))})
  }

  async #key(lifetime: AbortSignal): Promise<string> {
    lifetime.throwIfAborted()
    try {
      const current = await this.#read(lifetime)
      lifetime.throwIfAborted()
      if (!current || current.revision !== this.#selection.revision || !Array.isArray(current.uses)
        || !current.uses.includes(this.#selection.destination)) {
        throw new Error('Selected credential is unavailable')
      }
      const value = secretInput(current.value, 'token')
      this.#log?.emit('trace', 'credential.authorized')
      lifetime.throwIfAborted()
      return value
    } catch {
      // Custody failures may contain the raw key. Neither public errors nor
      // diagnostics carry that payload, and a failure never selects another key.
      this.#log?.emit('warn', 'credential.refused', {outcome: lifetime.aborted ? 'cancelled' : 'failed'})
      throw new Error('Selected credential is unavailable')
    }
  }

  async close(): Promise<void> {this.#stop.abort(new Error('Credential use is closed'))}
}
