import { immutable } from '../machine/memory/value.ts'
import { validateInput, type Schema } from '../machine/control/tool-definition.ts'
import { validateLimits } from '../machine/control/limits.ts'
import type { UIAction } from '../machine/ui/surfaces.ts'
import type { Installation } from '../machine/installations.ts'
import { reference } from '../machine/memory/memory.ts'

export type InterfaceAction = Readonly<{name: string; entry: string; uses: number; limits: UIAction['limits']; access?: NonNullable<UIAction['access']>}>
export type InterfaceOffer = Readonly<{name: string; title: string; fallback: string; format: string; index: string; entry?: string; scope?: 'instance'; actions: readonly InterfaceAction[]}>
export const actionSchema: Schema = {type: 'object', properties: {
  access: {type: 'object', properties: {state: {type: 'string', enum: ['instance']}, input: {type: 'string', enum: ['instance']}, publication: {type: 'string', enum: ['document']}}, additionalProperties: false},
  name: {type: 'string'}, entry: {type: 'string'}, uses: {type: 'integer'},
  limits: {type: 'object', properties: {calls: {type: 'integer'}, steps: {type: 'integer'}, concurrency: {type: 'integer'}, timeout: {type: 'integer'}},
    required: ['calls', 'steps', 'concurrency', 'timeout'], additionalProperties: false}}, required: ['name', 'entry', 'uses', 'limits'], additionalProperties: false}
export const interfacesSchema: Schema = {type: 'array', items: {type: 'object', properties: {
  name: {type: 'string'}, title: {type: 'string'}, fallback: {type: 'string'}, format: {type: 'string'}, index: {type: 'string'}, entry: {type: 'string'},
  scope: {type: 'string', enum: ['instance']},
  actions: {type: 'array', items: actionSchema}}, required: ['name', 'title', 'fallback', 'format', 'index', 'actions'], additionalProperties: false}}

export function readInterfaces(value: unknown): readonly InterfaceOffer[] {
  validateInput({name: 'interfaces', description: 'Packaged interface offers', input: interfacesSchema}, value)
  const interfaces = immutable(value) as readonly InterfaceOffer[]
  if (!interfaces.length || interfaces.length > 16 || new Set(interfaces.map(item => item.name)).size !== interfaces.length) throw new Error('Invalid interface count or duplicate name')
  for (const item of interfaces) {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(item.name) || !item.title.trim() || item.title.length > 200 || item.fallback.length > 4000
      || !/^[a-z][a-z0-9.-]{0,63}$/.test(item.format) || !item.index || item.entry !== undefined && !item.entry || item.actions.length > 16
      || item.scope === 'instance' && !item.entry
      || new Set(item.actions.map(action => action.name)).size !== item.actions.length) throw new Error('Invalid interface declaration')
    for (const action of item.actions) {
      if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(action.name) || !action.entry
        || action.access !== undefined && (!Object.keys(action.access).length || (action.access.state === 'instance' || action.access.input === 'instance') && item.scope !== 'instance')
        || !Number.isSafeInteger(action.uses) || action.uses < 1 || action.uses > 128) throw new Error('Invalid interface action')
      validateLimits({...action.limits, deadline: action.limits.timeout}, 0)
    }
  }
  return interfaces
}

// Resolve only through the exact prepared root; reachability is not authority.
export function bindInterfaceActions(root: string, installation: Installation, actions: readonly InterfaceAction[], grants: readonly string[]): readonly UIAction[] {
  return actions.map(item => {
    const entry = installation.exports.find(entry => entry.name === item.entry)
    if (!entry || entry.conversation) throw new Error('UI action requires a finite prepared export')
    if (entry.permissions.some(id => installation.permissions.includes(id) && !grants.includes(id))) throw new Error('UI action exceeds publisher grants')
    const target = installation.bindings.find(binding => binding.id === entry.target)!
    return {name: item.name, root: reference(root), target: entry.target, permissions: entry.permissions, definition: target.definition, limits: item.limits, uses: item.uses, ...(item.access ? {access: item.access} : {})}
  })
}
