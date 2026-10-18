import {request as httpRequest, type IncomingMessage, type ServerResponse} from 'node:http'
import {request as httpsRequest} from 'node:https'
import {once} from 'node:events'
import {Transform} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {ServiceRefusal, type ServiceEndpointUse} from '../machine/services.ts'
import {HTTPError} from './request.ts'
import {transferLimits} from './routes.ts'

export type ServiceRoute = Readonly<{id: string; incarnation: number; path: string}>

export function serviceRoute(path: string): ServiceRoute | undefined {
  if (!path.startsWith('/services/')) return
  const match = /^\/services\/(service%3[Aa][a-f0-9]{64})\/(0|[1-9][0-9]{0,14})(\/[^#\s]*)$/.exec(path)
  if (!match || !Number.isSafeInteger(Number(match[2]))) throw new HTTPError(400, 'Invalid service access route')
  let decoded: string
  try {decoded = decodeURIComponent(match[3]!.split('?')[0]!)} catch {throw new HTTPError(400, 'Invalid application path')}
  if (decoded.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(decoded) || decoded.split('/').some(part => part === '.' || part === '..'))
    throw new HTTPError(400, 'Application path leaves its original endpoint')
  return {id: decodeURIComponent(match[1]!), incarnation: Number(match[2]), path: match[3]!}
}

// The authenticated transport chooses a service and exact incarnation, never
// an upstream URL. Services owns acquisition; this function owns one HTTP use
// of a published services method (server/routes.ts). It neither starts the
// service nor retries an ambiguous application request.
export async function serveService(request: IncomingMessage, response: ServerResponse, route: ServiceRoute,
  acquire: (id: string, signal: AbortSignal) => Promise<ServiceEndpointUse>, lifetime: AbortSignal): Promise<void> {
  if (request.headers.upgrade || request.headers.expect || request.headers['content-encoding']) throw new HTTPError(400, 'Unsupported application request')
  let use: ServiceEndpointUse
  try {use = await acquire(route.id, lifetime)}
  catch (error) {if (error instanceof ServiceRefusal) throw new HTTPError(409, error.message); throw error}
  if (use.incarnation !== route.incarnation) throw new HTTPError(409, 'The original service incarnation is unavailable')
  use.signal.throwIfAborted()
  const endpoint = new URL(use.endpoint.url), base = endpoint.pathname.endsWith('/') ? endpoint.pathname : endpoint.pathname + '/'
  const target = new URL(base + route.path.slice(1), endpoint)
  if (target.origin !== endpoint.origin || !target.pathname.startsWith(base)) throw new HTTPError(400, 'Application request left its endpoint')
  const cancel = new AbortController(), signal = AbortSignal.any([use.signal, cancel.signal])
  const headers: Record<string, string | string[]> = {host: target.host, connection: 'close'}
  for (const name of ['content-type', 'accept', 'range', 'if-range', 'if-match', 'if-none-match', 'if-modified-since', 'content-language']) {
    const value = request.headers[name]
    if (value !== undefined) headers[name] = value
  }
  // Owner authentication stops here. Application credentials are explicitly
  // separated by the admitted upstream gateway, and never infer machine access.
  for (const name of ['authorization', 'cookie']) {
    const value = request.headers['x-berry-application-' + name]
    if (typeof value === 'string') headers[name] = value
  }
  if (request.headers['x-berry-application-origin'] !== undefined) headers.origin = endpoint.origin
  const clientOrigin = request.headers['x-berry-application-client-origin']
  if (typeof clientOrigin === 'string') {
    const client = new URL(clientOrigin)
    if (client.origin !== clientOrigin || !['http:', 'https:'].includes(client.protocol)) throw new HTTPError(400, 'Invalid application client origin')
    headers['x-berry-client-origin'] = clientOrigin
  }
  const upstream = (endpoint.protocol === 'https:' ? httpsRequest : httpRequest)(target,
    {method: request.method, headers, signal, agent: false, maxHeaderSize: 16384})
  const abort = () => {upstream.destroy(); if (response.headersSent) response.destroy()}
  signal.addEventListener('abort', abort, {once: true})
  upstream.on('error', () => {})
  upstream.on('upgrade', (_response, socket) => {socket.destroy(); cancel.abort()})
  upstream.setTimeout(15000, () => cancel.abort())
  const bound = (maximum: number) => {
    let bytes = 0
    return new Transform({transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length
      done(signal.aborted || bytes > maximum ? new Error('Application transfer ended or exceeded its allowance') : null, chunk)
    }})
  }
  try {
    const received = once(upstream, 'response', {signal}) as Promise<[IncomingMessage]>
    const sending = pipeline(request, bound(['GET', 'HEAD', 'OPTIONS'].includes(request.method!) ? 0 : transferLimits.application), upstream, {signal})
    void sending.catch(() => cancel.abort())
    const [result] = await received
    signal.throwIfAborted()
    const outgoing: Record<string, string | string[]> = {'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff'}
    for (const name of ['content-type', 'content-length', 'content-encoding', 'content-range', 'accept-ranges', 'etag', 'last-modified',
      'content-disposition', 'content-security-policy', 'x-frame-options', 'set-cookie', 'vary', 'allow', 'www-authenticate']) {
      const value = result.headers[name]
      if (value !== undefined) outgoing[name] = value
    }
    if (result.headers.location) {
      const location = new URL(result.headers.location, target)
      if (location.origin === endpoint.origin && !location.pathname.startsWith(base)) throw new HTTPError(502, 'Application redirect leaves its endpoint')
      outgoing.location = location.origin === endpoint.origin && location.pathname.startsWith(base)
        ? '/' + location.pathname.slice(base.length) + location.search + location.hash : location.href
    }
    response.writeHead(result.statusCode ?? 502, outgoing)
    await Promise.all([sending, pipeline(result, bound(transferLimits.applicationResponse), response, {signal})])
  } finally {signal.removeEventListener('abort', abort); upstream.destroy()}
}
