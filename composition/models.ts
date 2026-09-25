import { parseDocument } from 'yaml'
import { AnthropicGeneration } from '../adapters/anthropic/generation.ts'
import { OpenRouterGeneration } from '../adapters/openrouter/generation.ts'
import { OpenRouterClassification } from '../adapters/openrouter/classification.ts'
import { ModelCatalog, readModelDescriptor, type ModelConnection, type ModelDescriptor } from '../machine/models/catalog.ts'
import { immutable, type Json } from '../machine/history/value.ts'
import { SystemClock } from '../adapters/clock/system.ts'

type CatalogDeclaration = Readonly<{ models: readonly ModelDescriptor[]; preference: readonly string[] }>
type Keys = Readonly<{ anthropic?: string; openrouter?: string }>

export function parseModelCatalog(source: string, selected?: readonly string[]): CatalogDeclaration {
  const document = parseDocument(source, { version: '1.2', uniqueKeys: true, stringKeys: true, merge: false })
  if (document.errors.length || document.warnings.length) throw new Error('Invalid model catalog YAML')
  return readModelCatalog(document.toJS({ maxAliasCount: 0 }), selected)
}

export function readModelCatalog(value: Json, selected?: readonly string[]): CatalogDeclaration {
  const data = immutable(value) as Record<string, Json>
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || Object.keys(data).some(k => !['models', 'preference'].includes(k))
    || !Array.isArray(data.models) || !Array.isArray(data.preference)) throw new Error('Invalid model catalog declaration')
  const descriptors = data.models.map(readModelDescriptor)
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

export function connectModels(data: CatalogDeclaration, keys: Keys, send: typeof fetch, required = false): ModelCatalog {
  const connections: ModelConnection[] = []
  for (const descriptor of data.models) {
    if (descriptor.provider === 'anthropic' && descriptor.operation === 'generation') {
      if (keys.anthropic) connections.push({ descriptor, generation: new AnthropicGeneration(descriptor, keys.anthropic, send) })
    } else if (descriptor.provider === 'openrouter') {
      if (keys.openrouter) connections.push(descriptor.operation === 'generation'
        ? { descriptor, generation: new OpenRouterGeneration(descriptor, keys.openrouter, send, new SystemClock()) }
        : { descriptor, classification: new OpenRouterClassification(descriptor, keys.openrouter, send) })
    } else throw new Error(`Unsupported provider operation: ${descriptor.provider}/${descriptor.operation}`)
  }
  const available = new Set(connections.map(c => c.descriptor.connection))
  if (required) for (const descriptor of data.models) {
    if (!available.has(descriptor.connection)) throw new Error(`Selected model connection has no credentials: ${descriptor.connection}`)
  }
  return new ModelCatalog(connections, data.preference.filter(id => available.has(id)))
}

export function models(source: string, keys: Keys, send: typeof fetch, selected?: readonly string[]): ModelCatalog {
  return connectModels(parseModelCatalog(source, selected), keys, send, selected !== undefined)
}
