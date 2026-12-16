import type {IncomingMessage, ServerResponse} from 'node:http'
import {HTTPError} from './request.ts'
import {matchRoute, sessionPortHeader} from './routes.ts'

// Authentication receives exactly one bearer. No request header can mint
// permissions or name a different principal on the host's behalf.
export function bearer(request: IncomingMessage): string {
  const values = request.headersDistinct.authorization
  if (values?.length !== 1) throw new HTTPError(401, 'Bearer token required')
  const token = /^Bearer ([\x21-\x7e]+)$/.exec(values[0]!)?.[1]
  if (!token) throw new HTTPError(401, 'Bearer token required')
  return token
}

export function requestOrigin(request: IncomingMessage, port: number, clientOrigin?: string, authority?: string) {
  const host = request.headers.host
  if (!host || (host !== authority && ![`127.0.0.1:${port}`, `localhost:${port}`].includes(host))) throw new HTTPError(403, 'Host is not allowed')
  const origin = request.headers.origin
  if (origin !== undefined && origin !== clientOrigin) throw new HTTPError(403, 'Origin is not allowed')
  return origin
}

export function checkOrigin(request: IncomingMessage, response: ServerResponse, port: number, path: string, clientOrigin?: string,
  matched?: boolean, authority?: string): boolean {
  const origin = requestOrigin(request, port, clientOrigin, authority)
  if (origin !== undefined) {
    response.setHeader('access-control-allow-origin', origin)
    response.setHeader('access-control-expose-headers', 'x-berry-request-id, content-range, content-disposition, accept-ranges, etag, ' + sessionPortHeader)
    response.setHeader('vary', 'Origin')
  }
  if (request.method !== 'OPTIONS') return false
  const method = request.headers['access-control-request-method'] ?? ''
  const headers = (request.headers['access-control-request-headers'] ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean)
  const route = matchRoute(method, path)
  const allowed = ['authorization', 'content-type', 'accept', ...(route?.id === 'history.readFile' ? ['range', 'if-range', 'if-match'] : [])]
  if (!origin || !(matched ?? route) || headers.some(h => !allowed.includes(h))) {
    throw new HTTPError(403, 'Preflight is not allowed')
  }
  response.setHeader('access-control-allow-methods', method)
  response.setHeader('access-control-allow-headers', allowed.join(', '))
  response.writeHead(204).end()
  return true
}
