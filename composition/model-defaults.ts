import {readFileSync} from 'node:fs'
import {parseYaml} from '../utils/yaml.ts'
import {isObject, hasKeys} from '../utils/object.ts'
import {immutable} from '../machine/memory/value.ts'

export type ModelRoles = Readonly<{generation: Readonly<{request: string; stream: string}>; toolSelection: Readonly<{request: string; stream: string}>; classification: string}>

export function readModelRoles(value: unknown): ModelRoles {
  if (!isObject(value) || !hasKeys(value, ['generation', 'toolSelection', 'classification'])
    || !isObject(value.generation) || !hasKeys(value.generation, ['request', 'stream'])
    || !isObject(value.toolSelection) || !hasKeys(value.toolSelection, ['request', 'stream'])
    || [value.generation.request, value.generation.stream, value.toolSelection.request, value.toolSelection.stream, value.classification].some(item =>
      typeof item !== 'string' || !item.trim() || item.startsWith('@') || item.length > 256))
    throw new Error('Model roles require concrete generation and restricted-tool request/stream, and classification connections')
  return immutable(value) as ModelRoles
}

// The shipped machine is the single authored default policy. Provider catalogs
// own capabilities/prices; roles select connections without changing their identity.
const machine = parseYaml(readFileSync(new URL('../assemblies/assistant/machine.yaml', import.meta.url), 'utf8'), 'Invalid default machine')
export const modelDefaults = readModelRoles(isObject(machine) && isObject(machine.models) ? machine.models.roles : undefined)
export const defaultModelConnections = [modelDefaults.generation.stream, modelDefaults.generation.request, modelDefaults.toolSelection.stream, modelDefaults.toolSelection.request, modelDefaults.classification] as const

// Resolve source-level role references before retaining an assembly. History,
// permissions and preparations always contain the exact concrete connection.
export function modelConnection(value: string, roles: ModelRoles = modelDefaults): string {
  if (!value.startsWith('@models.')) return value
  if (value === '@models.generation.request') return roles.generation.request
  if (value === '@models.generation.stream') return roles.generation.stream
  if (value === '@models.toolSelection.request') return roles.toolSelection.request
  if (value === '@models.toolSelection.stream') return roles.toolSelection.stream
  if (value === '@models.classification') return roles.classification
  throw new Error('Unknown configured model role: ' + value)
}
