import type {Machine} from './machine.ts'
import {address, immutable} from './memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {executionPermissions} from './control/execution.ts'

export class InvocationRefusal extends Error {}
export type InvocationSource = Readonly<{kind: 'call'; call: string}> | Readonly<{kind: 'host'; permissions: readonly string[]}>
export type InvocationAuthority = Readonly<{source: InvocationSource; permissions: readonly string[]}>

// A prepared export retains its own grants. An independent trigger needs an
// explicit authority that covers them; knowing a retained root grants nothing.
export class InvocationAccess {
  readonly #machine: Machine
  constructor(machine: Machine) {this.#machine = machine}

  async authorize(root: string, name: string, source: InvocationSource, active = true): Promise<InvocationAuthority> {
    source = immutable(source)
    const installation = this.#machine.installations.find(item => item.root === root)
    const entry = installation?.installation.exports.find(item => item.name === name)
    if (!installation?.available || !entry) throw new InvocationRefusal('Recipient requires an available exact preparation and public export')
    let grants: readonly string[]
    if (source.kind === 'call') {
      const position = await this.#machine.queries.atCall(source.call), caller = this.#machine.inspect(position.id)
      const call = caller.calls.find(item => item.id === source.call)
      if (!call?.dispatched || active && (call.outcome || caller.outcome)) throw new InvocationRefusal('Invocation authority requires an admitted active call')
      grants = executionPermissions(position)
    } else grants = source.permissions
    const permissions = entry.permissions.filter(id => installation.installation.permissions.includes(id)).sort()
    const denied = permissions.find(id => !grants.includes(id))
    if (denied) throw new InvocationRefusal('Recipient exceeds caller resource grants: ' + denied)
    return immutable({source, permissions})
  }

  async verify(root: string, name: string, authority: InvocationAuthority | undefined): Promise<void> {
    if (!authority) throw new InvocationRefusal('This schedule has no retained invocation authority. Authorize its exact ID before admitting new occurrences; accepted executions are retained.')
    const checked = await this.authorize(root, name, authority.source, false)
    if (address(checked) !== address(authority)) throw new InvocationRefusal('Retained invocation authority does not match the exact prepared export')
  }
}

export function readInvocationAuthority(value: unknown): InvocationAuthority {
  const strings = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every(id => typeof id === 'string' && id.length > 0) && new Set(value).size === value.length
  if (!isObject(value) || !hasKeys(value, ['source', 'permissions']) || !strings(value.permissions) || !isObject(value.source)) throw new Error('Invalid retained invocation authority')
  const source = value.source
  if (source.kind === 'call' ? !hasKeys(source, ['kind', 'call']) || typeof source.call !== 'string' || !source.call
    : source.kind !== 'host' || !hasKeys(source, ['kind', 'permissions']) || !strings(source.permissions)) throw new Error('Invalid invocation authority source')
  return immutable(value) as InvocationAuthority
}
