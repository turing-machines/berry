import {hasKeys, isObject} from '../utils/object.ts'
import {immutable} from '../machine/memory/value.ts'

export type ConnectionAccess = Readonly<Record<string, Readonly<{component: string; connections: readonly string[]}>>>

// A named capability view is host configuration. It neither installs a component
// nor grants the view to an agent; ordinary assembly/preparation grants do that.
export function readConnectionAccess(value: unknown): ConnectionAccess {
  if (!isObject(value) || Object.keys(value).length > 128) throw new Error('Connection access must be a map of at most 128 named capabilities')
  for (const [id, scope] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9_.-]{0,127}$/.test(id) || !isObject(scope) || !hasKeys(scope, ['component', 'connections'])
      || typeof scope.component !== 'string' || !scope.component.trim() || !Array.isArray(scope.connections)
      || !scope.connections.length || scope.connections.length > 16 || scope.connections.some(name => typeof name !== 'string' || !name.trim())
      || new Set(scope.connections).size !== scope.connections.length) throw new Error('Connection access requires a capability name, component and one to 16 distinct connection IDs')
  }
  return immutable(value) as ConnectionAccess
}
