import {timingSafeEqual} from 'node:crypto'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {HTTPError} from './request.ts'

export function checkHost(request: IncomingMessage, port: number): void {
  if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(request.headers.host ?? ''))
    throw new HTTPError(403, 'Host or Origin is not allowed')
}

export function checkBearer(request: IncomingMessage, token: string): void {
  const expected = Buffer.from(`Bearer ${token}`), supplied = Buffer.from(request.headers.authorization ?? '')
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new HTTPError(401, 'Bearer token required')
}

export function checkOrigin(request: IncomingMessage, response: ServerResponse, port: number, path: string, clientOrigin?: string): boolean {
  checkHost(request, port)
  const origin = request.headers.origin
  if (origin !== undefined && origin !== clientOrigin) throw new HTTPError(403, 'Host or Origin is not allowed')
  if (origin !== undefined) {
    response.setHeader('access-control-allow-origin', origin)
    response.setHeader('vary', 'Origin')
  }
  if (request.method !== 'OPTIONS' || path.startsWith('/services/')) return false
  const headers = (request.headers['access-control-request-headers'] ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean)
  if (!origin || !['GET', 'HEAD', 'POST'].includes(request.headers['access-control-request-method'] ?? '')
    || headers.some(h => !['authorization', 'content-type', 'last-event-id', 'range', 'if-range', 'x-berry-filename'].includes(h)))
    throw new HTTPError(403, 'Preflight is not allowed')
  response.setHeader('access-control-allow-methods', 'GET, HEAD, POST')
  response.setHeader('access-control-allow-headers', 'Authorization, Content-Type, Last-Event-ID, Range, If-Range, X-Berry-Filename')
  response.writeHead(204).end()
  return true
}

// Callback owners still verify their original state and one-use authorization.
export function authorizationCallback(path: string): RegExpExecArray | null {
  return /^\/resources\/([a-z][a-z0-9-]{0,63})\/callback\?/.exec(path)
}
