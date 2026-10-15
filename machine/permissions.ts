import type {State, StateCondition, StateWrite} from './history/state.ts'
import type {Target} from './control/call.ts'
import {immutable} from './memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'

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
}
