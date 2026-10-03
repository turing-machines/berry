import type {ModelProvider} from './model-provider.ts'
import {AnthropicGeneration} from '../adapters/anthropic/generation.ts'
import {OpenRouterGeneration} from '../adapters/openrouter/generation.ts'
import {OpenRouterClassification} from '../adapters/openrouter/classification.ts'
import {minimaxDialect} from '../adapters/minimax/dialect.ts'
import {deepseekDialect} from '../adapters/deepseek/dialect.ts'
import {anthropicDialect} from '../adapters/anthropic/dialect.ts'
import {plainDialect} from '../adapters/models/dialect.ts'
import {generationSettings} from '../adapters/openrouter/settings.ts'
import {isObject} from '../utils/object.ts'

export const anthropicProvider: ModelProvider = Object.freeze({id: 'anthropic',
  connect(descriptor, credential, send, clock) {
    if (descriptor.operation !== 'generation') throw new Error(`Unsupported provider operation: ${descriptor.provider}/${descriptor.operation}`)
    return credential ? {descriptor, generation: new AnthropicGeneration(descriptor, credential, send, clock)} : undefined
  },
})

export const openRouterProvider: ModelProvider = Object.freeze({id: 'openrouter',
  normalize(value) {
    return isObject(value) && value.operation === 'generation' && (value.interaction === 'request' || value.interaction === 'stream') && isObject(value.settings)
      ? {...value, settings: generationSettings(value.settings, value.interaction)} : value
  },
  connect(descriptor, credential, send, clock) {
    if (!credential) return undefined
    return descriptor.operation === 'generation'
      ? {descriptor, generation: new OpenRouterGeneration(descriptor, credential, send, clock,
        descriptor.id === 'minimax/minimax-m3' ? minimaxDialect : descriptor.id.startsWith('anthropic/') ? anthropicDialect
          : descriptor.id.startsWith('deepseek/') ? deepseekDialect : plainDialect)}
      : {descriptor, classification: new OpenRouterClassification(descriptor, credential, send, clock)}
  },
})

export const modelProviders: readonly ModelProvider[] = Object.freeze([anthropicProvider, openRouterProvider])
