import {readFileSync} from 'node:fs'
import {ModelProviderComponent} from '../models/provider.ts'
import {ModelCredential} from '../models/credential.ts'
import {readProviderDescriptions} from '../models/descriptions.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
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

const descriptions = readFileSync(new URL('./models.yaml', import.meta.url), 'utf8')

export class OpenRouterComponent extends ModelProviderComponent {
  static readonly package = {credentials: [{path: ['secret'], destination: 'model:{id}', environment: ['OPENROUTER_API_KEY']}], id: 'openrouter', revision: '2',
    presentation: {name: 'OpenRouter Models', description: 'OpenRouter generation and classification connections across model vendors.', publisher: 'Berry', version: '2', family: 'model-provider'}, dependencies: [], capabilities: [], configuration: ModelCredential.configuration, defaults: {}}
  readonly #credential: ModelCredential
  readonly #models: ReturnType<typeof readProviderDescriptions>
  constructor(host?: ComponentHost, installation?: ComponentRecord) {
    super(installation?.id ?? OpenRouterComponent.package.id)
    this.#credential = new ModelCredential(this.id, host, installation)
    this.#models = readProviderDescriptions(this.id, descriptions, value => this.#normalize(value))
  }
  override async start() {await this.#credential.open(); return {providers: [this]}}
  describe() {return this.#models}
  #normalize(value: unknown): unknown {
    return isObject(value) && value.operation === 'generation' && (value.interaction === 'request' || value.interaction === 'stream') && isObject(value.settings)
      ? {...value, settings: generationSettings(value.settings, value.interaction)} : value
  }
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): ModelConnection | undefined {
    if (descriptor.provider !== this.id) throw new Error('Model connection belongs to another provider')
    credential = this.#credential.resolve(credential)
    if (!credential) return undefined
    return descriptor.operation === 'generation'
      ? {descriptor, generation: new OpenRouterGeneration(descriptor, credential, send, clock,
        descriptor.id === 'minimax/minimax-m3' ? minimaxDialect : descriptor.id.startsWith('anthropic/') ? anthropicDialect
          : descriptor.id.startsWith('deepseek/') ? deepseekDialect : plainDialect)}
      : {descriptor, classification: new OpenRouterClassification(descriptor, credential, send, clock)}
  }
  override async close() {this.#credential.close()}
}
