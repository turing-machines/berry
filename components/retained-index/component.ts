import {Component} from '../../machine/component.ts'
import type {ComponentRecord, ComponentPackage} from '../../machine/components.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {RetainedIndexResource} from './resource.ts'

export class RetainedIndexComponent extends Component<ComponentContribution> {
  static readonly package: ComponentPackage = {id: 'retained-index', revision: '3', dependencies: [], capabilities: ['{id}.inspect', '{id}.page', '{id}.update', '{id}.search'],
    presentation: {name: 'Berry Retained Index', description: 'Bounded lexical and vector retrieval over explicitly supplied passages, using the machine\'s retained Content and State. No automatic history scan or model calls.', publisher: 'Berry', version: '3', family: 'retrieval'},
    configuration: {type: 'object' as const, properties: {corpus: {type: 'string' as const, description: 'Corpus name within this installation. Changing it selects a different scope; existing accepted bindings are not rebound.'}}, additionalProperties: false},
    defaults: {corpus: 'memory'}}
  readonly #corpus: string
  readonly #clock: Clock
  readonly #metadata: boolean
  #resource: RetainedIndexResource | undefined
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id); this.#clock = host.clock
    this.#metadata = installation.selection?.package.revision !== '2'
    const configuration = installation.selection?.configuration ?? RetainedIndexComponent.package.defaults
    validateValue(configuration, RetainedIndexComponent.package.configuration!)
    this.#corpus = (configuration as {corpus?: string}).corpus ?? 'memory'
    if (!this.#corpus.trim() || this.#corpus.length > 128 || this.#corpus.includes('\0')) throw new Error('Corpus name must contain 1-128 characters without NUL')
  }
  start(): ComponentContribution {
    return {views: [{id: 'corpus', title: 'Recall: ' + this.#corpus, profile: 'retrieval-v2', resource: RetainedIndexResource.channelName(this.id)}], bind: access => {
      if (this.#resource) throw new Error('Retained index is already bound')
      const resource = this.#resource = new RetainedIndexResource(this.id, access, this.#corpus, this.#clock, this.#metadata)
      return {value: {resources: [resource], bindings: resource.bindings, channels: [resource]}, close: async () => resource.close()}
    }}
  }
  override async close(): Promise<void> {await this.#resource?.close()}
}

export class RetainedIndexV2 extends RetainedIndexComponent {
  static override readonly package: ComponentPackage = {...RetainedIndexComponent.package, revision: '2',
    presentation: {...RetainedIndexComponent.package.presentation!, version: '2'}}
}
