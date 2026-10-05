import {Secrets, type SecretsSnapshot} from '../machine/secrets.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {Json} from '../machine/memory/value.ts'
import type {HostChannel} from '../server/channel.ts'
import {hasKeys, isObject} from '../utils/object.ts'

// Authenticated administration; values never enter invocation History.
export class SecretAdministration implements HostChannel {
  readonly name = 'secrets'
  readonly custody: Secrets
  readonly clock: Clock
  constructor(custody: Secrets, clock: Clock) {this.custody = custody; this.clock = clock}
  async read(signal: AbortSignal): Promise<SecretsSnapshot> {signal.throwIfAborted(); return this.custody.snapshot()}
  async send(input: Json, signal: AbortSignal): Promise<SecretsSnapshot> {
    signal.throwIfAborted()
    if (!isObject(input) || typeof input.revision !== 'string')
      throw new Error('Secret management requires the observed store revision')
    if (input.action === 'remove') {
      if (!hasKeys(input, ['action', 'id', 'revision']) || typeof input.id !== 'string') throw new Error('Secret removal requires its immutable reference ID and observed revision')
      await this.custody.change(input.id, input.revision, null)
    } else if (input.action === 'bind') {
      if (!hasKeys(input, ['action', 'name', 'revision', 'store', 'identity', 'item']) || typeof input.name !== 'string' || typeof input.store !== 'string' || typeof input.identity !== 'string' || typeof input.item !== 'string')
        throw new Error('Select an existing store item and a machine reference name')
      const store = (await this.custody.snapshot()).stores.find(store => store.id === input.store && store.identity === input.identity)
      if (!store?.available || store.revision !== input.revision || !store.entries.some(entry => entry.name === input.item)) throw new Error('Store observation changed; inspect before binding')
      await this.custody.bind(input.name, {store: input.store, identity: input.identity, item: input.item})
    } else if (input.action === 'create' || input.action === 'replace') {
      if (!hasKeys(input, ['action', 'revision', 'value', 'uses', 'hint', ...(input.action === 'create' ? ['name', 'store', 'identity'] : ['id'])])
        || typeof input.value !== 'string' || !input.value || input.value.length > 16384 || !Array.isArray(input.uses) || !input.uses.length || input.uses.length > 32
        || input.uses.some(use => typeof use !== 'string' || !use || use.length > 512) || new Set(input.uses).size !== input.uses.length
        || typeof input.hint !== 'string' || input.hint.length > 1024) throw new Error('Supply a value, exact destinations, description and the observed revision')
      const entry = {value: input.value, uses: input.uses as string[], hint: input.hint}
      if (input.action === 'replace') {
        if (typeof input.id !== 'string') throw new Error('Replacement requires the immutable secret reference ID')
        await this.custody.change(input.id, input.revision, entry)
      }
      else {
        if (typeof input.name !== 'string' || typeof input.store !== 'string' || typeof input.identity !== 'string') throw new Error('Creation requires a name and exact selected store')
        await this.custody.create(input.name, {store: input.store, identity: input.identity, item: input.name}, input.revision, entry)
      }
    } else throw new Error('Unsupported secret management action')
    return this.read(signal)
  }
  async *subscribe(signal: AbortSignal) {
    while (!signal.aborted) {yield await this.read(signal); await this.clock.wait(1000, signal)}
  }
}
