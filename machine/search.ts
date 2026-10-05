import {Resource, type ResourceInterface} from './resource.ts'

export type SearchResult = {title: string; url: string; snippet?: string; date?: string}
export type SearchResponse = {provider: string; results: SearchResult[]; answer?: {text: string; title?: string; url?: string}}
const interfaces = Object.freeze([Object.freeze({name: 'berry.search', version: 1})])

// An identified search connection. Provider observations are evidence, not a
// replacement for opening the returned sources or an authority grant.
export abstract class SearchResource extends Resource {
  readonly #component: string
  readonly #id: string
  protected readonly lifetime = new AbortController()
  protected constructor(component: string, id: string, identity: string) {
    super(identity)
    if (!component.trim() || !id.trim()) throw new Error('Search requires a supplying component and local resource ID')
    this.#component = component; this.#id = id
  }
  get component(): string {return this.#component}
  get id(): string {return this.#id}
  get interfaces(): readonly ResourceInterface[] {return interfaces}
  abstract readonly provider: string
  abstract search(query: string, limit: number, signal: AbortSignal): Promise<SearchResponse>
  // Implementations combine this lifetime with each request signal. Closing
  // access aborts requests; it neither deletes a remote account nor proves that
  // a dispatched request was not processed or charged by its provider.
  close(): void {this.lifetime.abort(new Error('Search resource is closed; no new request may be dispatched'))}
}
