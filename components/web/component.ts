import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {Workspace} from '../../adapters/workspace/workspace.ts'
import {PublicHttp} from '../../adapters/http/client.ts'
import {DuckDuckGoSearch, SerperSearch} from './search.ts'
import {webTools} from './tools.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {isObject} from '../../utils/object.ts'

export class WebComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'web', revision: '1', dependencies: [], capabilities: ['web_search', 'web_fetch', 'web_preview']}
  readonly #workspace: Workspace | undefined
  readonly #key: string | undefined
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = installation.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('Web has no mutable installation settings')
    this.#workspace = host.workspace; this.#key = host.serperKey
  }
  start(): ComponentContribution {
    const http = new PublicHttp()
    return {bindings: webTools(http, this.#key ? new SerperSearch(http, this.#key) : new DuckDuckGoSearch(http), this.#workspace)}
  }
}
