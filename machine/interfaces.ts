import { immutable } from './memory/value.ts'
import { validateInput, type Schema } from './control/tool-definition.ts'
import { validateLimits } from './control/limits.ts'
import { actionUsesSchema, type UIAction } from './ui/surfaces.ts'
import {actionName} from './ui/content.ts'

export type InterfaceAction = Readonly<{name: string; entry: string; uses: number; limits: UIAction['limits']; access?: NonNullable<UIAction['access']>}>
export type InterfaceOffer = Readonly<{name: string; title: string; fallback: string; format: string; index: string; entry?: string; scope?: 'instance'; events?: 'ag-ui'; actions: readonly InterfaceAction[]}>
export const actionSchema: Schema = {type: 'object', properties: {
  access: {type: 'object', properties: {state: {type: 'string', enum: ['instance']}, input: {type: 'string', enum: ['instance']}, publication: {type: 'string', enum: ['document']}}, additionalProperties: false},
  name: {type: 'string'}, entry: {type: 'string'}, uses: actionUsesSchema,
  limits: {type: 'object', properties: {calls: {type: 'integer'}, steps: {type: 'integer'}, concurrency: {type: 'integer'}, timeout: {type: 'integer'}},
    required: ['calls', 'steps', 'concurrency', 'timeout'], additionalProperties: false}}, required: ['name', 'entry', 'uses', 'limits'], additionalProperties: false}
// File delegation is an explicit packaged-offer contract. Keep the dynamic
// publisher's accepted Tool schema/Target exact; no old grant gains file access.
const interfaceActionSchema: Schema = {...actionSchema, properties: {...actionSchema.properties,
  access: {...actionSchema.properties!.access!, properties: {...actionSchema.properties!.access!.properties,
    files: {type: 'string', enum: ['output']}}}}}
export const interfacesSchema: Schema = {type: 'array', items: {type: 'object', properties: {
  name: {type: 'string'}, title: {type: 'string'}, fallback: {type: 'string'}, format: {type: 'string'}, index: {type: 'string'}, entry: {type: 'string'},
  scope: {type: 'string', enum: ['instance']},
  events: {type: 'string', enum: ['ag-ui']},
  actions: {type: 'array', items: interfaceActionSchema}}, required: ['name', 'title', 'fallback', 'format', 'index', 'actions'], additionalProperties: false}}

export function readInterfaces(value: unknown): readonly InterfaceOffer[] {
  validateInput({name: 'interfaces', description: 'Packaged interface offers', input: interfacesSchema}, value)
  const interfaces = immutable(value) as readonly InterfaceOffer[]
  if (!interfaces.length || interfaces.length > 16 || new Set(interfaces.map(item => item.name)).size !== interfaces.length) throw new Error('Invalid interface count or duplicate name')
  for (const item of interfaces) {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(item.name) || !item.title.trim() || item.title.length > 200 || item.fallback.length > 4000
      || !/^[a-z][a-z0-9.-]{0,63}$/.test(item.format) || !item.index || item.entry !== undefined && !item.entry || item.actions.length > 16
      || item.scope === 'instance' && !item.entry
      || item.events !== undefined && item.scope !== 'instance'
      || new Set(item.actions.map(action => action.name)).size !== item.actions.length) throw new Error('Invalid interface declaration')
    for (const action of item.actions) {
      if (!actionName.test(action.name) || !action.entry
        || action.access !== undefined && (!Object.keys(action.access).length || (action.access.state === 'instance' || action.access.input === 'instance') && item.scope !== 'instance')) throw new Error('Invalid interface action')
      validateLimits({...action.limits, deadline: action.limits.timeout}, 0)
    }
  }
  return interfaces
}
