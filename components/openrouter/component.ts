import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ModelProvider} from '../../machine/models/provider.ts'
import type {ModelDescriptor, ModelConnection} from '../../machine/models/catalog.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {OpenRouterGeneration} from './generation.ts'
import {OpenRouterClassification} from './classification.ts'
import {minimaxDialect} from '../../adapters/minimax/dialect.ts'
import {deepseekDialect} from '../../adapters/deepseek/dialect.ts'
import {anthropicDialect} from '../anthropic/dialect.ts'
import {plainDialect} from '../../adapters/models/dialect.ts'
import {generationSettings} from './settings.ts'
import {isObject} from '../../utils/object.ts'

export class OpenRouterComponent extends Component<ComponentContribution> implements ModelProvider {
  static readonly package = {id: 'openrouter', revision: '1', dependencies: [], capabilities: []}
  constructor(_host?: ComponentHost, installation?: ComponentRecord) {
    super(installation?.id ?? 'openrouter')
    const configuration = installation?.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('OpenRouter connections use the model catalog and credential custody')
  }
  start(): ComponentContribution {return {providers: [this]}}
  normalize(value: unknown): unknown {
    return isObject(value) && value.operation === 'generation' && (value.interaction === 'request' || value.interaction === 'stream') && isObject(value.settings)
      ? {...value, settings: generationSettings(value.settings, value.interaction)} : value
  }
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): ModelConnection | undefined {
    if (!credential) return undefined
    return descriptor.operation === 'generation'
      ? {descriptor, generation: new OpenRouterGeneration(descriptor, credential, send, clock,
        descriptor.id === 'minimax/minimax-m3' ? minimaxDialect : descriptor.id.startsWith('anthropic/') ? anthropicDialect
          : descriptor.id.startsWith('deepseek/') ? deepseekDialect : plainDialect)}
      : {descriptor, classification: new OpenRouterClassification(descriptor, credential, send, clock)}
  }
}
