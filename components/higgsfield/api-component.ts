import {readFileSync} from 'node:fs'
import {ModelProviderComponent} from '../models/provider.ts'
import {ModelCredential} from '../models/credential.ts'
import {readProviderDescriptions} from '../models/descriptions.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ModelDescriptor} from '../../machine/models/descriptor.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {BindingContext} from '../contracts.ts'
import {address} from '../../machine/memory/value.ts'
import {HiggsfieldMedia, implementation} from './media.ts'

const descriptions = readFileSync(new URL('./models.yaml', import.meta.url), 'utf8')
export class HiggsfieldAPIComponent extends ModelProviderComponent {
  static readonly package = {id: 'higgsfield-api', revision: '1', dependencies: [], capabilities: [],
    credentials: [{path: ['secret'], destination: 'model:{id}', environment: ['HF_CREDENTIALS']}],
    configuration: {...ModelCredential.configuration, required: ['secret']},
    presentation: {name: 'Higgsfield API', description: 'Official SDK access to a separately funded Higgsfield developer account. API credits are admitted by Higgsfield, independently of website credits and Berry quota.',
      publisher: 'Berry', version: '1', family: 'model-provider'}}
  readonly #credential: ModelCredential
  readonly #models: ReturnType<typeof readProviderDescriptions>
  readonly #context: BindingContext | undefined
  readonly #stop = new AbortController()
  readonly #running = new Set<Promise<unknown>>()
  constructor(host?: ComponentHost, record?: ComponentRecord) {
    super(record?.id ?? 'higgsfield-api')
    this.#credential = new ModelCredential(this.id, host, record)
    this.#context = host?.access
    this.#models = readProviderDescriptions(this.id, descriptions)
  }
  override async start() {await this.#credential.open(); return {providers: [this]}}
  describe() {return this.#models}
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock) {
    if (descriptor.provider !== this.id || !['image-generation', 'video-generation'].includes(descriptor.operation)) throw new Error('Unsupported Higgsfield model connection')
    const selected = this.#credential.resolve(credential)
    if (!selected) return undefined
    if (!/^[^:\s]+:[^:\s]+$/.test(selected.value)) throw new Error('Higgsfield API credential must be KEY_ID:KEY_SECRET')
    return new HiggsfieldMedia(descriptor, selected.value, {identity: address({implementation, credential: selected.version}),
      authorize: () => this.#credential.authorize(selected)}, this.#context, send, clock, this.#stop.signal, this.#running)
  }
  override async close() {
    this.#stop.abort()
    await Promise.allSettled(this.#running)
    this.#credential.close()
  }
}
