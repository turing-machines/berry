import type {State, StateCondition, StateWrite} from './history/state.ts'
import type {Target} from './control/call.ts'
import {immutable} from './memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {followSet} from './follow.ts'

export type PermissionSelection = Readonly<{version: number; permissions: readonly string[]}>

function permissions(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id || id.length > 256)
    || new Set(value).size !== value.length) throw new Error('Permissions require distinct capability identities')
  return immutable(value) as readonly string[]
}

// Installed means authorized: new preparation may hold the retained ceiling
// plus every Tool the machine supplies now, except host-only contextual
// actions. Removal is the revocation; accepted calls keep their own grants.
export function authorized(retained: readonly string[], targets: readonly Target[]): readonly string[] {
  return [...new Set([...retained, ...targets.flatMap(target => target.kind === 'tool' && target.definition.visibility !== 'contextual' ? [target.id] : [])])]
}

// Optional permissions are declared by an agent's content, never captured from
// a machine. listed names the Tools a model routine uses whenever this machine
// supplies them; granted marks code and tool-less routines, which act within
// any supplied Tool their preparation was granted.
export type Optional = Readonly<{listed: readonly string[]; granted: boolean}>
export const joinOptional = (items: readonly Optional[]): Optional =>
  ({listed: [...new Set(items.flatMap(item => item.listed))].sort(), granted: items.some(item => item.granted)})
// Whether an admitted grant can hold id under these declarations; lent names the
// Tools that granted routines may use. Unknown declarations decide nothing.
export const admits = (optional: Optional | undefined, lent: readonly string[], id: string): boolean =>
  optional === undefined || optional.listed.includes(id) || optional.granted && lent.includes(id)

// An installed agent's grant is computed at each admission, never frozen at
// preparation: what its preparation pins, plus its optional permissions among the
// Tools this machine authorizes now. A Tool supplied later reaches existing
// preparations without State writes; a removed one is no longer granted.
// Accepted executions keep the grant they were admitted with. lent names the
// supplied non-model Tools within the preparation's grants; it is the explicit
// grant that the authorized ceiling retains, so a host-only contextual Tool is
// held only where the preparation was granted it. An agent started under
// another execution's authority receives optional permissions only within that
// authority's grants.
export function grant(pinned: readonly string[], optional: Optional | undefined, lent: readonly string[], targets: readonly Target[],
  within?: readonly string[]): readonly string[] {
  const supplied = new Set(targets.map(target => target.id))
  return [...new Set([...pinned, ...optional === undefined ? [] : authorized(lent.filter(id => supplied.has(id)), targets).filter(id =>
    admits(optional, lent, id) && (within === undefined || within.includes(id)))])].sort()
}

// State retains the host ceiling: distribution defaults and host-written grants.
export class MachinePermissions {
  readonly #state: State
  constructor(state: State) {this.#state = state}

  async initialize(defaults: readonly string[]): Promise<PermissionSelection> {
    defaults = immutable(defaults)
    const current = await this.read()
    return current.version ? current : this.select(0, defaults)
  }

  async read(): Promise<PermissionSelection> {
    const held = await this.#state.get('machine.permissions', 'host')
    if (!held.version) return {version: 0, permissions: []}
    if (!isObject(held.value) || !hasKeys(held.value, ['permissions'])) throw new Error('Invalid retained machine permissions')
    return {version: held.version, permissions: permissions(held.value.permissions)}
  }

  async select(version: number, requested: readonly string[], signal?: AbortSignal, conditions: readonly StateCondition[] = []): Promise<PermissionSelection> {
    const value = (this.selectionWrite(version, requested).value as {permissions: readonly string[]}).permissions
    const held = await this.#state.set('machine.permissions', 'host', version, {permissions: value}, signal, conditions)
    return {version: held.version, permissions: value}
  }
  selectionWrite(version: number, requested: readonly string[]): StateWrite {
    return immutable({namespace: 'machine.permissions', key: 'host', version, value: {permissions: permissions(requested)}})
  }

  // The ceiling follows the installed app three ways: a permission the app
  // newly declares joins it, one the app no longer declares leaves it, and the
  // person's own removals and the host's written grants stay. A withdrawn
  // permission that accepted host work still holds leaves only once that work
  // ends, as a version drains before it is retired; until then the followed
  // declaration keeps it and names no distribution, so a later opening follows
  // again. A machine without a followed declaration follows from the one it
  // was initialized from. An unchanged distribution is not read again.
  async follow(distribution: string, declared: () => readonly string[], initialized: readonly string[], held: readonly string[] = []): Promise<void> {
    const record = await this.#state.get('machine.permissions', 'declared')
    if (record.version && (!isObject(record.value) || !hasKeys(record.value, ['distribution', 'permissions']) || typeof record.value.distribution !== 'string'))
      throw new Error('Invalid retained distribution permissions')
    if (record.version && (record.value as {distribution: string}).distribution === distribution) return
    const applied = record.version ? permissions((record.value as {permissions: unknown}).permissions) : permissions(initialized)
    const current = await this.read(), next = permissions(declared())
    const draining = current.permissions.filter(id => held.includes(id) && applied.includes(id) && !next.includes(id))
    const followed = [...followSet(applied, current.permissions, next), ...draining]
    const changed = followed.length !== current.permissions.length || followed.some(id => !current.permissions.includes(id))
    await this.#state.setBatch([{namespace: 'machine.permissions', key: 'declared', version: record.version,
      value: {distribution: draining.length ? '' : distribution, permissions: [...next, ...draining]}},
      ...current.version && changed ? [this.selectionWrite(current.version, followed)] : []])
  }
}
