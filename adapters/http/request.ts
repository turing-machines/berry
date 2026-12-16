import type {Outcome} from '../../runtime/control/outcome.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {resultObject, type Schema} from '../../runtime/linking/contract.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {Logger} from '../../utils/log.ts'
import {isObject} from '../../utils/object.ts'
import {PublicHttp} from './client.ts'

const defaultTimeoutMs = 30000
const maxTimeoutMs = 120000
const defaultMaxBytes = 1048576
const maxAllowedBytes = 4194304
const forbiddenHeaders = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'cookie'])
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]'])

export type HttpSecretResolver = (name: string, origin: string, signal: AbortSignal) => Promise<string>

export type HttpRequestOptions = Readonly<{
  resolveSecret?: HttpSecretResolver
  allowLoopback?: boolean
  allowedOrigins?: readonly string[]
  log?: Logger
}>

const secretHeaderSchema: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['secret'],
  properties: {
    secret: {type: 'string', minLength: 1, maxLength: 128},
    prefix: {type: 'string', maxLength: 64},
  },
}

const inputSchema: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['url'],
  properties: {
    url: {type: 'string', minLength: 1, maxLength: 4096},
    method: {type: 'string', enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']},
    headers: {type: 'object', additionalProperties: {oneOf: [{type: 'string', maxLength: 8192}, secretHeaderSchema]}},
    body: {type: 'string'},
    timeoutMs: {type: 'integer', minimum: 1, maximum: maxTimeoutMs},
    maxBytes: {type: 'integer', minimum: 1, maximum: maxAllowedBytes},
  },
}

const outputSchema: Schema = resultObject({
  url: {type: 'string'},
  status: {type: 'integer'},
  headers: {type: 'object', additionalProperties: {type: 'string'}},
  body: {type: 'string'},
  encoding: {type: 'string', enum: ['base64']},
  bytes: {type: 'integer'},
}, ['url', 'status', 'headers', 'body', 'bytes'])

function isTextMediaType(contentType: string): boolean {
  const mime = (contentType.split(';', 1)[0] ?? '').trim().toLowerCase()
  if (!mime || mime.startsWith('text/')) return true
  return mime === 'application/json' || mime.endsWith('+json')
    || mime === 'application/xml' || mime.endsWith('+xml')
    || mime === 'application/x-www-form-urlencoded'
    || mime === 'application/javascript'
}

// Protocol-agnostic HTTP facility built directly over PublicHttp (SSOT).
// Host policy injects egress bounds and destination-bound secret resolution.
export function httpRequest(http: PublicHttp, options: HttpRequestOptions = {}): readonly [string, BindingDefinition] {
  const allowed = options.allowedOrigins ? new Set(options.allowedOrigins) : undefined
  const log = options.log?.scope('http')
  const kind = 'http.request'
  const requirement = new Content({kind}, 1024)
  return [requirement.ref, {
    id: kind,
    description: 'Perform a bounded HTTP(S) request over the host HTTP transport with egress policy and destination-bound secret header injection.',
    input: inputSchema,
    output: outputSchema,
    body: {kind, allowLoopback: options.allowLoopback === true},
    executor: {
      async execute(ctx): Promise<Outcome> {
        const input = ctx.input as {
          url: string
          method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
          headers?: Readonly<Record<string, string | {secret: string; prefix?: string}>>
          body?: string
          timeoutMs?: number
          maxBytes?: number
        }
        const timeoutMs = input.timeoutMs ?? defaultTimeoutMs
        const maxBytes = input.maxBytes ?? defaultMaxBytes
        const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])
        try {
          const parsed = new URL(input.url)
          if (parsed.username || parsed.password || parsed.hash) {
            return {status: 'failed', value: 'HTTP URL must not contain credentials or fragments'}
          }
          const isLoopback = parsed.protocol === 'http:' && loopbackHosts.has(parsed.hostname)
          if (parsed.protocol !== 'https:' && !(isLoopback && options.allowLoopback)) {
            return {status: 'failed', value: 'HTTP request requires HTTPS' + (options.allowLoopback ? ' or loopback HTTP' : '')}
          }
          if (allowed && !allowed.has(parsed.origin)) {
            return {status: 'failed', value: 'HTTP origin is outside this grant: ' + parsed.origin}
          }

          const headers: Record<string, string> = {}
          if (input.headers) {
            for (const [rawKey, rawVal] of Object.entries(input.headers)) {
              const lower = rawKey.toLowerCase()
              if (forbiddenHeaders.has(lower) || /[\r\n\0]/.test(rawKey)) {
                return {status: 'failed', value: 'Disallowed HTTP header: ' + rawKey}
              }
              if (typeof rawVal === 'string') {
                if (/[\r\n\0]/.test(rawVal)) return {status: 'failed', value: 'Invalid header value for ' + rawKey}
                headers[rawKey] = rawVal
              } else if (isObject(rawVal) && typeof rawVal.secret === 'string') {
                if (!options.resolveSecret) return {status: 'failed', value: 'HTTP secret resolution is unavailable'}
                const value = await options.resolveSecret(rawVal.secret, parsed.origin, signal)
                headers[rawKey] = (typeof rawVal.prefix === 'string' ? rawVal.prefix : '') + value
              }
            }
          }

          const method = input.method ?? 'GET'
          log?.emit('trace', kind, {callId: ctx.id, targetId: parsed.origin})
          const response = await http.read(parsed.href, maxBytes, signal, {
            method,
            headers,
            ...(input.body !== undefined && method !== 'GET' && method !== 'HEAD' ? {body: input.body} : {}),
            redirects: method === 'GET' || method === 'HEAD',
            exposeHeaders: 'non-cookie',
          })

          const text = isTextMediaType(response.headers['content-type'] ?? '')
          return {
            status: 'completed',
            value: {
              url: response.url,
              status: response.status,
              headers: response.headers,
              body: text ? response.bytes.toString('utf8') : response.bytes.toString('base64'),
              ...(!text ? {encoding: 'base64'} : {}),
              bytes: response.bytes.byteLength,
            },
          }
        } catch (error) {
          ctx.signal.throwIfAborted()
          return {status: 'failed', value: error instanceof Error ? error.message : String(error)}
        }
      },
    },
  }]
}
