import type {WebReader} from '../http/client.ts'
import {safeLink} from '../http/html.ts'
import {WebError} from '../http/web-url.ts'
import {isObject} from '../../utils/object.ts'
import {cleanText, decodeText, mediaType} from './html.ts'

export async function searchWeb(http: WebReader, query: string, limit: number, bytes: number, signal: AbortSignal) {
  const endpoint = new URL('https://api.mwmbl.org/api/v2/search/')
  endpoint.searchParams.set('q', query)
  const response = await http.read(endpoint.href, bytes, signal, {redirects: false})
  if (response.status === 429) throw new WebError('rate_limited', 'The anonymous Mwmbl search limit was reached')
  if (response.status !== 200) throw new WebError('upstream_error', `Mwmbl search returned HTTP ${response.status}`)
  if (mediaType(response).essence !== 'application/json') throw new WebError('invalid_response', 'Expected JSON search results')
  let data: unknown
  try {data = JSON.parse(decodeText(response))} catch {throw new WebError('invalid_response', 'Invalid search JSON')}
  if (!isObject(data) || !Array.isArray(data.results)) throw new WebError('invalid_response', 'Missing search results')
  const results = [], seen = new Set<string>()
  for (const item of data.results) {
    if (!isObject(item) || typeof item.url !== 'string' || item.url.length > 8192 || typeof item.title !== 'string') continue
    const url = safeLink(item.url), title = cleanText(item.title, 200)
    if (!url || !title || seen.has(url)) continue
    seen.add(url)
    results.push({url, title, snippet: typeof item.content === 'string' ? cleanText(item.content, 500) : ''})
    if (results.length === limit) break
  }
  if (data.results.length && !results.length) throw new WebError('invalid_response', 'Search returned no usable entries')
  return {results}
}
