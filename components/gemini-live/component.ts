import {readFileSync} from 'node:fs'
import {readProviderDescriptions} from '../models/descriptions.ts'
import {ModelProviderComponent} from '../models/provider.ts'
import {ModelCredential} from '../models/credential.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContent} from '../contracts.ts'
import {type ModelDescriptor, type SessionDescriptor} from '../../machine/models/descriptor.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {address} from '../../machine/memory/value.ts'
import {GeminiLiveResource} from './resource.ts'

const descriptions = readFileSync(new URL('./models.yaml', import.meta.url), 'utf8')
export function geminiLiveDescriptor(provider: string, connection = 'audio'): SessionDescriptor {
  const descriptor = readProviderDescriptions(provider, descriptions).models.find(model => model.connection === provider + '-' + connection)
  if (!descriptor || descriptor.interaction !== 'session') throw new Error('Unknown session profile')
  return descriptor as SessionDescriptor
}

export class GeminiLiveComponent extends ModelProviderComponent {
  static readonly package = {credentials: [{path: ['secret'], destination: 'model:{id}', environment: ['GEMINI_API_KEY', 'GOOGLE_API_KEY']}],
    id: 'gemini-live', revision: '6', presentation: {name: 'Gemini Live', description: 'Retained speech, bounded continuous audio, provider voice activity and declared function calls.',
      publisher: 'Berry', version: '5', family: 'model-provider'}, dependencies: [], capabilities: [], configuration: ModelCredential.configuration, defaults: {}}
  readonly #credential: ModelCredential
  readonly #content: ComponentContent | undefined
  constructor(host?: ComponentHost, installation?: ComponentRecord) {
    super(installation?.id ?? GeminiLiveComponent.package.id)
    this.#credential = new ModelCredential(this.id, host, installation)
    this.#content = host?.access?.content
  }
  override async start() {await this.#credential.open(); return {providers: [this]}}
  describe() {return readProviderDescriptions(this.id, descriptions)}
  connect(descriptor: ModelDescriptor, credential: string | undefined, _send: typeof fetch, clock: Clock) {
    if (descriptor.provider !== this.id || descriptor.operation !== 'generation' || descriptor.interaction !== 'session'
      || descriptor.id !== 'gemini-3.8-live' || !['retained', 'stream'].includes(descriptor.output_audio?.delivery ?? '')) throw new Error('Unsupported Gemini Live descriptor')
    const selected = this.#credential.resolve(credential)
    if (descriptor.session.continuation && !this.#content?.retain) return undefined
    return selected && this.#content ? new GeminiLiveResource(descriptor, selected.value, clock, this.#content,
      {identity: address({endpoint: GeminiLiveResource.endpoint, credential: selected.version}), authorize: () => this.#credential.authorize(selected)}) : undefined
  }
  override async close() {this.#credential.close()}
}
