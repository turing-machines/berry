import {DownloadHTTPError} from 'tuf-js/dist/error.js'
import {setTimeout as wait} from 'node:timers/promises'
import {retryAfter} from '../http/retry-after.ts'
import {isTransientTransport} from '../http/transport-code.ts'
import {DownloadActivity} from './download-activity.ts'

const delays = [250, 1000, 4000] as const

export class AccessError extends Error {}
export class RetryError extends Error {
  readonly retryAt: number
  readonly delay: number
  constructor(response: Response) {
    super(`Package repository is temporarily unavailable (${response.status})`)
    const now = Date.now()
    this.delay = retryAfter(response.headers.get('retry-after'), now) ?? 0
    this.retryAt = now + Math.max(60000, this.delay)
  }
}

// All repository access uses this bounded HTTP path. Credentials stay on the
// configured origin; redirects cannot choose a new source or receive custody.
export class RepositoryTransport {
  readonly origin: string
  readonly #token: string | undefined
  readonly #request: typeof fetch
  constructor(origin: string, token?: string, request: typeof fetch = fetch) {
    const url = new URL(origin)
    if (url.username || url.password || url.search || url.hash || url.href.replace(/\/$/, '') !== origin
      || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))
      throw new Error('Configure an exact HTTPS repository address, or a local development listener')
    if (token !== undefined && (!token || /[\s\x00-\x1f\x7f]/.test(token))) throw new Error('Invalid repository access token')
    this.origin = origin; this.#token = token; this.#request = request
  }

  async read(path: string, maximum: number, signal: AbortSignal, method = 'GET', body?: Uint8Array, type?: string): Promise<Buffer> {
    if (!path.startsWith('/') || path.startsWith('//') || !Number.isSafeInteger(maximum) || maximum < 0) throw new Error('Invalid repository request')
    signal.throwIfAborted()
    const request = {method, redirect: 'error' as const,
      headers: {...(this.#token ? {Authorization: 'Bearer ' + this.#token} : {}), ...(type ? {'Content-Type': type} : {})},
      ...(body === undefined ? {} : {body: Buffer.from(body)})}
    for (let attempt = 0;; attempt++) {
      const activity = new DownloadActivity(signal)
      let pause: number
      try {
        const response = await this.#request(this.origin + path, {...request, signal: activity.signal})
        activity.progress()
        const error = [408, 429, 500, 502, 503, 504].includes(response.status) ? new RetryError(response)
          : [401, 403].includes(response.status) ? new AccessError('Package repository access was refused. Check its access token.')
          : !response.ok ? new DownloadHTTPError('Package repository request failed (' + response.status + ')', response.status) : undefined
        if (error || !response.body) {await response.body?.cancel().catch(() => {}); throw error ?? new Error('Package repository returned no response body')}
        const parts: Uint8Array[] = [], reader = response.body.getReader()
        let length = 0
        try {
          const announced = response.headers.get('content-length')
          if (announced !== null && (!/^\d+$/.test(announced) || Number(announced) > maximum)) throw new Error('Repository response exceeds its byte bound')
          for (;;) {
            const chunk = await reader.read()
            if (chunk.done) break
            if ((length += chunk.value.length) > maximum) throw new Error('Repository response exceeds its byte bound')
            if (chunk.value.length) activity.progress()
            parts.push(chunk.value)
          }
          if (announced !== null && !response.headers.has('content-encoding') && length !== Number(announced))
            throw Object.assign(new Error('Repository response was truncated'), {code: 'ERR_STREAM_PREMATURE_CLOSE'})
          return Buffer.concat(parts, length)
        } finally {await reader.cancel().catch(() => {}); reader.releaseLock()}
      }
      catch (error) {
        signal.throwIfAborted()
        const network = activity.signal.aborted || isTransientTransport(error)
        const delay = delays[attempt]
        // Only reads and immutable publication bytes can be replayed. A long
        // Retry-After belongs to the caller; never retry sooner than requested.
        if ((method !== 'GET' && method !== 'PUT') || (!network && !(error instanceof RetryError))) throw error
        if (error instanceof RetryError && (delay === undefined || error.delay > 120000)) throw error
        if (delay === undefined) throw new Error('Connection to the Berry package repository was interrupted. Check your network and retry to resume.', {cause: error})
        pause = Math.max(delay, error instanceof RetryError ? error.delay : 0)
      } finally {activity.close()}
      try {await wait(pause, undefined, {signal})}
      catch (error) {signal.throwIfAborted(); throw error}
    }
  }

  async json(path: string, signal: AbortSignal, method = 'GET', body?: unknown): Promise<unknown> {
    const bytes = await this.read(path, 2 * 1024 ** 2, signal, method,
      body === undefined ? undefined : Buffer.from(JSON.stringify(body)), body === undefined ? undefined : 'application/json')
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))
  }
}
