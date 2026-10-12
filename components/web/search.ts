import {Parser} from 'htmlparser2'
import {isObject} from '../../utils/object.ts'
import {challenged, cleanText, decodeText, safeLink} from './html.ts'
import {WebError, type WebReader} from '../../adapters/http/client.ts'

import {SearchResource, type SearchResult, type SearchResponse} from '../../machine/search.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {address} from '../../machine/memory/value.ts'
import type {Binding} from '../../machine/control/step.ts'
import {validateInput} from '../../machine/control/tool-definition.ts'
import {webFailure} from '../../adapters/http/client.ts'
import {webLimits} from './tools.ts'

export function searchBinding(resource: SearchResource): Binding {
  const definition = {name: `${resource.component}.search`, title: 'Search', description: `Search the public web with ${resource.provider}; returns titles, source URLs and snippets, not full page evidence. Open relevant sources with an explicitly granted web fetch operation. Provider challenges/failures are errors, never empty results. No cookies or browser interaction. One request, no hidden retry or fallback.`,
    input: {type: 'object' as const, properties: {query: {type: 'string' as const, description: 'Search query, 1–4096 characters.'},
      limit: {type: 'integer' as const, minimum: 1, maximum: 20, description: 'Maximum results, defaults to 10.'}}, required: ['query'], additionalProperties: false}}
  return {id: definition.name, version: address({implementation: 'web-v1', limits: webLimits, definition, resource: resource.identity}), tool: {definition,
    execute: async (args, call) => {
      validateInput(definition, args); call.signal.throwIfAborted()
      const {query, limit = 10} = args as {query: string; limit?: number}
      const signal = AbortSignal.any([call.signal, AbortSignal.timeout(webLimits.timeoutMs)])
      try {
        if (!query.trim() || query.length > 4096) throw new WebError('invalid_query', 'Search query requires 1–4096 characters')
        return {isError: false, content: await resource.search(query, limit, signal)}
      } catch (error) {call.signal.throwIfAborted(); return {isError: true, content: webFailure(error, signal)}}
    }}}
}

// DuckDuckGo's documented non-JavaScript page is an HTML interface, not a
// promised API. A challenge or unrecognized page cannot mean zero results.
export class DuckDuckGoSearch extends SearchResource {
  readonly provider = 'duckduckgo'
  readonly #http: WebReader
  constructor(component: string, http: WebReader) {
    super(component, 'search', address({component, provider: 'duckduckgo', route: 'https://html.duckduckgo.com/html/'}))
    this.#http = http
  }
  async search(query: string, limit: number, signal: AbortSignal): Promise<SearchResponse> {
    signal = AbortSignal.any([signal, this.lifetime.signal]); signal.throwIfAborted()
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`
    const response = await this.#http.read(url, 1048576, signal)
    const html = decodeText(response)
    if (challenged(html) || response.status === 202) throw new WebError('challenged', 'Search provider requires a browser challenge; no search results were accepted')
    if (response.status !== 200) throw new WebError('provider_error', `DuckDuckGo returned HTTP ${response.status}`)
    const results = duckResults(html, limit)
    if (!results.length && !/class=["'][^"']*\bno-results\b/i.test(html)) throw new WebError('invalid_response', 'Search page contained no recognized result list or explicit empty result')
    return {provider: this.provider, results}
  }
}

export function duckResults(html: string, limit: number): SearchResult[] {
  const results: SearchResult[] = []
  let current: SearchResult | undefined, capture: 'title' | 'snippet' | undefined, depth = 0
  const parser = new Parser({
    onopentag(name, attributes) {
      if (capture) { depth++; return }
      const classes = attributes.class?.split(/\s+/) ?? []
      if (name === 'a' && classes.includes('result__a') && attributes.href) {
        let url = safeLink(attributes.href, 'https://html.duckduckgo.com')
        if (url) {
          const parsed = new URL(url)
          if (/(^|\.)duckduckgo\.com$/.test(parsed.hostname) && parsed.pathname.startsWith('/l/')) url = safeLink(parsed.searchParams.get('uddg') ?? '')
        }
        if (!url) return
        if (current) results.push(current)
        current = {title: '', url}; capture = 'title'; depth = 0
      } else if (classes.includes('result__snippet') && current) { current.snippet = ''; capture = 'snippet'; depth = 0 }
    },
    ontext(text) { if (capture && current) current[capture] = ((current[capture] ?? '') + text).slice(0, 4096) },
    onclosetag() { if (capture && depth-- === 0) capture = undefined },
  })
  parser.end(html)
  if (current) results.push(current)
  const seen = new Set<string>()
  return results.filter(result => { if (seen.has(result.url)) return false; seen.add(result.url); return true }).slice(0, limit)
    .map(result => ({...result, title: cleanText(result.title, 512) || result.url, ...(result.snippet ? {snippet: cleanText(result.snippet, 2048)} : {})}))
}

export class SerperSearch extends SearchResource {
  readonly provider = 'serper'
  readonly #http: WebReader
  readonly #access: Readonly<{secret: string; custody: SecretResolver; version: string}> | undefined
  constructor(component: string, http: WebReader, access?: Readonly<{secret: string; custody: SecretResolver; version: string}>) {
    super(component, 'search', address({component, provider: 'serper', route: 'https://google.serper.dev/search',
      credential: access ? {reference: access.secret, custody: access.custody.version, version: access.version} : null}))
    this.#http = http; this.#access = access ? Object.freeze({...access}) : undefined
  }
  async search(query: string, limit: number, signal: AbortSignal): Promise<SearchResponse> {
    signal = AbortSignal.any([signal, this.lifetime.signal]); signal.throwIfAborted()
    const access = this.#access
    if (!access) throw new WebError('provider_error', 'Serper is not configured. Store a Serper credential and select its custody name in this component. No search was dispatched.')
    const credential = await access.custody.use(access.secret, 'search:' + this.component)
    if (credential.version !== access.version) throw new WebError('provider_error', 'Selected search credential changed; prepare a new resource. No search was dispatched.')
    const key = credential.value
    if (!key.trim() || /[\r\n]/.test(key)) throw new WebError('provider_error', 'Invalid Serper credential; no search was dispatched')
    signal.throwIfAborted()
    const response = await this.#http.read('https://google.serper.dev/search', 1048576, signal, {
      method: 'POST', redirects: false, headers: {'content-type': 'application/json', 'x-api-key': key}, body: JSON.stringify({q: query, num: limit}),
    })
    if (response.status !== 200) throw new WebError('provider_error', `Serper returned HTTP ${response.status}`)
    let data: unknown
    try { data = JSON.parse(decodeText(response)) } catch { throw new WebError('invalid_response', 'Search provider returned invalid JSON') }
    if (!isObject(data) || !Array.isArray(data.organic)) throw new WebError('invalid_response', 'Search provider returned no organic result list')
    const results: SearchResult[] = []
    for (const item of data.organic) {
      if (!isObject(item) || typeof item.link !== 'string' || typeof item.title !== 'string') throw new WebError('invalid_response', 'Search provider returned a malformed result')
      const url = safeLink(item.link)
      if (!url) throw new WebError('invalid_response', 'Search result URL is not HTTP(S)')
      if (results.some(result => result.url === url)) continue
      results.push({url, title: cleanText(item.title, 512), ...(typeof item.snippet === 'string' ? {snippet: cleanText(item.snippet, 2048)} : {}), ...(typeof item.date === 'string' ? {date: cleanText(item.date, 128)} : {})})
      if (results.length === limit) break
    }
    const box = data.answerBox
    const answer = isObject(box) && (typeof box.answer === 'string' ? box.answer : typeof box.snippet === 'string' ? box.snippet : undefined)
    return {provider: this.provider, results, ...(answer ? {answer: {text: cleanText(answer, 4096),
      ...(typeof box.title === 'string' ? {title: cleanText(box.title, 512)} : {}),
      ...(typeof box.link === 'string' && safeLink(box.link) ? {url: safeLink(box.link)!} : {})}} : {})}
  }
}
