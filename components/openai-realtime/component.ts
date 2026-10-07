import {readFileSync} from 'node:fs'
import {readProviderDescriptions} from '../models/descriptions.ts'
import {ModelProviderComponent} from '../models/provider.ts'
import {ModelCredential} from '../models/credential.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import {type ModelDescriptor, type SessionDescriptor} from '../../machine/models/descriptor.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {address} from '../../machine/memory/value.ts'
import {OpenAIRealtimeResource} from './resource.ts'

const descriptions = readFileSync(new URL('./models.yaml', import.meta.url), 'utf8')
export function realtimeDescriptor(provider: string): SessionDescriptor {
  const descriptor = readProviderDescriptions(provider, descriptions).models.find(model => model.connection === provider + '-' + 'text')
  if (!descriptor || descriptor.interaction !== 'session') throw new Error('Unknown session profile')
  return descriptor as SessionDescriptor
}

export class OpenAIRealtimeComponent extends ModelProviderComponent {
  static readonly package = {credentials: [{path: ['secret'], destination: 'model:{id}', environment: ['OPENAI_API_KEY']}],
    id: 'openai-realtime', revision: '1', presentation: {name: 'OpenAI Realtime', description: 'Bounded model sessions with explicitly admitted text responses.',
      publisher: 'Berry', version: '1', family: 'model-provider'}, dependencies: [], capabilities: [], configuration: ModelCredential.configuration, defaults: {}}
  readonly #credential: ModelCredential
  constructor(host?: ComponentHost, installation?: ComponentRecord) {
    super(installation?.id ?? OpenAIRealtimeComponent.package.id)
    this.#credential = new ModelCredential(this.id, host, installation)
  }
  override async start() {await this.#credential.open(); return {providers: [this]}}
  describe() {const descriptor = realtimeDescriptor(this.id); return {models: [descriptor], preference: [descriptor.connection]}}
  connect(descriptor: ModelDescriptor, credential: string | undefined, _send: typeof fetch, clock: Clock) {
    if (descriptor.provider !== this.id || descriptor.operation !== 'generation' || descriptor.interaction !== 'session') throw new Error('Unsupported Realtime descriptor')
    const selected = this.#credential.resolve(credential)
    return selected ? new OpenAIRealtimeResource(descriptor, selected.value, clock,
      {identity: address({endpoint: OpenAIRealtimeResource.endpoint, credential: selected.version}), authorize: () => this.#credential.authorize(selected)}) : undefined
  }
  override async close() {this.#credential.close()}
}
