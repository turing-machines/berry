import {componentDescriptor} from "../descriptor.ts"
import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {RetainedIndexResource} from './resource.ts'

export class RetainedIndexComponent extends Component<ComponentContribution> {
  static readonly package = componentDescriptor(new URL("./package.yaml", import.meta.url))
  readonly #corpus: string
  readonly #clock: Clock
  #resource: RetainedIndexResource | undefined
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id); this.#clock = host.clock
    const configuration = installation.selection?.configuration ?? RetainedIndexComponent.package.defaults
    validateValue(configuration, RetainedIndexComponent.package.configuration!)
    this.#corpus = (configuration as {corpus?: string}).corpus ?? 'memory'
    if (!this.#corpus.trim() || this.#corpus.length > 128 || this.#corpus.includes('\0')) throw new Error('Corpus name must contain 1-128 characters without NUL')
  }
  start(): ComponentContribution {
    return {views: [{id: 'corpus', title: 'Recall: ' + this.#corpus, profile: 'retrieval-v2', resource: RetainedIndexResource.channelName(this.id)}], bind: access => {
      if (this.#resource) throw new Error('Retained index is already bound')
      const resource = this.#resource = new RetainedIndexResource(this.id, access, this.#corpus, this.#clock)
      return {value: {resources: [resource], bindings: resource.bindings, channels: [resource]}, close: async () => resource.close()}
    }}
  }
  override async close(): Promise<void> {await this.#resource?.close()}
}
