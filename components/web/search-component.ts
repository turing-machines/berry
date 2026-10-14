import {componentDescriptor} from "../descriptor.ts"
import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {SearchResource} from '../../machine/search.ts'
import {SerperSearch, DuckDuckGoSearch, searchBinding} from './search.ts'
import {PublicHttp} from '../../adapters/http/client.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'

export abstract class SearchComponent extends Component<ComponentContribution> {
  abstract get resource(): SearchResource | undefined
  start(): ComponentContribution | Promise<ComponentContribution> {
    const resource = this.resource
    if (!resource) throw new Error('Search resource is unavailable')
    return {resources: [resource], bindings: [searchBinding(resource)]}
  }
  override async close(): Promise<void> {this.resource?.close()}
}

export class SerperComponent extends SearchComponent {
  static readonly package = componentDescriptor(new URL("./serper/package.yaml", import.meta.url))
  readonly #host: ComponentHost
  readonly #secret: string | undefined
  #resource: SerperSearch | undefined
  get resource(): SerperSearch | undefined {return this.#resource}
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = installation.selection?.configuration ?? {}
    validateValue(configuration, SerperComponent.package.configuration!)
    this.#secret = (configuration as {secret?: string}).secret
    this.#host = host
  }
  override async start(): Promise<ComponentContribution> {
    const custody = this.#host.secrets
    if (this.#secret && !custody) throw new Error('Serper credential custody is unavailable')
    const credential = this.#secret ? await custody!.use(this.#secret, 'search:' + this.id) : undefined
    this.#resource = new SerperSearch(this.id, new PublicHttp(), this.#secret && credential
      ? {secret: this.#secret, custody: custody!, version: credential.version} : undefined)
    return super.start()
  }
}

// Available for an explicit distribution or installation; never a credential fallback.
export class DuckDuckGoComponent extends SearchComponent {
  static readonly package = componentDescriptor(new URL("./duckduckgo/package.yaml", import.meta.url))
  readonly resource: DuckDuckGoSearch
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id); void host
    this.resource = new DuckDuckGoSearch(this.id, new PublicHttp())
  }
}
