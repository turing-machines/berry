import { isObject } from '../utils/object.ts'
import { parseYaml } from '../utils/yaml.ts'
import { AnthropicGeneration } from '../adapters/anthropic/generation.ts'
import { OpenRouterGeneration } from '../adapters/openrouter/generation.ts'
import { OpenRouterClassification } from '../adapters/openrouter/classification.ts'
import { minimaxDialect } from '../adapters/minimax/dialect.ts'
import { deepseekDialect } from '../adapters/deepseek/dialect.ts'
import { anthropicDialect } from '../adapters/anthropic/dialect.ts'
import { plainDialect } from '../adapters/models/dialect.ts'
import { ModelCatalog, readModelDescriptor, type ModelConnection, type ModelDescriptor, type ModelAccounting } from '../machine/models/catalog.ts'
import { immutable, type Json } from '../machine/memory/value.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import {generationSettings} from '../adapters/openrouter/settings.ts'

type CatalogDeclaration = Readonly<{ models: readonly ModelDescriptor[]; preference: readonly string[] }>
type Keys = Readonly<{ anthropic?: string; openrouter?: string }>

export function parseModelCatalog(source: string, selected?: readonly string[]): CatalogDeclaration {
  return readModelCatalog(parseYaml(source, 'Invalid model catalog YAML'), selected)
}

export function readModelCatalog(value: unknown, selected?: readonly string[]): CatalogDeclaration {
  const data = immutable(value) as Record<string, Json>
  if (!isObject(data)
    || Object.keys(data).some(k => !['models', 'preference'].includes(k))
    || !Array.isArray(data.models) || !Array.isArray(data.preference)) throw new Error('Invalid model catalog declaration')
  const descriptors = data.models.map(value => {
    // Adapter capabilities are composed before catalog validation and hashing.
    // The YAML continues to own the model's settings and operational defaults.
    const model = value as Record<string, Json>
    return readModelDescriptor(isObject(model) && model.provider === 'openrouter' && model.operation === 'generation'
      && (model.interaction === 'request' || model.interaction === 'stream') && isObject(model.settings)
      ? {...model, settings: generationSettings(model.settings, model.interaction)} : value)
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

export function connectModels(data: CatalogDeclaration, keys: Keys, send: typeof fetch, required = false, accounting?: ModelAccounting): ModelCatalog {
  const connections: ModelConnection[] = []
  for (const descriptor of data.models) {
    if (descriptor.provider === 'anthropic' && descriptor.operation === 'generation') {
      if (keys.anthropic) connections.push({ descriptor, generation: new AnthropicGeneration(descriptor, keys.anthropic, send, new SystemClock()) })
    } else if (descriptor.provider === 'openrouter') {
      if (keys.openrouter) connections.push(descriptor.operation === 'generation'
        ? { descriptor, generation: new OpenRouterGeneration(descriptor, keys.openrouter, send, new SystemClock(),
          descriptor.id === 'minimax/minimax-m3' ? minimaxDialect : descriptor.id.startsWith('anthropic/') ? anthropicDialect
            : descriptor.id.startsWith('deepseek/') ? deepseekDialect : plainDialect) }
        : { descriptor, classification: new OpenRouterClassification(descriptor, keys.openrouter, send, new SystemClock()) })
    } else throw new Error(`Unsupported provider operation: ${descriptor.provider}/${descriptor.operation}`)
  }
  const available = new Set(connections.map(c => c.descriptor.connection))
  if (required) for (const descriptor of data.models) {
    if (!available.has(descriptor.connection)) throw new Error(`Selected model connection has no credentials: ${descriptor.connection}`)
  }
  return new ModelCatalog(connections, data.preference.filter(id => available.has(id)), accounting)
}

export function models(source: string, keys: Keys, send: typeof fetch, selected?: readonly string[]): ModelCatalog {
  return connectModels(parseModelCatalog(source, selected), keys, send, selected !== undefined)
}
