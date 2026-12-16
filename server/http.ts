import {isObject} from '../utils/object.ts'
import {PortAttachments} from './port-attachments.ts'
import {attachmentBody} from './attachments.ts'
import {observationQuery, serveObservation} from './session-observation.ts'
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {Client} from '../runtime/control/client.ts'
import type {Logger} from '../utils/log.ts'
import {bearer, checkOrigin} from './admission.ts'
import {body, pathArguments, queryArguments, HTTPError, identifyRequest, noBody} from './request.ts'
import {isManagement, isObservation, isPortOperation, matchRoute, sessionPortHeader, type RouteId} from './routes.ts'
import {isSessionMethod, portObservation, sessionMethods} from './session-api.ts'
import {serveSessionResult} from './events.ts'

type Protocol = Readonly<{id: RouteId; serve(request: IncomingMessage, response: ServerResponse,
  client: Client, bytes: number, signal: AbortSignal): Promise<void>}>
type Options = Readonly<{connect(token: string): Client | undefined; requestBytes: number; clientOrigin?: string; authority?: string; publishedHistoryOnly?: true
  resolveEntry?(name: string): string; protocol?: Protocol; log?: Logger; lendPorts?: false; attachments?: PortAttachments
  views?: {open(session: string, surface: string | undefined, signal: AbortSignal): Promise<string>
    serve(id: string, client: Pick<Client, 'readSession'>, request: IncomingMessage, response: ServerResponse, port: number, signal: AbortSignal): Promise<void>}}>

// The handler borrows scoped execution access for one request. A disconnect
// ends observation. Only an explicit cancel operation interrupts accepted work.
export function http(options: Options) {
  const {connect, requestBytes, clientOrigin, log} = options
  const attachments = options.lendPorts === false ? undefined : options.attachments ?? new PortAttachments()
  if (!Number.isSafeInteger(requestBytes) || requestBytes < 1) throw new Error('Invalid request byte capacity')
  return async (request: IncomingMessage, response: ServerResponse, port: number): Promise<void> => {
    const path = request.url ?? ''
    if (checkOrigin(request, response, port, path, clientOrigin, undefined, options.authority)) return
    const credential = bearer(request)
    const route = matchRoute(request.method ?? '', path)
    if (!route || isManagement(route.id)) throw new HTTPError(404, 'Unknown session operation. Check that the client and runtime use the same API.')
    const operation = route.id
    const attachment = attachments?.get(credential)
    const stop = new AbortController()
    const detach = () => stop.abort()
    response.once('close', detach)
    let owned: Client | undefined
    let upload: Awaited<ReturnType<typeof attachmentBody>> | undefined
    try {
      if (attachment && !(route.session === attachment.session && isPortOperation(operation))
        && !await attachment.authorize?.(operation, route.session, stop.signal))
        throw new HTTPError(403, 'This grant only addresses the admitted session ports')
      if (response.destroyed) return
      const open = attachment?.connect ?? (() => connect(credential))
      const client = open()
      if (!client) throw new HTTPError(401, 'Invalid runtime credential')
      owned = client
      log?.emit('trace', 'http.dispatch', {operation, requestId: identifyRequest(response)})
      if (attachment && !attachment.persistent && operation === 'streamSessionEvents' && route.session === attachment.session) {
        noBody(request)
        const output = attachment.claim(portObservation(observationQuery(route.search)))
        stop.signal.addEventListener('abort', attachment.close, {once: true})
        try {return await serveSessionResult(response, await output, stop.signal, 200)}
        finally {attachment.close()}
      }
      if (route.view) {
        if (!options.views) throw new HTTPError(404, 'Unknown web view')
        return await options.views.serve(route.view, client, request, response, port, stop.signal)
      }
      if (operation === options.protocol?.id) return await options.protocol.serve(request, response, client, requestBytes, stop.signal)
      if (operation === 'audio') throw new HTTPError(426, 'Audio requires a WebSocket upgrade')
      if (operation === 'runAgentWithAGUI') throw new HTTPError(404, 'Runtime protocol is unavailable')
      if (isObservation(operation)) return await serveObservation(route, request, response, client, requestBytes, stop.signal, undefined, options.publishedHistoryOnly)
      const session = route.session
      response.setHeader('cache-control', 'no-store')
      if (!isSessionMethod(operation)) throw new HTTPError(404, 'Unknown session operation')
      let data: unknown
      if (operation === 'startSession' || operation === 'writeSessionInput') {
        if (/^multipart\/form-data(?:;|$)/i.test(request.headers['content-type'] ?? ''))
          upload = await attachmentBody(request, requestBytes, stop.signal)
        data = upload ? upload.data : await body(request, requestBytes)
        if (attachment && isObject(data) && Object.hasOwn(data, 'thread')) throw new HTTPError(403, 'This grant only addresses the primary input')
      } else if (operation === 'forkSession') data = await body(request, requestBytes)
      else if (operation === 'openSessionView') data = await body(request, 1024)
      else if (operation === 'configureSession' || operation === 'renameSession') data = await body(request, 8192)
      else {noBody(request); data = queryArguments(route.search)}
      stop.signal.throwIfAborted()
      const result = await sessionMethods[operation](client, {data: pathArguments(session, data), signal: stop.signal,
        ...(attachments && {lendPorts: async start => {
          const {started, token} = await attachments.open(open, client, start)
          owned = undefined
          response.setHeader(sessionPortHeader, token)
          return started
        }}),
        ...(request.headers.accept === 'text/event-stream' && {output: stop.signal}), files: upload?.files, resolveEntry: options.resolveEntry, views: options.views})
      await serveSessionResult(response, result, stop.signal, operation === 'startSession' || operation === 'forkSession' ? 202 : 200)
    } finally {
      upload?.close()
      response.removeListener('close', detach)
      owned?.dispose()
    }
  }
}
