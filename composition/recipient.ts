import type {Machine} from '../machine/machine.ts'
import type {Clock} from '../machine/control/clock.ts'
import {Endpoint, type Recipient} from '../machine/endpoint.ts'
import {ServiceRefusal} from '../machine/services.ts'
import {executionPermissions} from '../machine/control/execution.ts'
import {canAccessExecution} from '../machine/agents.ts'
import {immutable} from '../machine/memory/value.ts'

// Shared receiving-host authority for external inputs. Transport names and
// sender-provided fields never determine a recipient's resource grants.
export class RecipientAccess {
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #grants: readonly string[] | undefined
  constructor(machine: Machine, clock: Clock, grants?: readonly string[]) {
    this.#machine = machine; this.#clock = clock; this.#grants = grants && Object.freeze([...grants])
  }
  async authorize(recipient: Recipient, callId: string, ceiling = this.#grants): Promise<void> {
    recipient = immutable(recipient)
    ceiling = ceiling === undefined ? undefined : immutable(ceiling)
    const accepted = await this.#machine.queries.atCall(callId), caller = this.#machine.inspect(accepted.id)
    const call = caller.calls.find(item => item.id === callId)
    if (!call?.dispatched || call.outcome || caller.outcome) throw new ServiceRefusal('Recipient admission requires an active admitted call')
    new Endpoint(this.#machine, this.#clock, callId, recipient)
    const grants = ceiling ?? executionPermissions(accepted)
    if ('execution' in recipient) {
      const receiver = this.#machine.inspect(recipient.execution)
      if (!canAccessExecution(this.#machine, receiver, {caller, grants}))
        throw new ServiceRefusal('Recipient execution is outside caller grants')
    } else this.validate(recipient, grants)
  }
  validate(recipient: Recipient, grants = this.#grants): void {
    new Endpoint(this.#machine, this.#clock, 'validation', recipient)
    if ('execution' in recipient) throw new ServiceRefusal('A service-owned recipient must be a finite installed export')
    const installation = this.#machine.installations.find(item => item.root === recipient.root)!.installation
    const entry = installation.exports.find(item => item.name === recipient.entry)!
    const denied = grants && entry.permissions.find(id => installation.permissions.includes(id) && !grants.includes(id))
    if (denied) throw new ServiceRefusal(`Recipient exceeds caller resource grants: ${denied}`)
  }
}
