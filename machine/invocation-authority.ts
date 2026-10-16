import type {Machine} from './machine.ts'
import {address, immutable} from './memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {executionPermissions} from './control/execution.ts'
import {installedExport} from './installations.ts'

export class InvocationRefusal extends Error {}
export type CallAuthority = Readonly<{kind: 'call' | 'delegation'; call: string}>
export type InvocationSource = CallAuthority | Readonly<{kind: 'host'; permissions: readonly string[]}>
export type InvocationAuthority = Readonly<{source: InvocationSource; permissions: readonly string[]}>
type InvocationContext = Readonly<Pick<Machine, 'installations' | 'inspect'> & {queries: Pick<Machine['queries'], 'atCall'>}>

// A prepared export retains its own grants. An independent trigger needs an
// explicit authority that covers them; knowing a retained root grants nothing.
export class InvocationAccess {
  readonly #machine: InvocationContext
  constructor(machine: InvocationContext) {this.#machine = machine}

  async caller(source: CallAuthority, active = true) {
    source = immutable(source)
    const position = await this.#machine.queries.atCall(source.call), caller = this.#machine.inspect(position.id)
    const call = caller.calls.find(item => item.id === source.call)
    if (!call?.dispatched || active && (call.outcome || caller.outcome)) throw new InvocationRefusal('Invocation authority requires an admitted active call')
    if (source.kind === 'delegation' && !call.target?.delegation)
      throw new InvocationRefusal('The admitted Tool has no independent delegation authority')
    return {caller, permissions: source.kind === 'delegation' ? call.target!.delegation!.permissions : executionPermissions(position)}
  }

  check(root: string, name: string, grants: readonly string[]): readonly string[] {
    const installation = this.#machine.installations.find(item => item.root === root)
    if (!installation?.available) throw new InvocationRefusal('Recipient requires an available exact preparation and public export')
    const entry = installedExport(installation.installation, name)
    const permissions = entry.permissions.filter(id => installation.installation.permissions.includes(id)).sort()
    const denied = permissions.find(id => !grants.includes(id))
    if (denied) throw new InvocationRefusal('Recipient exceeds caller resource grants: ' + denied)
    return immutable(permissions)
  }

  // The grants a source carries. A recipient it starts never exceeds them.
  async grants(source: InvocationSource, active = true): Promise<readonly string[]> {
    return source.kind === 'host' ? source.permissions : (await this.caller(source, active)).permissions
  }

  async authorize(root: string, name: string, source: InvocationSource, active = true): Promise<InvocationAuthority> {
    source = immutable(source)
    return immutable({source, permissions: this.check(root, name, await this.grants(source, active))})
  }

  // Returns the grants that bound the work this retained authority starts.
  async verify(root: string, name: string, authority: InvocationAuthority | undefined): Promise<readonly string[]> {
    if (!authority) throw new InvocationRefusal('This recipient has no retained invocation authority. Explicitly authorize it before admitting new work; accepted executions are retained.')
    const checked = await this.authorize(root, name, authority.source, false)
    if (address(checked) !== address(authority)) throw new InvocationRefusal('Retained invocation authority does not match the exact prepared export')
    return this.grants(authority.source, false)
  }
}

export function readInvocationAuthority(value: unknown): InvocationAuthority {
  const strings = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every(id => typeof id === 'string' && id.length > 0) && new Set(value).size === value.length
  if (!isObject(value) || !hasKeys(value, ['source', 'permissions']) || !strings(value.permissions) || !isObject(value.source)) throw new Error('Invalid retained invocation authority')
  const source = value.source
  if (source.kind === 'call' || source.kind === 'delegation' ? !hasKeys(source, ['kind', 'call']) || typeof source.call !== 'string' || !source.call
    : source.kind !== 'host' || !hasKeys(source, ['kind', 'permissions']) || !strings(source.permissions)) throw new Error('Invalid invocation authority source')
  return immutable(value) as InvocationAuthority
}
