import type {Machine} from '../machine/machine.ts'
import type {Clock} from '../machine/control/clock.ts'
import {Endpoint, type Recipient} from '../machine/endpoint.ts'
import {ServiceRefusal} from '../machine/services.ts'
import {executionPermissions} from '../machine/control/execution.ts'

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
    const accepted = await this.#machine.queries.atCall(callId), caller = this.#machine.inspect(accepted.id)
    const call = caller.calls.find(item => item.id === callId)
    if (!call?.dispatched || call.outcome || caller.outcome) throw new ServiceRefusal('Recipient admission requires an active admitted call')
    new Endpoint(this.#machine, this.#clock, callId, recipient)
    const grants = ceiling ?? executionPermissions(accepted)
    if ('execution' in recipient) {
      const receiver = this.#machine.inspect(recipient.execution)
      const installation = this.#machine.installations.find(item => item.installation.exports.some(entry => entry.target === receiver.target.id))
      if (receiver.rootId !== caller.rootId && (!installation || receiver.permissions.filter(id => installation.installation.permissions.includes(id)).some(id => !grants.includes(id))))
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
