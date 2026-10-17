import type {Clock} from '../control/clock.ts'
import type {ModelOperationResource} from './resource.ts'
import type {ModelDescriptor} from './descriptor.ts'
import {readModelDescriptor} from './descriptor.ts'
import {immutable} from '../memory/value.ts'
import {isObject, hasKeys} from '../../utils/object.ts'

export type ModelInventory = Readonly<{models: readonly ModelDescriptor[]; preference: readonly string[]}>

// An inventory snapshot is validated once per process; its owner is checked on
// every read.
const validated = new WeakSet<object>()

export function readModelInventory(value: unknown, owner?: string): ModelInventory {
  const inventory = isObject(value) && validated.has(value) ? value as ModelInventory : validate(value)
  if (owner !== undefined && inventory.models.some(model => model.provider !== owner)) throw new Error('Model description belongs to another provider: ' + owner)
  return inventory
}

function validate(value: unknown): ModelInventory {
  if (!isObject(value) || !hasKeys(value, ['models', 'preference']) || !Array.isArray(value.models) || !Array.isArray(value.preference))
    throw new Error('Invalid model inventory')
  const models = value.models.map(readModelDescriptor), ids = new Set(models.map(model => model.connection))
  if (ids.size !== models.length || new Set(value.preference).size !== value.preference.length
    || value.preference.some(id => typeof id !== 'string' || !ids.has(id))) throw new Error('Invalid model preference or duplicate connection')
  const inventory = immutable({models, preference: value.preference}) as ModelInventory
  validated.add(inventory)
  return inventory
}

// Descriptions are a pure snapshot of this provider's resources. Discovery IO
// belongs to its lifecycle, never to selection. connect performs no inference or
// IO; credentials never enter a retained descriptor. The connection must supply
// its concrete resource/route identity separately from descriptive observations.
// An authorization recheck precedes dispatch; failed recovery authorization
// retains uncertainty. A credential revision alone proves no upstream account.
export type ModelProvider = Readonly<{
  id: string
  describe(): ModelInventory
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>, clock: Clock): ModelOperationResource | undefined
}>
