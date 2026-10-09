import {readFileSync} from 'node:fs'
import {ModelProviderComponent} from '../models/provider.ts'
import {ModelCredential} from '../models/credential.ts'
import {readProviderDescriptions} from '../models/descriptions.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ModelDescriptor} from '../../machine/models/descriptor.ts'
import type {ModelOperationResource} from '../../machine/models/resource.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {OpenRouterGeneration} from './generation.ts'
import {OpenRouterClassification} from './classification.ts'
import {minimaxDialect} from '../../adapters/minimax/dialect.ts'
import {deepseekDialect} from '../../adapters/deepseek/dialect.ts'
import {anthropicDialect} from '../anthropic/dialect.ts'
import {plainDialect} from '../../adapters/models/dialect.ts'
import {generationSettings} from './settings.ts'
import {isObject} from '../../utils/object.ts'
import {address} from '../../machine/memory/value.ts'
import {OpenRouterMedia, mediaInput, mediaImplementation} from './media.ts'
import type {BindingContext} from '../contracts.ts'

const descriptions = readFileSync(new URL('./models.yaml', import.meta.url), 'utf8')

export class OpenRouterComponent extends ModelProviderComponent {
  static readonly package = {credentials: [{path: ['secret'], destination: 'model:{id}', environment: ['OPENROUTER_API_KEY']}], id: 'openrouter', revision: '2',
    presentation: {name: 'OpenRouter Models', description: 'OpenRouter generation and classification connections across model vendors.', publisher: 'Berry', version: '2', family: 'model-provider'}, dependencies: [], capabilities: [], configuration: ModelCredential.configuration, defaults: {}}
  readonly #credential: ModelCredential
  readonly #models: ReturnType<typeof readProviderDescriptions>
  readonly #access: BindingContext | undefined
  constructor(host?: ComponentHost, installation?: ComponentRecord) {
    super(installation?.id ?? OpenRouterComponent.package.id)
    this.#credential = new ModelCredential(this.id, host, installation)
    this.#access = host?.access
    this.#models = readProviderDescriptions(this.id, descriptions, value => this.#normalize(value))
  }
  override async start() {await this.#credential.open(); return {providers: [this]}}
  describe() {return this.#models}
  #normalize(value: unknown): unknown {
    if (isObject(value) && (value.operation === 'image-generation' || value.operation === 'video-generation') && isObject(value.settings))
      return {...value, input: mediaInput(value.operation, value.settings)}
    return isObject(value) && value.operation === 'generation' && (value.interaction === 'request' || value.interaction === 'stream') && isObject(value.settings)
      ? {...value, settings: generationSettings(value.settings, value.interaction)} : value
  }
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): ModelOperationResource | undefined {
    if (descriptor.provider !== this.id) throw new Error('Model connection belongs to another provider')
    if (descriptor.interaction === 'session' || descriptor.operation !== 'generation' && descriptor.operation !== 'classification'
      && descriptor.operation !== 'image-generation' && descriptor.operation !== 'video-generation')
      throw new Error(`Unsupported provider operation: ${descriptor.provider}/${descriptor.operation}/${descriptor.interaction}`)
    const selected = this.#credential.resolve(credential)
    if (!selected) return undefined
    if (descriptor.operation === 'image-generation' || descriptor.operation === 'video-generation')
      return new OpenRouterMedia(descriptor, selected.value, send, clock, {identity: address({endpoint: OpenRouterMedia.endpoint,
        implementation: mediaImplementation, credential: selected.version}), authorize: () => this.#credential.authorize(selected)}, this.#access)
    if (descriptor.operation !== 'generation' && descriptor.operation !== 'classification') throw new Error('Unsupported text operation')
    const scope = {identity: address({endpoint: descriptor.operation === 'generation' ? OpenRouterGeneration.endpoint : OpenRouterClassification.endpoint,
      credential: selected.version}), authorize: () => this.#credential.authorize(selected)}
    return descriptor.operation === 'generation'
      ? new OpenRouterGeneration(descriptor, selected.value, send, clock, scope,
        descriptor.id === 'minimax/minimax-m3' ? minimaxDialect : descriptor.id.startsWith('anthropic/') ? anthropicDialect
          : descriptor.id.startsWith('deepseek/') ? deepseekDialect : plainDialect)
      : new OpenRouterClassification(descriptor, selected.value, send, clock, scope)
  }
  override async close() {this.#credential.close()}
}
