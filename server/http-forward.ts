import {request as connect, type IncomingHttpHeaders, type OutgoingHttpHeaders} from 'node:http'
import type {Duplex} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {once} from 'node:events'
import type {RequestHandler, UpgradeHandler} from './listener.ts'
import {bodyBytes, HTTPError} from './request.ts'
import {transferIdleMs} from './routes.ts'

// Forward end-to-end fields, including repeated Set-Cookie. Only the operator
// chooses the upstream. An incoming Host, absolute URL or forwarding header
// cannot select a different socket or assert trusted proxy metadata.
function fields(headers: IncomingHttpHeaders, incoming: boolean): OutgoingHttpHeaders {
  const local = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
    'te', 'trailer', 'transfer-encoding', 'upgrade', ...(headers.connection ?? '').toLowerCase().split(',').map(s => s.trim())])
  const result: OutgoingHttpHeaders = Object.create(null)
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && !local.has(key) && !(incoming && (key === 'forwarded' || key.startsWith('x-forwarded-')))) result[key] = value
  }
  return result
}

// The original upstream and downstream may both have read past the HTTP head.
// Either peer ending, or withdrawal of the caller's borrow, closes the pair.
export async function tunnel(socket: Duplex, head: Buffer, peer: Duplex, initial: Buffer, signal: AbortSignal) {
  try {
    signal.throwIfAborted()
    if (head.length) peer.write(head)
    if (initial.length) socket.write(initial)
    await Promise.race([pipeline(socket, peer, {signal}), pipeline(peer, socket, {signal})])
  } finally {peer.destroy(); socket.destroy()}
}

export type ApplicationHandler = (...args: [...Parameters<RequestHandler>, document?: {bytes: number; render(html: string): string}, body?: Uint8Array | readonly Buffer[], accepted?: (status: number) => Promise<void>]) => Promise<void>

export function forwardHttp(upstream: Readonly<{host: string; port: number; credential?: string}>): {handle: ApplicationHandler; upgrade: UpgradeHandler} {
  const {host, port, credential} = upstream
  const handle: ApplicationHandler = async (request, response, _port, document, body, accepted) => {
    const lifetime = new AbortController(), cancel = () => {if (!response.writableFinished) lifetime.abort()}
    response.once('close', cancel)
    const headers = fields(request.headers, true)
    if (credential) headers['x-berry-upstream'] = credential
    if (document) {
      headers['accept-encoding'] = 'identity'
      for (const field of ['if-none-match', 'if-modified-since', 'range', 'if-range']) delete headers[field]
    }
    const remote = connect({host, port, path: request.url, method: request.method, headers,
      agent: credential ? undefined : false, signal: lifetime.signal})
    let consumed = false
    remote.setTimeout(transferIdleMs, () => remote.destroy(new Error('Application connection timed out')))
    try {
      const received = once(remote, 'response', {signal: lifetime.signal})
      if (body instanceof Uint8Array) remote.end(body)
      else {
        if (body) for (const chunk of body) {
          if (!remote.write(chunk)) await once(remote, 'drain', {signal: lifetime.signal})
        }
        request.pipe(remote)
      }
      const [reply] = await received as [import('node:http').IncomingMessage]
      if (accepted) await accepted(reply.statusCode!)
      const outgoing = fields(reply.headers, false)
      if (document && reply.statusCode === 200 && /^text\/html(?:\s*;|$)/i.test(reply.headers['content-type'] ?? '')) {
        const bytes = await bodyBytes(reply, document.bytes, 'text/html')
        consumed = true
        const html = request.method === 'HEAD' ? undefined : Buffer.from(document.render(Buffer.from(bytes).toString('utf8')))
        for (const field of ['etag', 'last-modified', 'accept-ranges', 'content-length', 'content-md5', 'content-digest']) delete outgoing[field]
        response.writeHead(200, {...outgoing, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-type': 'text/html; charset=utf-8',
          ...(html && {'content-length': html.length})}).end(html)
        return
      }
      response.writeHead(reply.statusCode!, outgoing)
      await pipeline(reply, response, {signal: lifetime.signal})
      consumed = true
    } finally {
      response.off('close', cancel)
      request.unpipe(remote)
      if (!consumed) remote.destroy()
    }
  }
  const upgrade: UpgradeHandler = async (request, socket, head) => {
    if (request.headers.upgrade?.toLowerCase() !== 'websocket') throw new HTTPError(400, 'Expected a WebSocket upgrade')
    const lifetime = new AbortController(), cancel = () => lifetime.abort()
    socket.once('close', cancel)
    const remote = connect({host, port, path: request.url, method: request.method, agent: false,
      headers: {...fields(request.headers, true), ...(credential && {'x-berry-upstream': credential}), connection: 'Upgrade', upgrade: 'websocket'}, signal: lifetime.signal})
    remote.setTimeout(transferIdleMs, () => remote.destroy(new Error('Application upgrade timed out')))
    try {
      const upgraded = once(remote, 'upgrade', {signal: lifetime.signal})
      remote.once('response', reply => {reply.destroy(); remote.destroy(new Error('Application declined the upgrade'))})
      remote.end()
      const [reply, peer, initial] = await upgraded as [import('node:http').IncomingMessage, Duplex, Buffer]
      try {
        const headers = {...fields(reply.headers, false), connection: 'Upgrade', upgrade: 'websocket'}
        socket.write('HTTP/1.1 101 Switching Protocols\r\n' + Object.entries(headers).flatMap(([key, value]) =>
          [value].flat().map(item => key + ': ' + item + '\r\n')).join('') + '\r\n')
        await tunnel(socket, head, peer, initial, lifetime.signal)
      } finally {peer.destroy()}
    } finally {socket.off('close', cancel); remote.destroy()}
  }
  return {handle, upgrade}
}
