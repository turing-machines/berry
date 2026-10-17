import {componentDescriptor} from "../descriptor.ts"
import {readFileSync} from 'node:fs'
import {readProviderDescriptions} from '../models/descriptions.ts'
import {ModelProviderComponent} from '../models/provider.ts'
import {ModelCredential} from '../models/credential.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContent} from '../contracts.ts'
import {type ModelDescriptor, type ModelSessionDescriptor} from '../../machine/models/descriptor.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {address} from '../../machine/memory/value.ts'
import {GeminiLiveResource} from './resource.ts'
import {CloudGeminiLiveResource, cloudModelSessionDescriptor} from './cloud.ts'
import {accountProfile, type AccountModels} from '../models/account.ts'
import type {SessionProfile} from '@berry/cloud-client/gateway'
import type {ModelInventory} from '../../machine/models/provider.ts'

const descriptions = readFileSync(new URL('./models.yaml', import.meta.url), 'utf8')
export function geminiLiveDescriptor(provider: string, connection = 'audio'): ModelSessionDescriptor {
  const descriptor = readProviderDescriptions(provider, descriptions).models.find(model => model.connection === provider + '-' + connection)
  if (!descriptor || descriptor.interaction !== 'session') throw new Error('Unknown session profile')
  return descriptor as ModelSessionDescriptor
}

export class GeminiLiveComponent extends ModelProviderComponent {
  static readonly package = componentDescriptor(new URL("./package.yaml", import.meta.url))
  readonly #credential: ModelCredential
  readonly #content: ComponentContent | undefined
  readonly #account: ComponentHost['accountModels']
  #models: ModelInventory
  #cloud: {profile: SessionProfile; funding: AccountModels} | undefined
  constructor(host?: ComponentHost, installation?: ComponentRecord) {
    super(installation?.id ?? GeminiLiveComponent.package.id)
    this.#credential = new ModelCredential(this.id, host, installation)
    this.#content = host?.access?.content
    this.#account = host?.accountModels
    this.#models = readProviderDescriptions(this.id, descriptions)
  }
  override async start() {
    await this.#credential.open()
    // Cloud Live serves the conversation profile it was qualified with, paid in
    // credits, when this installation holds no key of its own.
    const funding = this.#credential.configured ? undefined : this.#account?.(), conversation = this.id + '-conversation'
    const base = this.#models.models.find(model => model.connection === conversation) as ModelSessionDescriptor | undefined
    const profile = base && accountProfile(funding, 'berry-cloud-gemini-live-v1', base.id)
    if (funding && base && profile) {
      this.#cloud = {profile, funding}
      this.#models = {...this.#models, models: this.#models.models.map(model => model === base
        ? cloudModelSessionDescriptor(base, profile, funding.source, funding.observedAt) : model)}
    }
    return {providers: [this]}
  }
  describe() {return this.#models}
  connect(descriptor: ModelDescriptor, credential: string | undefined, _send: typeof fetch, clock: Clock) {
    if (descriptor.provider !== this.id || descriptor.operation !== 'generation' || descriptor.interaction !== 'session'
      || descriptor.id !== 'gemini-3.8-live' || !['retained', 'stream'].includes(descriptor.output_audio?.delivery ?? '')) throw new Error('Unsupported Gemini Live descriptor')
    if (this.#cloud && descriptor.funding === 'account-quota') {
      if (!this.#content?.retain) return undefined
      return new CloudGeminiLiveResource(descriptor, this.#cloud.profile, this.#cloud.funding.live, clock, this.#content,
        this.#cloud.funding.access(this.#cloud.profile))
    }
    const selected = this.#credential.resolve(credential)
    if (descriptor.session.continuation && !this.#content?.retain) return undefined
    return selected && this.#content ? new GeminiLiveResource(descriptor, selected.value, clock, this.#content,
      {identity: address({endpoint: GeminiLiveResource.endpoint, credential: selected.version}), authorize: () => this.#credential.authorize(selected)}) : undefined
  }
  override async close() {this.#credential.close()}
}
