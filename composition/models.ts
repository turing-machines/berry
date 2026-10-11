import {defaultModelConnections} from './model-defaults.ts'
import type {ModelOperationResource} from '../machine/models/resource.ts'
import {ModelCatalog, type ModelAccounting} from '../machine/models/catalog.ts'
import {readModelInventory, type ModelProvider, type ModelInventory} from '../machine/models/provider.ts'
import {address, immutable} from '../machine/memory/value.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {AudioAttachments} from '../machine/audio-attachment.ts'

export type ModelKeys = Readonly<Record<string, string | undefined>>

// The existing catalog is a derived view. Only activated contributions supply
// descriptions; neither assembly nor a distribution registry authors model facts.
export function describeModels(providers: readonly ModelProvider[], selected?: readonly string[]): ModelInventory {
  const owners = new Set<string>()
  const inventories = providers.map(provider => {
    if (!provider.id.trim() || owners.has(provider.id)) throw new Error('Invalid or duplicate model provider: ' + provider.id)
    owners.add(provider.id)
    return readModelInventory(provider.describe(), provider.id)
  })
  const data = readModelInventory({models: inventories.flatMap(value => value.models), preference: inventories.flatMap(value => value.preference)})
  if (!selected) return data
  const ids = new Set(data.models.map(model => model.connection))
  if (new Set(selected).size !== selected.length || selected.some(id => !ids.has(id))) throw new Error('Unknown or duplicate selected model connection')
  return immutable({models: data.models.filter(model => selected.includes(model.connection)), preference: data.preference.filter(id => selected.includes(id))})
}

export function models(providers: readonly ModelProvider[], keys: ModelKeys, send: typeof fetch, selected?: readonly string[],
  accounting?: ModelAccounting, preference: readonly string[] = [], resources: readonly ModelOperationResource[] = [], attachments?: AudioAttachments): ModelCatalog {
  const data = describeModels(providers), supplied = new Map(providers.map(provider => [provider.id, provider]))
  if (selected) {
    const ids = new Set([...data.models.map(model => model.connection), ...resources.map(resource => resource.id)])
    if (new Set(selected).size !== selected.length || selected.some(id => !ids.has(id))) throw new Error('Unknown or duplicate selected model connection')
  }
  if (new Set(preference).size !== preference.length || preference.some(id => typeof id !== 'string' || !id.trim())) throw new Error('Invalid model preference')
  const connections: ModelOperationResource[] = resources.filter(resource => !selected || selected.includes(resource.id))
  for (const descriptor of data.models) {
    if (selected && !selected.includes(descriptor.connection)) continue
    const provider = supplied.get(descriptor.provider)!
    const connection = provider.connect(descriptor, keys[provider.id], send, new SystemClock())
    if (connection) {
      if (address(connection.descriptor) !== address(descriptor)) throw new Error('Provider changed the accepted model descriptor: ' + descriptor.connection)
      connections.push(connection)
    } else if (selected) throw new Error('Selected model connection is unavailable: ' + descriptor.connection)
  }
  const available = new Set(connections.map(connection => connection.descriptor.connection))
  return new ModelCatalog(connections, [...new Set([...preference, ...defaultModelConnections, ...data.preference])].filter(id => available.has(id)), accounting, attachments)
}
