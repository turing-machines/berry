import type {Machine} from '../machine/machine.ts'
import type {Clock} from '../machine/control/clock.ts'
import {Endpoint} from '../machine/endpoint.ts'
import {address, immutable} from '../machine/memory/value.ts'
import type {BindingContext, ComponentContent, ComponentState, ComponentInputs, ComponentOrigin} from '../components/contracts.ts'
import {RecipientAccess} from './recipient.ts'

// The State namespace of one component's collection.
export function componentStateNamespace(id: string, collection: string): string {
  if (!/^[a-zA-Z0-9_-]{1,48}$/.test(collection)) throw new Error('Invalid component state collection')
  // Mail's original cursor namespaces are already accepted History. Other
  // owners use an unambiguous tuple, including namespaced package instances.
  return id === 'mail' ? 'mail.' + collection : 'component:' + address([id, collection]).slice(7)
}

// This is the authority boundary between the host and a bound component.
// Closures expose only scoped operations; no hidden Machine object is attached.
export class ComponentAccess implements BindingContext {
  readonly machineId: string
  readonly content: ComponentContent
  readonly state: ComponentState
  readonly inputs: ComponentInputs
  readonly origin: ComponentOrigin
  constructor(machine: Machine, clock: Clock, id: string, grants?: readonly string[]) {
    this.machineId = machine.id
    this.origin = async callId => {
      const caller = await machine.queries.atCall(callId)
      const call = caller.calls.find(item => item.id === callId)
      if (!call?.target || !call.target.id.startsWith(id + '.')) throw new Error('Call does not belong to this component')
      return {instance: machine.queries.first(caller.rootId), execution: caller.id}
    }
    this.content = Object.freeze({admit: machine.admit.bind(machine), retain: machine.retain.bind(machine),
      export: machine.export.bind(machine), value: machine.value.bind(machine)})
    const namespace = (collection: string) => componentStateNamespace(id, collection)
    this.state = Object.freeze({
      get: (collection, key) => machine.state!.get(namespace(collection), key),
      set: (collection, key, version, value, signal) => machine.state!.set(namespace(collection), key, version, value, signal),
      keys: (collection, filter, after, limit) => machine.state!.keys(namespace(collection), filter, after, limit),
    } satisfies ComponentState)
    const recipients = new RecipientAccess(machine, clock)
    this.inputs = Object.freeze({
      ...(grants === undefined ? {} : {delegation: immutable({permissions: grants, defaults: []})}),
      authorize: async (recipient, callId, authority = 'call') => {await recipients.authorize(recipient, {kind: authority, call: callId})},
      accept: async (scope, recipient, message, callId, authority = 'call') => {
        recipient = immutable(recipient); message = immutable(message)
        await recipients.authorize(recipient, {kind: authority, call: callId})
        return new Endpoint(machine, clock, id === 'mail' ? 'mail:' + scope : address([id, scope]), recipient).accept(message)
      },
    } satisfies ComponentInputs)
  }
}
