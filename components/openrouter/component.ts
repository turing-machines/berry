import {componentDescriptor} from "../descriptor.ts"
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
import {OpenRouterMedia, mediaImplementation} from './media.ts'
import {mediaInput} from '../../machine/models/media.ts'
import type {BindingContext} from '../contracts.ts'
import type {Dialect} from '../../adapters/models/dialect.ts'
import {accountProfile, type AccountModels} from '../models/account.ts'
import type {ModelProfile} from '@berry/cloud-client/gateway'
import type {ModelInventory} from '../../machine/models/provider.ts'
import type {ClassificationDescriptor, GenerationDescriptor, MediaGenerationDescriptor} from '../../machine/models/descriptor.ts'
import {CloudGeneration, cloudGeneration} from './cloud-generation.ts'
import {CloudClassification, cloudClassification} from './cloud-classification.ts'
import {CloudMedia, cloudMedia} from './cloud-media.ts'

const descriptions = readFileSync(new URL('./models.yaml', import.meta.url), 'utf8')

/** One dialect per supplier model, whichever route carries it. */
function dialectOf(id: string): Dialect {
  return id === 'minimax/minimax-m3' ? minimaxDialect : id.startsWith('anthropic/') ? anthropicDialect
    : id.startsWith('deepseek/') ? deepseekDialect : plainDialect
}

// The Cloud profile that funds this supplier model, by the same operation.
function cloudProfile(models: AccountModels | undefined, descriptor: ModelDescriptor): ModelProfile | undefined {
  if (descriptor.operation === 'generation' && descriptor.interaction !== 'session')
    return accountProfile(models, descriptor.interaction === 'stream' ? 'berry-cloud-chat-stream-v1' : 'berry-cloud-chat-request-v1', descriptor.id)
  if (descriptor.operation === 'classification') return accountProfile(models, 'berry-cloud-classification-v1', descriptor.id)
  if (descriptor.operation === 'image-generation' || descriptor.operation === 'video-generation')
    return accountProfile(models, 'berry-cloud-media-v1', descriptor.id, descriptor.operation)
  return undefined
}

// A packaged description's operation settings, independent of any instance.
function normalize(value: unknown): unknown {
  if (isObject(value) && (value.operation === 'image-generation' || value.operation === 'video-generation') && isObject(value.settings))
    return {...value, input: mediaInput(value.operation, value.settings)}
  return isObject(value) && value.operation === 'generation' && (value.interaction === 'request' || value.interaction === 'stream') && isObject(value.settings)
    ? {...value, settings: generationSettings(value.settings, value.interaction)} : value
}

export class OpenRouterComponent extends ModelProviderComponent {
  static readonly package = componentDescriptor(new URL("./package.yaml", import.meta.url))
  readonly #credential: ModelCredential
  #models: ModelInventory
  readonly #access: BindingContext | undefined
  readonly #account: ComponentHost['accountModels']
  // Supplier models this machine reaches through Cloud, by connection.
  #cloud = new Map<string, ModelProfile>()
  #funding: AccountModels | undefined
  constructor(host?: ComponentHost, installation?: ComponentRecord) {
    super(installation?.id ?? OpenRouterComponent.package.id)
    this.#credential = new ModelCredential(this.id, host, installation)
    this.#access = host?.access
    this.#account = host?.accountModels
    this.#models = readProviderDescriptions(this.id, descriptions, normalize)
  }
  override async start() {
    await this.#credential.open()
    // The user's own key carries every model. Without one, each supplier model
    // the account opens keeps its connection and is paid in Cloud credits.
    const funding = this.#credential.configured ? undefined : this.#account?.()
    if (funding) {
      this.#funding = funding
      this.#models = {...this.#models, models: this.#models.models.map(descriptor => {
        const profile = cloudProfile(funding, descriptor)
        if (!profile) return descriptor
        this.#cloud.set(descriptor.connection, profile)
        return profile.profile === 'berry-cloud-classification-v1' ? cloudClassification(descriptor as ClassificationDescriptor, profile, funding.source, funding.observedAt)
          : profile.profile === 'berry-cloud-media-v1' ? cloudMedia(descriptor as MediaGenerationDescriptor, profile, funding.source, funding.observedAt)
            : cloudGeneration(descriptor as GenerationDescriptor, profile as Extract<ModelProfile, {profile: 'berry-cloud-chat-request-v1' | 'berry-cloud-chat-stream-v1'}>, funding.source, funding.observedAt)
      })}
    }
    return {providers: [this]}
  }
  describe() {return this.#models}
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): ModelOperationResource | undefined {
    if (descriptor.provider !== this.id) throw new Error('Model connection belongs to another provider')
    if (descriptor.interaction === 'session' || descriptor.operation !== 'generation' && descriptor.operation !== 'classification'
      && descriptor.operation !== 'image-generation' && descriptor.operation !== 'video-generation')
      throw new Error(`Unsupported provider operation: ${descriptor.provider}/${descriptor.operation}/${descriptor.interaction}`)
    const profile = this.#cloud.get(descriptor.connection), funding = this.#funding
    if (profile && funding && descriptor.funding === 'account-quota') {
      const gateway = funding.gateway(send), access = funding.access(profile)
      if (profile.profile === 'berry-cloud-media-v1') return new CloudMedia(descriptor as MediaGenerationDescriptor, profile, gateway,
        this.#access?.content.retain?.bind(this.#access.content), access)
      if (profile.profile === 'berry-cloud-classification-v1') return new CloudClassification(descriptor as ClassificationDescriptor, profile, gateway, clock, access)
      if (profile.profile === 'berry-cloud-chat-request-v1' || profile.profile === 'berry-cloud-chat-stream-v1')
        return new CloudGeneration(descriptor as GenerationDescriptor, profile, gateway, access, dialectOf(descriptor.id))
      throw new Error('Cloud profile does not match its OpenRouter operation')
    }
    const selected = this.#credential.resolve(credential)
    if (!selected) return undefined
    if (descriptor.operation === 'image-generation' || descriptor.operation === 'video-generation')
      return new OpenRouterMedia(descriptor, selected.value, send, clock, {identity: address({endpoint: OpenRouterMedia.endpoint,
        implementation: mediaImplementation, credential: selected.version}), authorize: () => this.#credential.authorize(selected)}, this.#access)
    if (descriptor.operation !== 'generation' && descriptor.operation !== 'classification') throw new Error('Unsupported text operation')
    const scope = {identity: address({endpoint: descriptor.operation === 'generation' ? OpenRouterGeneration.endpoint : OpenRouterClassification.endpoint,
      credential: selected.version}), authorize: () => this.#credential.authorize(selected)}
    return descriptor.operation === 'generation'
      ? new OpenRouterGeneration(descriptor, selected.value, send, clock, scope, dialectOf(descriptor.id))
      : new OpenRouterClassification(descriptor, selected.value, send, clock, scope)
  }
  override async close() {this.#credential.close()}
}
