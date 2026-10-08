import {ModelProviderComponent} from '../models/provider.ts'
import {ModelCredential} from '../models/credential.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ModelDescriptor} from '../../machine/models/descriptor.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {address} from '../../machine/memory/value.ts'
import {readTEIConfiguration, teiConfiguration, teiDescriptor} from './configuration.ts'
import {TEIEmbeddingResource} from './resource.ts'

export class TEIComponent extends ModelProviderComponent {
  static readonly package = {id: 'tei', revision: '1', credentials: [{path: ['secret'], destination: 'model:{id}'}],
    presentation: {name: 'Hugging Face TEI', description: 'Finite embeddings from an independently managed Text Embeddings Inference server, with an explicit model and vector-space declaration.',
      publisher: 'Berry', version: '1', family: 'model-provider'}, dependencies: [], capabilities: [], configuration: teiConfiguration}
  readonly #configuration
  readonly #credential: ModelCredential
  readonly #lifetime = new AbortController()
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    this.#configuration = readTEIConfiguration(installation.selection?.configuration ?? {})
    this.#credential = new ModelCredential(this.id, host, installation)
  }
  override async start() {await this.#credential.open(); return {providers: [this]}}
  describe() {const descriptor = teiDescriptor(this.id, this.#configuration); return {models: [descriptor], preference: [descriptor.connection]}}
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, _clock: Clock) {
    if (address(descriptor) !== address(teiDescriptor(this.id, this.#configuration))) throw new Error('TEI connection requires its exact installed model declaration')
    this.#lifetime.signal.throwIfAborted()
    const selected = this.#credential.resolve(credential)
    return new TEIEmbeddingResource(this.id, this.#configuration, selected?.value, {
      identity: address({installation: this.id, credential: selected?.version ?? null}), signal: this.#lifetime.signal,
      authorize: async () => {if (selected) await this.#credential.authorize(selected)},
    }, send)
  }
  override async close() {this.#lifetime.abort(new Error('TEI connection was closed')); this.#credential.close()}
}
