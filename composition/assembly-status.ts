import type {Assembly} from './assembly.ts'
import type {HostChannel} from '../server/channel.ts'
import type {Clock} from '../machine/control/clock.ts'

// A projection of this opening's default-application preparation. Component
// activation and application Installations retain their separate owners.
export class AssemblyStatus implements HostChannel {
  readonly name = 'assembly'
  readonly #assembly: Assembly
  readonly #clock: Clock
  constructor(assembly: Assembly, clock: Clock) {this.#assembly = assembly; this.#clock = clock}
  async read(signal: AbortSignal) {signal.throwIfAborted(); return {pending: this.#assembly.pending ?? []}}
  async send(): Promise<never> {throw new Error('Assembly observations are read-only. Configure the required resources and reopen the host to retry absent defaults.')}
  async *subscribe(signal: AbortSignal) {
    yield await this.read(signal)
    // The projection is fixed for this host opening; no independent retry loop.
    while (!signal.aborted) await this.#clock.wait(60000, signal)
  }
}
