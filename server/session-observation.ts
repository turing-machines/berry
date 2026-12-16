import {isObject} from '../utils/object.ts'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {body, HTTPError, noBody, pathArguments, queryArguments} from './request.ts'
import {observations, type SessionReader} from './session-api.ts'
import {serveSessionResult} from './events.ts'
import {serveFile} from './file-response.ts'
import {isObservation, type matchRoute} from './routes.ts'

export function observationQuery(search?: string) {
  const query = queryArguments(search)
  if (query.includeInput !== undefined && query.includeInput !== 'true' && query.includeInput !== 'false')
    throw new HTTPError(400, 'Expected a boolean includeInput query parameter')
  if (query.tail !== undefined && !/^(0|[1-9]\d*)$/.test(query.tail)) throw new HTTPError(400, 'Expected a nonnegative tail size')
  return {...query, ...(query.includeInput !== undefined && {includeInput: query.includeInput === 'true'}),
    ...(query.tail !== undefined && {tail: Number(query.tail)})}
}

// Both live and dormant placements lend an already scoped reader. HTTP owns
// the same request validation, JSON projection and ranged representation.
export async function serveObservation(route: NonNullable<ReturnType<typeof matchRoute>>, request: IncomingMessage, response: ServerResponse,
  client: SessionReader, requestBytes: number, signal: AbortSignal,
  authorize?: () => void, publishedHistoryOnly?: true) {
  const check = () => {signal.throwIfAborted(); authorize?.()}
  check()
  const session = route.session
  if (!isObservation(route.id)) throw new HTTPError(403, 'This request requires an active runtime')
  response.setHeader('cache-control', 'no-store')
  if (route.id === 'history.readFile') {
    noBody(request)
    const search = new URLSearchParams(route.search)
    const position = search.get('position'), ref = search.get('ref')
    if (search.size !== 2 || position === null || ref === null) throw new HTTPError(400, 'Expected one position and file reference')
    const file = await observations['history.readFile'](client, {data: {sessionId: session, position, ref}, signal, publishedHistoryOnly})
    check()
    return serveFile({...file, etag: '"' + file.sha256 + '"'}, request, response, signal)
  }
  let data: unknown
  if (route.id === 'readSession' || route.id === 'streamSessionEvents') {
    noBody(request)
    data = observationQuery(route.search)
  }
  else data = await body(request, requestBytes)
  if (publishedHistoryOnly && route.id === 'history.readEntries' && (!isObject(data) || data.published !== true))
    throw new HTTPError(403, 'This view can observe only published thread activity')
  check()
  const result = await observations[route.id](client, {data: pathArguments(session, data), signal, publishedHistoryOnly})
  check()
  await serveSessionResult(response, result, signal, 200, check)
}
