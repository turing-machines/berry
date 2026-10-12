import type {Machine} from '../machine/machine.ts'
import type {Clock} from '../machine/control/clock.ts'
import {Endpoint, type Recipient} from '../machine/endpoint.ts'
import {ServiceRefusal} from '../machine/services.ts'
import {InvocationAccess, type CallAuthority, type InvocationAuthority} from '../machine/invocation-authority.ts'
import {canAccessExecution} from '../machine/agents.ts'
import {immutable} from '../machine/memory/value.ts'

// Shared receiving-host authority for external inputs. Transport names and
// sender-provided fields never determine a recipient's resource grants.
export class RecipientAccess {
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #access: InvocationAccess
  constructor(machine: Machine, clock: Clock) {
    this.#machine = machine; this.#clock = clock; this.#access = new InvocationAccess(machine)
  }
  async authorize(recipient: Recipient, source: CallAuthority): Promise<InvocationAuthority | undefined> {
    recipient = immutable(recipient)
    source = immutable(source)
    const {caller, permissions: grants} = await this.#access.caller(source)
    new Endpoint(this.#machine, this.#clock, source.call, recipient)
    if ('execution' in recipient) {
      const receiver = this.#machine.inspect(recipient.execution)
      if (!canAccessExecution(this.#machine, receiver, {caller, grants}))
        throw new ServiceRefusal('Recipient execution is outside caller grants')
      return undefined
    }
    return immutable({source, permissions: this.#access.require(recipient.root, recipient.entry, grants)})
  }
  async verify(recipient: Recipient, authority: InvocationAuthority | undefined): Promise<void> {
    recipient = immutable(recipient)
    authority = authority === undefined ? undefined : immutable(authority)
    new Endpoint(this.#machine, this.#clock, 'validation', recipient)
    if ('execution' in recipient) throw new ServiceRefusal('A service-owned recipient must be a finite installed export')
    await this.#access.verify(recipient.root, recipient.entry, authority)
  }
}
