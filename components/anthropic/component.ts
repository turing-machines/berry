import {readFileSync} from 'node:fs'
import {ModelProviderComponent} from '../models/provider.ts'
import {ModelCredential} from '../models/credential.ts'
import {readProviderDescriptions} from '../models/descriptions.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ModelDescriptor} from '../../machine/models/descriptor.ts'
import type {ModelOperationResource} from '../../machine/models/resource.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {AnthropicGeneration} from './generation.ts'
import {address} from '../../machine/memory/value.ts'

const descriptions = readFileSync(new URL('./models.yaml', import.meta.url), 'utf8')

export class AnthropicComponent extends ModelProviderComponent {
  static readonly package = {credentials: [{path: ['secret'], destination: 'model:{id}', environment: ['ANTHROPIC_API_KEY']}], id: 'anthropic', revision: '2',
    presentation: {name: 'Anthropic Models', description: 'Anthropic model connections with provider-specific request and stream support.', publisher: 'Berry', version: '2', family: 'model-provider'}, dependencies: [], capabilities: [], configuration: ModelCredential.configuration, defaults: {}}
  readonly #credential: ModelCredential
  readonly #models: ReturnType<typeof readProviderDescriptions>
  constructor(host?: ComponentHost, installation?: ComponentRecord) {
    super(installation?.id ?? AnthropicComponent.package.id)
    this.#credential = new ModelCredential(this.id, host, installation)
    this.#models = readProviderDescriptions(this.id, descriptions)
  }
  override async start() {await this.#credential.open(); return {providers: [this]}}
  describe() {return this.#models}
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): ModelOperationResource | undefined {
    if (descriptor.provider !== this.id) throw new Error('Model connection belongs to another provider')
    const selected = this.#credential.resolve(credential)
    if (descriptor.operation !== 'generation' || descriptor.interaction === 'session') throw new Error(`Unsupported provider operation: ${descriptor.provider}/${descriptor.operation}/${descriptor.interaction}`)
    return selected ? new AnthropicGeneration(descriptor, selected.value, send, clock, {identity: address({endpoint: AnthropicGeneration.endpoint, credential: selected.version}), authorize: () => this.#credential.authorize(selected)}) : undefined
  }
  override async close() {this.#credential.close()}
}
