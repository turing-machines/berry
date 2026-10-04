import { isObject } from '../utils/object.ts'
import { parseYaml } from '../utils/yaml.ts'
import { ModelCatalog, readModelDescriptor, type ModelConnection, type ModelDescriptor, type ModelAccounting } from '../machine/models/catalog.ts'
import { address, immutable, type Json } from '../machine/memory/value.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import type {ModelProvider} from '../machine/models/provider.ts'
import {modelProviders} from './model-providers.ts'

type CatalogDeclaration = Readonly<{ models: readonly ModelDescriptor[]; preference: readonly string[] }>
type Keys = Readonly<Record<string, string | undefined>>

function providersById(providers: readonly ModelProvider[]) {
  const result = new Map<string, ModelProvider>()
  for (const provider of providers) {
    if (!provider.id.trim() || result.has(provider.id)) throw new Error('Invalid or duplicate model provider: ' + provider.id)
    result.set(provider.id, provider)
  }
  return result
}

export function parseModelCatalog(source: string, selected?: readonly string[], providers: readonly ModelProvider[] = modelProviders): CatalogDeclaration {
  return readModelCatalog(parseYaml(source, 'Invalid model catalog YAML'), selected, providers)
}

export function readModelCatalog(value: unknown, selected?: readonly string[], providers: readonly ModelProvider[] = modelProviders): CatalogDeclaration {
  const supplied = providersById(providers)
  const data = immutable(value) as Record<string, Json>
  if (!isObject(data)
    || Object.keys(data).some(k => !['models', 'preference'].includes(k))
    || !Array.isArray(data.models) || !Array.isArray(data.preference)) throw new Error('Invalid model catalog declaration')
  const descriptors = data.models.map(value => {
    // Adapter capabilities are composed before catalog validation and hashing.
    // The YAML continues to own the model's settings and operational defaults.
    const model = value as Record<string, Json>
    const provider = isObject(model) && typeof model.provider === 'string' ? supplied.get(model.provider) : undefined
    if (!provider) throw new Error('Model provider is not installed')
    return readModelDescriptor(provider.normalize ? provider.normalize(value) : value)
  })
  const ids = new Set(descriptors.map(d => d.connection))
  const preference = data.preference
  if (ids.size !== descriptors.length || new Set(preference).size !== preference.length
    || preference.some(id => typeof id !== 'string' || !ids.has(id))) throw new Error('Invalid model catalog preference or duplicate connection')
  if (selected && (new Set(selected).size !== selected.length || selected.some(id => !ids.has(id)))) {
    throw new Error('Unknown or duplicate selected model connection')
  }
  return immutable({ models: descriptors.filter(descriptor => !selected || selected.includes(descriptor.connection)),
    preference: (preference as string[]).filter(id => !selected || selected.includes(id)) })
}

export function connectModels(data: CatalogDeclaration, keys: Keys, send: typeof fetch, required = false, accounting?: ModelAccounting,
  providers: readonly ModelProvider[] = modelProviders): ModelCatalog {
  const supplied = providersById(providers)
  const connections: ModelConnection[] = []
  for (const descriptor of data.models) {
    const provider = supplied.get(descriptor.provider)
    if (!provider) throw new Error('Model provider is not installed: ' + descriptor.provider)
    const connection = provider.connect(descriptor, keys[provider.id], send, new SystemClock())
    if (connection) {
      if (address(connection.descriptor) !== address(descriptor)) throw new Error('Provider changed the accepted model descriptor: ' + descriptor.connection)
      connections.push(connection)
    }
  }
  const available = new Set(connections.map(c => c.descriptor.connection))
  if (required) for (const descriptor of data.models) {
    if (!available.has(descriptor.connection)) throw new Error(`Selected model connection has no credentials: ${descriptor.connection}`)
  }
  return new ModelCatalog(connections, data.preference.filter(id => available.has(id)), accounting)
}

export function models(source: string, keys: Keys, send: typeof fetch, selected?: readonly string[], providers: readonly ModelProvider[] = modelProviders): ModelCatalog {
  return connectModels(parseModelCatalog(source, selected, providers), keys, send, selected !== undefined, undefined, providers)
}
