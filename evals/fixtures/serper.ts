import {boundedResponse} from '../../adapters/http/bounded-response.ts'
import {safeLink} from '../../adapters/http/html.ts'
import {isObject} from '../../utils/object.ts'

export const serperDestination = 'https://google.serper.dev/search'

// Both the MCP research scenario and package benchmarks consume organic results.
export async function serperSearch(key: string, query: string, limit: number, signal: AbortSignal) {
  const response = await fetch(serperDestination, {method: 'POST', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    headers: {'X-API-KEY': key, 'content-type': 'application/json'}, body: JSON.stringify({q: query, num: limit})})
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Serper search returned HTTP ' + response.status)
  }
  const data: unknown = await boundedResponse(response, 1 << 20, 'Serper response exceeded 1 MiB').json()
  if (!isObject(data) || !Array.isArray(data.organic)) throw new Error('Serper returned invalid search results')
  const results = []
  for (const row of data.organic) {
    if (!isObject(row) || typeof row.title !== 'string' || typeof row.link !== 'string') continue
    const url = safeLink(row.link)
    if (url) results.push({url, title: row.title, snippet: typeof row.snippet === 'string' ? row.snippet : ''})
    if (results.length === limit) break
  }
  return {results}
}
