import {ACPAccount, type ACPPlacement} from './account.ts'
import {acpBindings, acpOperations} from './bindings.ts'
import type {State} from '../../runtime/history/state.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {Logger} from '../../utils/log.ts'
import {Extension} from '../extension.ts'

// Placement supplies the exact accounts and their physical process owners.
// The opened host lends State for claims from the same admitted storage.
export class ACPAccounts extends Extension<ACPAccounts> {
  readonly #placements: readonly ACPPlacement[]
  readonly #accounts = new Map<string, ACPAccount>()
  readonly #log: Logger | undefined
  readonly requirements = new Map(acpOperations.map(operation => [new Content({kind: operation.id}, 1024).ref, operation.id]))
  constructor(placements: readonly ACPPlacement[], log?: Logger) {
    super('acp')
    this.#placements = Object.freeze([...placements])
    if (new Set(placements.map(item => item.id)).size !== placements.length) throw new Error('ACP account names must be unique')
    this.#log = log
  }
  start() {return this}
  facilities(state?: (namespace: string) => State) {
    if (this.#accounts.size) throw new Error('The ACP placement already belongs to an opened host')
    for (const placement of this.#placements) this.#accounts.set(placement.id, new ACPAccount(placement, state?.('acp/' + placement.scope)))
    return acpBindings(this.#accounts, this.#log)
  }
  async close() {
    const stopped = await Promise.allSettled([...this.#accounts.values()].map(account => account.close()))
    const errors = stopped.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'ACP account cleanup is unconfirmed')
    this.#accounts.clear()
  }
}
