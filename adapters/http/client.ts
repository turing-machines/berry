// Shared bounded public HTTP transport. Component protocols own their payloads.
import {lookup} from 'node:dns/promises'
import {request as http, type IncomingMessage, type RequestOptions} from 'node:http'
import {request as https} from 'node:https'
import {BlockList, isIP} from 'node:net'
import {createBrotliDecompress, createGunzip, createInflate} from 'node:zlib'
import type {Readable} from 'node:stream'
import {once} from 'node:events'

export class WebError extends Error {
  readonly code: string
  constructor(code: string, message: string) { super(message); this.code = code }
}

const denied = new BlockList()
for (const [network, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) denied.addSubnet(network, prefix, 'ipv4')
denied.addAddress('168.63.129.16', 'ipv4')
for (const [network, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) denied.addSubnet(network, prefix, 'ipv6')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

export const publicAddress = (address: string): boolean => isIP(address) === 4 ? !denied.check(address, 'ipv4')
  : isIP(address) === 6 && globalV6.check(address, 'ipv6') && !denied.check(address, 'ipv6')

export function webURL(raw: string, base?: string): URL {
  let url: URL
  try { url = new URL(raw, base) } catch { throw new WebError('invalid_url', 'Expected an absolute HTTP(S) URL') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new WebError('invalid_url', 'Public web URLs require HTTP(S), a standard port and no credentials')
  }
  url.hash = ''
  return url
}

export type WebHead = Readonly<{url: string; status: number; headers: Readonly<Record<string, string>>}>
export type WebResponse = WebHead & Readonly<{bytes: Buffer}>
// A body is sent as given: bytes, or a stream of a length its headers declare.
export type WebRequest = Readonly<{method?: 'GET' | 'HEAD' | 'POST' | 'PUT'; headers?: Readonly<Record<string, string>>;
  body?: string | Uint8Array | AsyncIterable<Uint8Array>; redirects?: boolean; dispatch?: () => Promise<void>}>
export interface WebReader {
  read(url: string, maximum: number, signal: AbortSignal, request?: WebRequest): Promise<WebResponse>
}
// A response of any size: its decoded body streams to receive while the
// connection is open, under the same address and redirect policy as read.
export interface WebStream {
  stream<T>(url: string, signal: AbortSignal, receive: (head: WebHead, body: AsyncIterable<Buffer>) => Promise<T>, request?: WebRequest): Promise<T>
}
type Request = (url: URL, options: RequestOptions, receive: (message: IncomingMessage) => void) => ReturnType<typeof http>

// A single deadline supplied by the caller spans DNS, redirects and decoded
// body consumption. DNS answers are checked once and pinned to this connection.
// There are no cookies, proxy environment variables or implicit retries.
export class PublicHttp implements WebReader, WebStream {
  readonly #lookup: typeof lookup
  readonly #request: Request
  constructor(options: {lookup?: typeof lookup; request?: Request} = {}) {
    this.#lookup = options.lookup ?? lookup
    this.#request = options.request ?? ((url, options, receive) => (url.protocol === 'https:' ? https : http)(url, options, receive))
  }

  async read(raw: string, maximum: number, signal: AbortSignal, options: WebRequest = {}): Promise<WebResponse> {
    if (!Number.isSafeInteger(maximum) || maximum < 1) throw new Error('Invalid HTTP byte allowance')
    const limit = () => new WebError('response_too_large', `Response exceeds ${maximum} bytes; no partial content was accepted`)
    return this.#respond(raw, signal, options, async (head, body, declared) => {
      if (declared > maximum) throw limit()
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of body) {
        if ((size += chunk.length) > maximum) throw limit()
        chunks.push(chunk)
      }
      return {...head, bytes: Buffer.concat(chunks, size)}
    }, maximum)
  }

  stream<T>(raw: string, signal: AbortSignal, receive: (head: WebHead, body: AsyncIterable<Buffer>) => Promise<T>, options: WebRequest = {}): Promise<T> {
    return this.#respond(raw, signal, options, (head, body) => receive(head, body))
  }

  async #respond<T>(raw: string, signal: AbortSignal, options: WebRequest,
    receive: (head: WebHead, body: AsyncIterable<Buffer>, declared: number) => Promise<T>, maximum = Infinity): Promise<T> {
    let url = webURL(raw)
    for (let hop = 0; hop <= 5; hop++) {
      signal.throwIfAborted()
      const response = await this.#open(url, signal, options)
      try {
        const status = response.statusCode ?? 0
        if ([301, 302, 303, 307, 308].includes(status)) {
          if (options.redirects === false || options.method === 'POST' || options.method === 'PUT') throw new WebError('redirect_refused', 'This endpoint must not redirect')
          if (!response.headers.location) throw new WebError('invalid_response', 'HTTP redirect has no Location')
          const next = webURL(response.headers.location, url.href)
          if (url.protocol === 'https:' && next.protocol !== 'https:') throw new WebError('redirect_refused', 'HTTPS downgrade refused')
          url = next
          continue
        }
        const headers: Record<string, string> = {}
        // Cookies and arbitrary upstream headers never become model context.
        for (const key of ['content-type', 'content-length', 'etag', 'last-modified', 'retry-after']) {
          const value = response.headers[key]
          if (typeof value === 'string') headers[key] = value
        }
        const head = {url: url.href, status, headers}
        if (options.method === 'HEAD') return await receive(head, (async function* () {})(), 0)
        const encoding = response.headers['content-encoding']?.toLowerCase() ?? 'identity'
        const decoder = encoding === 'gzip' ? createGunzip() : encoding === 'br' ? createBrotliDecompress()
          : encoding === 'deflate' ? createInflate() : undefined
        if (!decoder && encoding !== 'identity') throw new WebError('unsupported_encoding', 'Unsupported HTTP content encoding')
        let received = 0
        // A bounded reader stops the encoded transfer too, before decoding it.
        response.on('data', (chunk: Buffer) => {
          if ((received += chunk.length) > maximum) response.destroy(new WebError('response_too_large', `Response exceeds ${maximum} bytes; no partial content was accepted`))
        })
        const stream: Readable = decoder ? response.pipe(decoder) : response
        const failed = (error: Error) => { decoder?.destroy(error) }
        response.on('error', failed)
        try {
          const body = async function* () {
            for await (const chunk of stream) {
              signal.throwIfAborted()
              yield chunk as Buffer
            }
            if (!response.complete) throw new WebError('interrupted', 'HTTP body ended before the response completed')
          }
          return await receive(head, body(), Number(response.headers['content-length']))
        } finally { decoder?.destroy(); response.removeListener('error', failed) }
      } finally { response.destroy() }
    }
    throw new WebError('too_many_redirects', 'Public web request exceeded five redirects')
  }

  #open(url: URL, signal: AbortSignal, options: WebRequest): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason)
      if (signal.aborted) { abort(); return }
      signal.addEventListener('abort', abort, {once: true})
      const finish = <T>(action: (value: T) => void, value: T) => { signal.removeEventListener('abort', abort); action(value) }
      const hostname = url.hostname.replace(/^\[|\]$/g, '')
      const literal = isIP(hostname)
      const addresses = literal ? Promise.resolve([{address: hostname, family: literal}]) : this.#lookup(hostname, {all: true})
      void addresses.then(async addresses => {
        signal.throwIfAborted()
        if (!addresses.length || addresses.some(item => !publicAddress(item.address))) throw new WebError('address_refused', 'Public web access refuses private, local and reserved addresses')
        const pinned = addresses[0]!
        // Effect owners retain admission after public-address validation and
        // before any request can leave this process. This is not a retry loop.
        await options.dispatch?.()
        signal.throwIfAborted()
        const request = this.#request(url, {method: options.method ?? 'GET', signal, agent: false, maxHeaderSize: 16384,
          headers: {'user-agent': 'Berry/1.0', accept: '*/*', 'accept-encoding': 'gzip, deflate, br', ...options.headers},
          lookup: (_host, options, done) => {
            if (typeof options === 'object' && options.all) done(null, addresses)
            else done(null, pinned.address, pinned.family)
          },
        }, response => finish(resolve, response))
        request.once('error', error => finish(reject, error))
        const body = options.body
        if (body === undefined || typeof body === 'string' || body instanceof Uint8Array) request.end(body)
        else {
          // A streamed body keeps to the connection's pace.
          for await (const chunk of body) {
            signal.throwIfAborted()
            if (!request.write(chunk)) await once(request, 'drain', {signal})
          }
          request.end()
        }
      }).catch(error => finish(reject, error))
    })
  }
}

// Only errors authored at this boundary or known transport codes are exposed.
// In particular an upstream exception must never reveal request headers/keys.
export function webFailure(error: unknown, signal: AbortSignal): {error: {type: string; message: string; code?: string}} {
  if (signal.aborted) return {error: {type: 'timeout', message: 'Web request exceeded its time allowance'}}
  if (error instanceof WebError) return {error: {type: error.code, message: error.message}}
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
  return {error: {type: 'transport_error', message: 'Web transport failed; no complete response was accepted',
    ...(/^(?:EAI_AGAIN|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ERR_STREAM_PREMATURE_CLOSE|Z_DATA_ERROR)$/.test(code) ? {code} : {})}}
}
