// Shared bounded public HTTP transport. Package protocols own their payloads.
import {lookup} from 'node:dns/promises'
import type {LookupAddress} from 'node:dns'
import {STATUS_CODES, request as http, type IncomingMessage, type RequestOptions} from 'node:http'
import {request as https} from 'node:https'
import {BlockList, isIP} from 'node:net'
import {createBrotliDecompress, createGunzip, createInflate} from 'node:zlib'
import type {Transform} from 'node:stream'
import {finished, pipeline} from 'node:stream/promises'
import {once} from 'node:events'

import {retryAfter} from './retry-after.ts'
import {isTransientTransport, transportCode} from './transport-code.ts'
import {WebError, webURL} from './web-url.ts'

const denied = new BlockList()
for (const [network, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) denied.addSubnet(network, prefix, 'ipv4')
denied.addAddress('168.63.129.16', 'ipv4')
for (const [network, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) denied.addSubnet(network, prefix, 'ipv6')
const benchmark = new BlockList()
benchmark.addSubnet('198.18.0.0', 15, 'ipv4')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
const loopback = new BlockList()
loopback.addSubnet('127.0.0.0', 8, 'ipv4')
loopback.addAddress('::1', 'ipv6')

export const benchmarkAddress = (address: string): boolean => benchmark.check(address, 'ipv4')
export const publicAddress = (address: string): boolean => isIP(address) === 4 ? !benchmarkAddress(address) && !denied.check(address, 'ipv4')
  : isIP(address) === 6 && globalV6.check(address, 'ipv6') && !denied.check(address, 'ipv6')
export const loopbackAddress = (address: string): boolean => isIP(address) === 4 ? loopback.check(address, 'ipv4')
  : isIP(address) === 6 && loopback.check(address, 'ipv6')

export type WebHead = Readonly<{url: string; status: number; headers: Readonly<Record<string, string>>}>
export type WebResponse = WebHead & Readonly<{bytes: Buffer}>
// A body is sent as given: bytes, or a stream of a length its headers declare.
export type WebRequest = Readonly<{method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; headers?: Readonly<Record<string, string>>;
  body?: string | Uint8Array | AsyncIterable<Uint8Array>; redirects?: boolean; authenticationChallenge?: boolean; exposeHeaders?: 'non-cookie'; dispatch?: () => Promise<void>}>
export interface WebReader {
  read(url: string, maximum: number, signal: AbortSignal, request?: WebRequest): Promise<WebResponse>
}
// A response of any size: its decoded body streams to receive while the
// connection is open, under the same address and redirect policy as read.
export interface WebStream {
  stream<T>(url: string, signal: AbortSignal, receive: (head: WebHead, body: AsyncIterable<Buffer>) => Promise<T>, request?: WebRequest): Promise<T>
}
type Request = (url: URL, options: RequestOptions) => ReturnType<typeof http>
export type AddressLookup = (hostname: string, signal: AbortSignal) => Promise<LookupAddress[]>
export const systemAddresses: AddressLookup = hostname => lookup(hostname, {all: true})

// A single deadline supplied by the caller spans DNS, redirects and decoded
// body consumption. DNS answers are checked once and pinned to this connection.
// There are no cookies, proxy environment variables or implicit retries.
export class PublicHttp implements WebReader, WebStream {
  readonly #lookup: AddressLookup
  readonly #request: Request
  readonly #allowLoopback: boolean
  constructor(options: {lookup?: AddressLookup; request?: Request; allowLoopback?: boolean} = {}) {
    this.#lookup = options.lookup ?? systemAddresses
    this.#request = options.request ?? ((url, options) => (url.protocol === 'https:' ? https : http)(url, options))
    this.#allowLoopback = options.allowLoopback === true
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
    let url = webURL(raw, undefined, this.#allowLoopback)
    for (let hop = 0; hop <= 5; hop++) {
      signal.throwIfAborted()
      const request = await this.#open(url, signal, options), body = options.body
      const received = once(request, 'response', {signal}) as Promise<[IncomingMessage]>
      const sending = body === undefined || typeof body === 'string' || body instanceof Uint8Array
        ? finished(request.end(body), {signal, readable: false, cleanup: true}) : pipeline(body, request, {signal})
      void sending.catch(() => {})
      try {
        const [response] = await received
        const status = response.statusCode ?? 0
        if ([301, 302, 303, 307, 308].includes(status)) {
          if (options.redirects === false || options.method === 'POST' || options.method === 'PUT' || options.method === 'PATCH' || options.method === 'DELETE') throw new WebError('redirect_refused', 'This endpoint must not redirect')
          if (!response.headers.location) throw new WebError('invalid_response', 'HTTP redirect has no Location')
          const next = webURL(response.headers.location, url.href, this.#allowLoopback)
          if (url.protocol === 'https:' && next.protocol !== 'https:') throw new WebError('redirect_refused', 'HTTPS downgrade refused')
          url = next
          continue
        }
        const headers: Record<string, string> = {}
        if (options.exposeHeaders === 'non-cookie') {
          for (const [key, value] of Object.entries(response.headers)) {
            const lower = key.toLowerCase()
            if (lower === 'set-cookie' || lower === 'set-cookie2') continue
            if (typeof value === 'string') headers[lower] = value
            else if (Array.isArray(value)) headers[lower] = value.join(', ')
          }
        } else {
          // Cookies and arbitrary upstream headers never become model context.
          for (const key of ['content-type', 'content-length', 'etag', 'last-modified', 'retry-after']) {
            const value = response.headers[key]
            if (typeof value === 'string') headers[key] = value
          }
        }
        const challenge = response.headers['www-authenticate']
        if (options.authenticationChallenge && challenge) headers['www-authenticate'] = Array.isArray(challenge) ? challenge.join(', ') : challenge
        const head = {url: url.href, status, headers}, headOnly = options.method === 'HEAD'
        const encoding = headOnly ? 'identity' : response.headers['content-encoding']?.toLowerCase() ?? 'identity'
        const decode = encoding === 'gzip' ? createGunzip : encoding === 'br' ? createBrotliDecompress
          : encoding === 'deflate' ? createInflate : undefined
        if (!decode && encoding !== 'identity') throw new WebError('unsupported_encoding', 'Unsupported HTTP content encoding')
        let decoder: Transform | undefined
        const failed = (error: Error) => { decoder?.destroy(error) }
        response.on('error', failed)
        try {
          const body = async function* () {
            signal.throwIfAborted()
            if (headOnly) return
            decoder = decode?.()
            let received = 0
            // Counting and decoding start with the reader: an eager data
            // listener drains bytes while the receiver is still preparing.
            response.on('data', (chunk: Buffer) => {
              if ((received += chunk.length) > maximum) response.destroy(new WebError('response_too_large', `Response exceeds ${maximum} bytes; no partial content was accepted`))
            })
            const stream = decoder ? response.pipe(decoder) : response
            for await (const chunk of stream) {
              signal.throwIfAborted()
              yield chunk as Buffer
            }
            if (!response.complete) throw new WebError('interrupted', 'HTTP body ended before the response completed')
          }
          const result = await receive(head, body(), headOnly ? 0 : Number(response.headers['content-length']))
          // A peer can answer before receiving the body. Success still joins
          // the original sender; an early refusal stops it in the same finally.
          if (status >= 200 && status < 300) await sending
          return result
        } finally { decoder?.destroy(); response.removeListener('error', failed) }
      } finally {request.destroy(); await sending.catch(() => {})}
    }
    throw new WebError('too_many_redirects', 'Public web request exceeded five redirects')
  }

  #open(url: URL, signal: AbortSignal, options: WebRequest): Promise<ReturnType<Request>> {
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason)
      if (signal.aborted) { abort(); return }
      signal.addEventListener('abort', abort, {once: true})
      const finish = <T>(action: (value: T) => void, value: T) => { signal.removeEventListener('abort', abort); action(value) }
      const hostname = url.hostname.replace(/^\[|\]$/g, '')
      const literal = isIP(hostname)
      const addresses = literal ? Promise.resolve([{address: hostname, family: literal}]) : this.#lookup(hostname, signal)
      void addresses.then(async addresses => {
        signal.throwIfAborted()
        if (!addresses.length || addresses.some(item => !(publicAddress(item.address) || (this.#allowLoopback && loopbackAddress(item.address))))) {
          throw new WebError('address_refused', 'Public web access refuses private, local and reserved addresses')
        }
        if (url.port && addresses.some(item => !loopbackAddress(item.address))) {
          throw new WebError('invalid_url', 'Public web URLs require HTTP(S), a standard port and no credentials')
        }
        const pinned = addresses[0]!
        // Effect owners retain admission after public-address validation and
        // before any request can leave this process. This is not a retry loop.
        await options.dispatch?.()
        signal.throwIfAborted()
        finish(resolve, this.#request(url, {method: options.method ?? 'GET', signal, agent: false, maxHeaderSize: 16384,
          headers: {'user-agent': 'Berry/1.0', accept: '*/*', 'accept-encoding': 'gzip, deflate, br', ...options.headers},
          lookup: (_host, options, done) => {
            if (typeof options === 'object' && options.all) done(null, addresses)
            else done(null, pinned.address, pinned.family)
          },
        }))
      }).catch(error => finish(reject, error))
    })
  }
}

export function httpFailure(response: WebHead, cause?: {type: string; message: string}) {
  const delay = retryAfter(response.headers['retry-after'], Date.now())
  const reason = cause?.message ?? STATUS_CODES[response.status]
  const wait = delay && Number.isFinite(delay) ? Math.ceil(delay / 1000) : 0
  const message = 'HTTP ' + response.status + (reason ? ' ' + reason : '')
    + (wait ? `${reason?.endsWith('.') ? '' : '.'} Wait at least ${wait} second${wait === 1 ? '' : 's'} before retrying.` : '')
  return {status: response.status, error: {type: cause?.type ?? 'http_error', phase: 'response', message},
    ...(delay !== null && Number.isFinite(delay) && {retryAfterMs: delay})}
}

// Only errors authored at this boundary or known transport codes are exposed.
// In particular an upstream exception must never reveal request headers/keys.
export function webFailure(error: unknown, signal: AbortSignal, phase: 'request' | 'retain' = 'request') {
  if (signal.aborted) return {error: {type: 'timeout', phase, message: 'Web request exceeded its time allowance. Try a smaller resource or another source.'}}
  if (error instanceof WebError) return {error: {type: error.code, phase, message: error.message}}
  const code = transportCode(error)
  if (code) {
    const transport = (stage: string, message: string) => ({error: {type: 'transport_error', phase: stage, code, message}})
    if (['ENOTFOUND', 'EAI_AGAIN'].includes(code))
      return transport('dns', 'The host name could not be resolved. Check its spelling and the DNS service.')
    if (['CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_SSL_WRONG_VERSION_NUMBER'].includes(code))
      return transport('tls', 'A secure connection could not be established. Check the host certificate or use another HTTPS source.')
    if (['Z_DATA_ERROR', 'Z_BUF_ERROR', 'Z_NEED_DICT', 'ERR_PADDING_2', 'ERR_PADDING_1'].includes(code))
      return transport('decode', 'The compressed response was invalid or incomplete. Request a complete copy from the source.')
    if (['HPE_HEADER_OVERFLOW', 'HPE_INVALID_HEADER_TOKEN', 'HPE_INVALID_CONSTANT', 'HPE_INVALID_CONTENT_LENGTH'].includes(code))
      return transport('response', 'The server sent invalid or oversized HTTP headers. Check the endpoint or use another source.')
    if (isTransientTransport(error))
      return transport('transport', 'No complete response was received. Check connectivity before retrying a read.')
    if (phase === 'retain' && ['ENOSPC', 'EACCES', 'EDQUOT', 'EIO'].includes(code))
      return {error: {type: 'storage_error', phase, code, message: `${code}. Check available storage and write access for retained files.`}}
  }
  return {error: {type: 'request_failed', phase, message: phase === 'retain'
    ? 'The response could not be saved as a complete file. Check the file name, size and available session storage.'
    : 'The web request failed before a usable response was available. Verify the public endpoint.'}}
}
