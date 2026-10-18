import {bundleLimits} from '../machine/memory/bundle.ts'
import {fileLimits} from '../machine/files.ts'

// The machine's published HTTP API: one entry per operation its listener
// serves. Server dispatch matches every request against this table, so an
// operation outside it is absent, and an entry without a handler does not
// compile (server/http.ts). A remote transport, such as Berry Cloud's relay,
// derives its admission from this table at its pinned revision instead of
// restating paths, headers or allowances. Its imports are plain data, so a
// transport reads it with Node alone.
//
// A path template has literal segments, `:name` parameters and an optional
// final `*`. A literal matches one segment exactly as sent; a parameter
// matches one non-empty segment and is percent-decoded; `*` matches the one or
// more segments that remain. Query parameters outside `query` are refused, and
// each listed one may appear once. An operation that is not `remote` belongs to
// the machine's own host, never to a remote client.

const mib = 1024 * 1024

export type Method = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS'
/** What a request body carries; `none` admits no body. */
export type RequestBody = 'none' | 'json' | 'bundle' | 'file' | 'application'
/** What a successful answer carries. A refusal is always a JSON error object. */
export type ResponseBody = 'json' | 'events' | 'bundle' | 'file' | 'text' | 'application'
export type Route = Readonly<{id: string; method: Method; path: string; query: readonly string[];
  request: RequestBody; response: ResponseBody; remote: boolean}>

/** Byte allowances of the published bodies. A JSON or text answer is bounded
 * by what it projects, and an event stream bounds each event, not its life. */
export const transferLimits = Object.freeze({
  /** One JSON request body. */
  json: 8 * mib,
  /** One machine, observation or resource event, framing included. A port
   * event carries one page, bounded by its requested record limit instead. */
  event: 2 * mib,
  /** One admitted bundle, and an export's allowance unless it requests `bytes`. */
  bundle: bundleLimits.bytes,
  /** One retained file, received or served. */
  file: fileLimits.bytes,
  /** One request body to a machine Service. */
  application: 8 * mib,
  /** One response body from a machine Service. */
  applicationResponse: 64 * mib,
})

/** Request headers a remote client may send and the machine reads, besides Authorization. */
export const requestHeaders: readonly string[] = Object.freeze(['content-type', 'last-event-id', 'range', 'if-range', 'x-berry-filename'])
/** Response headers a remote client may read, besides Content-Type. */
export const responseHeaders: readonly string[] = Object.freeze(['x-berry-request-id', 'content-length', 'content-range', 'content-disposition', 'accept-ranges', 'etag'])

function route<const Id extends string>(id: Id, method: Method, path: string,
  options: Readonly<{query?: readonly string[]; request?: RequestBody; response?: ResponseBody; remote?: false}> = {}): Route & Readonly<{id: Id}> {
  return Object.freeze({id, method, path, query: Object.freeze([...options.query ?? []]),
    request: options.request ?? (['GET', 'HEAD', 'OPTIONS'].includes(method) ? 'none' : 'json'),
    response: options.response ?? 'json', remote: options.remote ?? true})
}
const page = ['after', 'limit'], history = ['before', 'after', 'around', 'limit', 'pending'], calls = ['after', 'limit', 'details']
const application = (method: Method) => ({request: ['GET', 'HEAD', 'OPTIONS'].includes(method) ? 'none' : 'application', response: 'application'}) as const

export const routes = Object.freeze([
  route('machine.get', 'GET', '/machine'),
  route('machine.events', 'GET', '/machine/events', {response: 'events'}),
  route('machine.work', 'GET', '/machine/work', {remote: false}),
  route('machine.history', 'GET', '/machine/history/:revision', {remote: false}),
  route('machine.stop', 'POST', '/machine/stop', {remote: false}),
  route('machine.reset', 'POST', '/reset'),
  route('observations.watch', 'GET', '/observations', {query: ['topics'], response: 'events'}),
  route('targets.list', 'GET', '/targets'),
  route('files.create', 'POST', '/files', {request: 'file'}),
  route('files.get', 'GET', '/files/:file', {response: 'file'}),
  route('files.head', 'HEAD', '/files/:file', {response: 'file'}),
  route('bundles.create', 'POST', '/bundles', {request: 'bundle'}),
  route('bundles.export', 'GET', '/bundles', {query: ['bytes', 'values'], response: 'bundle'}),
  route('bundles.get', 'GET', '/bundles/:bundle', {query: ['bytes', 'values'], response: 'bundle'}),
  route('bundles.inspection', 'GET', '/bundles/:bundle/inspection'),
  route('bundles.inspect', 'POST', '/bundles/:bundle/inspection'),
  route('preparations.list', 'GET', '/preparations'),
  route('preparations.create', 'POST', '/preparations'),
  route('installations.list', 'GET', '/installations'),
  route('installations.update', 'POST', '/installations/:installation'),
  route('calls.list', 'GET', '/calls'),
  route('calls.reconcile', 'POST', '/calls/:call/reconcile'),
  route('agents.open', 'POST', '/agents/:agent/open'),
  route('agents.start', 'POST', '/agents/:agent/sessions'),
  route('sessions.list', 'GET', '/sessions', {query: page}),
  route('sessions.create', 'POST', '/sessions'),
  route('threads.get', 'GET', '/threads/:thread'),
  route('threads.history', 'GET', '/threads/:thread/history', {query: history}),
  route('threads.calls', 'GET', '/threads/:thread/calls', {query: calls}),
  route('threads.messages', 'POST', '/threads/:thread/messages'),
  route('threads.interrupt', 'POST', '/threads/:thread/interrupt'),
  route('threads.close', 'POST', '/threads/:thread/close'),
  route('executions.get', 'GET', '/executions/:execution'),
  route('executions.status', 'GET', '/executions/:execution/status'),
  route('executions.history', 'GET', '/executions/:execution/history', {query: history}),
  route('executions.calls', 'GET', '/executions/:execution/calls', {query: calls}),
  route('values.get', 'GET', '/values/:value'),
  route('ports.read', 'GET', '/ports/:port', {query: page}),
  route('ports.events', 'GET', '/ports/:port/events', {query: page, response: 'events'}),
  route('ports.messages', 'POST', '/ports/:port/messages'),
  route('resources.get', 'GET', '/resources/:resource'),
  route('resources.send', 'POST', '/resources/:resource'),
  route('resources.events', 'GET', '/resources/:resource/events', {response: 'events'}),
  route('resources.stream', 'POST', '/resources/:resource/events', {response: 'events'}),
  // A provider's browser return. Its resource verifies the original pending
  // state and one-use code, so it is admitted without the machine bearer.
  route('resources.callback', 'GET', '/resources/:resource/callback',
    {query: ['connection', 'state', 'code', 'iss', 'error', 'error_description'], response: 'text'}),
  // One HTTP use of a machine Service's exact incarnation (server/service-proxy.ts).
  route('services.get', 'GET', '/services/:service/:incarnation/*', application('GET')),
  route('services.head', 'HEAD', '/services/:service/:incarnation/*', application('HEAD')),
  route('services.options', 'OPTIONS', '/services/:service/:incarnation/*', application('OPTIONS')),
  route('services.post', 'POST', '/services/:service/:incarnation/*', application('POST')),
  route('services.put', 'PUT', '/services/:service/:incarnation/*', application('PUT')),
  route('services.patch', 'PATCH', '/services/:service/:incarnation/*', application('PATCH')),
  route('services.delete', 'DELETE', '/services/:service/:incarnation/*', application('DELETE')),
])

export type PublishedRoute = (typeof routes)[number]
export type RouteId = PublishedRoute['id']
export type RouteMatch = Readonly<{route: PublishedRoute; params: Readonly<Record<string, string>>; rest: string}>

const compiled = routes.map(route => {
  const prefix = route.path.endsWith('/*')
  return {route, prefix, segments: (prefix ? route.path.slice(0, -2) : route.path).split('/').slice(1)}
})

/** The operation serving a method and URL pathname, if the API publishes one.
 * A parameter with invalid percent-encoding throws a URIError. */
export function matchRoute(method: string, pathname: string): RouteMatch | undefined {
  const parts = pathname.split('/').slice(1)
  for (const {route, prefix, segments} of compiled) {
    if (route.method !== method || (prefix ? parts.length <= segments.length : parts.length !== segments.length)) continue
    if (!segments.every((segment, index) => segment.startsWith(':') ? parts[index] !== '' : segment === parts[index])) continue
    const params = Object.fromEntries(segments.flatMap((segment, index) => segment.startsWith(':') ? [[segment.slice(1), decodeURIComponent(parts[index]!)]] : []))
    return {route, params: Object.freeze(params), rest: prefix ? '/' + parts.slice(segments.length).join('/') : ''}
  }
  return undefined
}
