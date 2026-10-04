import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {Search, SearchResponse} from './search.ts'
import {SerperSearch, DuckDuckGoSearch} from './search.ts'
import {PublicHttp, WebError, webFailure} from '../../adapters/http/client.ts'
import {validateInput, validateValue} from '../../machine/control/tool-definition.ts'
import {address} from '../../machine/memory/value.ts'
import {webLimits} from './tools.ts'

export abstract class SearchComponent extends Component<ComponentContribution> implements Search {
  abstract readonly provider: string
  abstract search(query: string, limit: number, signal: AbortSignal): Promise<SearchResponse>
  start(): ComponentContribution {
    const definition = {name: 'web_search', description: `Search the public web with ${this.provider}; returns titles, source URLs and snippets, not full page evidence. Open relevant sources with web_fetch. Provider challenges/failures are errors, never empty results. No cookies or browser interaction. One request, no hidden retry or fallback.`,
      input: {type: 'object' as const, properties: {query: {type: 'string' as const, description: 'Search query, 1–4096 characters.'},
        limit: {type: 'integer' as const, minimum: 1, maximum: 20, description: 'Maximum results, defaults to 10.'}}, required: ['query'], additionalProperties: false}}
    return {bindings: [{id: definition.name, version: address({implementation: 'web-v1', limits: webLimits, definition, provider: this.provider}), tool: {definition,
      execute: async (args, call) => {
        validateInput(definition, args); call.signal.throwIfAborted()
        const {query, limit = 10} = args as {query: string; limit?: number}
        const signal = AbortSignal.any([call.signal, AbortSignal.timeout(webLimits.timeoutMs)])
        try {
          if (!query.trim() || query.length > 4096) throw new WebError('invalid_query', 'Search query requires 1–4096 characters')
          return {isError: false, content: await this.search(query, limit, signal)}
        } catch (error) {call.signal.throwIfAborted(); return {isError: true, content: webFailure(error, signal)}}
      }}}]}
  }
}

export class SerperComponent extends SearchComponent {
  static readonly package = {credentials: [{path: ['secret'], destination: 'search:{id}', environment: ['SERPER_API_KEY']}], id: 'serper', revision: '1', dependencies: [], capabilities: ['web_search'],
    presentation: {name: 'Serper Search', description: 'Google search results through the Serper API. Requires your Serper credential.', publisher: 'Berry', version: '1', family: 'search'},
    configuration: {type: 'object' as const, properties: {secret: {type: 'string' as const,
      description: 'Credential custody name. Authorize search:<instance ID>, for example search:serper. No other search provider is selected when the credential is missing.'}}, additionalProperties: false}, defaults: {}}
  readonly provider = 'serper'
  readonly #host: ComponentHost
  readonly #secret: string | undefined
  readonly #http = new PublicHttp()
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = installation.selection?.configuration ?? {}
    validateValue(configuration, SerperComponent.package.configuration)
    this.#secret = (configuration as {secret?: string}).secret
    this.#host = host
  }
  async search(query: string, limit: number, signal: AbortSignal): Promise<SearchResponse> {
    const key = this.#secret === undefined ? undefined : (await this.#host.secrets?.use(this.#secret, 'search:' + this.id))?.value
    if (!key) throw new WebError('provider_error', 'Serper is not configured. Store a Serper credential and select its custody name in this component. No search was dispatched.')
    return new SerperSearch(this.#http, key).search(query, limit, signal)
  }
}

// Available for an explicit distribution or installation; never a credential fallback.
export class DuckDuckGoComponent extends SearchComponent {
  static readonly package = {id: 'duckduckgo', revision: '1', dependencies: [], capabilities: ['web_search'],
    presentation: {name: 'DuckDuckGo HTML Search', description: 'Public HTML search; challenges are reported explicitly.', publisher: 'Berry', version: '1', family: 'search'}}
  readonly provider = 'duckduckgo'
  readonly #search: DuckDuckGoSearch
  constructor(host: ComponentHost, installation: ComponentRecord) {super(installation.id); void host; this.#search = new DuckDuckGoSearch(new PublicHttp())}
  search(query: string, limit: number, signal: AbortSignal): Promise<SearchResponse> {return this.#search.search(query, limit, signal)}
}
