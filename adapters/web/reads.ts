import {delay} from '../clock/delay.ts'
import {isTransientTransport} from '../http/transport-code.ts'
import {WebError} from '../http/web-url.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {resultObject, type Schema} from '../../runtime/linking/contract.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {Logger} from '../../utils/log.ts'
import {valuePageBytes, type Value} from '../../runtime/memory/value.ts'
import {challenged, decodeText, isHTML, mediaType, pageMetadata} from './html.ts'
import {readableHTML} from '../http/html.ts'
import {requestExecutor} from './request-executor.ts'
import {LinkPreviews} from './link-previews.ts'
import {searchWeb} from './search.ts'
import {httpFailure, PublicHttp, type WebReader} from '../http/client.ts'

export const webLimits = Object.freeze({timeoutMs: 30000, maxBytes: valuePageBytes, maxPageBytes: 4 * 1048576})

async function readPage(http: WebReader, url: string, maximum: number, signal: AbortSignal, method: 'GET' | 'HEAD') {
  for (let attempt = 0; ; attempt++) {
    try {return await http.read(url, maximum, signal, {method})}
    catch (error) {
      signal.throwIfAborted()
      if (error instanceof WebError && error.code === 'response_too_large')
        throw new WebError(error.code, error.message + '. Use web_download when granted to retain the complete resource, then an offered file reader or exporter for its bytes. Repeating this bounded fetch cannot recover the oversized response.')
      const transient = error instanceof WebError ? error.code === 'interrupted' : isTransientTransport(error)
      if (attempt > 0 || !transient) throw error
      await delay(250, signal)
    }
  }
}

function textWindow(text: string, start: number, find?: string) {
  let offset = Math.min(start, text.length), length: number = webLimits.maxBytes
  let matchOffset: number | undefined
  if (find !== undefined) {
    // Match in the original text: Unicode case conversion can change its length.
    const pattern = new RegExp(find.replace(/[.*+?^$()|[\]\\]/g, '\\$&'), 'iu')
    const index = text.slice(offset).search(pattern)
    if (index < 0) return {text: '', offset, characters: text.length, matchOffset: null, truncated: false}
    matchOffset = offset + index
    offset = Math.max(offset, matchOffset - 256)
    length = 2048
  } else if (Buffer.byteLength(text.slice(offset)) > webLimits.maxBytes) {
    // The public offsets count UTF-16 units. encodeInto stops before a
    // partial character and reports the exact number of units consumed.
    length = new TextEncoder().encodeInto(text.slice(offset), new Uint8Array(webLimits.maxBytes)).read
  }
  let end = Math.min(offset + length, text.length)
  if (end < text.length && text.codePointAt(end - 1)! > 0xffff) end--
  return {text: text.slice(offset, end), offset, characters: text.length, truncated: end < text.length,
    ...(end < text.length && {nextOffset: end}), ...(matchOffset !== undefined && {matchOffset})}
}

function bind(log: Logger | undefined, kind: string, description: string, input: Schema, output: Schema,
  observe: (input: Readonly<Record<string, Value>>, signal: AbortSignal) => Promise<Outcome>, id = kind): readonly [string, BindingDefinition] {
  const requirement = new Content({kind}, 1024)
  return [requirement.ref, {id, body: {kind, limits: webLimits}, description, input, output,
    executor: requestExecutor(webLimits.timeoutMs, (ctx, signal) => observe(ctx.input as Readonly<Record<string, Value>>, signal), log),
  }]
}

export function webSearch(id: string, description: string, search: (query: string, limit: number, signal: AbortSignal) => ReturnType<typeof searchWeb>, log?: Logger) {
  return bind(log, 'web.search', description, {type: 'object', additionalProperties: false, required: ['query'], properties: {
      query: {type: 'string', minLength: 1, maxLength: 4096, pattern: '\\S'}, limit: {type: 'integer', minimum: 1, maximum: 20},
    }}, resultObject({results: {type: 'array', items: resultObject({url: {type: 'string'}, title: {type: 'string'}, snippet: {type: 'string'}})}}), async (input, signal) => ({status: 'completed',
      value: await search(input.query as string, (input.limit ?? 10) as number, signal)}), id)
}

export function webReads(http: WebReader = new PublicHttp(), log?: Logger) {
  const previews = new LinkPreviews(http)
  const url: Schema = {type: 'string', minLength: 1, description: 'Public HTTP(S) URL.'}
  return [
    webSearch('web.search', 'Search the public Mwmbl index with a few distinctive terms about one topic. The limit is a maximum. If results are sparse or unrelated, simplify the query. Follow the returned source URLs and links in those pages to verify claims.',
      (query, limit, signal) => searchWeb(http, query, limit, webLimits.maxBytes, signal), log),
    bind(log, 'web.fetch', 'Read a public HTTP(S) page and its links. GET returns up to 1 MiB of readable text. Continue with nextOffset, or use find to locate a literal phrase and read its context. HEAD returns metadata. The default read accepts up to 4 MiB. format:media accepts up to 1 MiB of native media. On HTTP failure, inspect status and the returned text for the server’s explanation or corrected parameters. Respect Retry-After. Pages requiring JavaScript, login or a challenge need a browser.', {type: 'object', additionalProperties: false, required: ['url'], properties: {
      url, method: {type: 'string', enum: ['GET', 'HEAD']}, format: {type: 'string', enum: ['text', 'media']},
      find: {type: 'string', minLength: 1, maxLength: 512, description: 'Case-insensitive literal phrase. matchOffset is null if absent.'},
      offset: {type: 'integer', minimum: 0, description: 'Start reading or searching at this UTF-16 offset. For another occurrence, use matchOffset + 1.'},
    }, allOf: [
      {if: {anyOf: ['format', 'offset', 'find'].map(key => ({required: [key]}))}, then: {properties: {method: {const: 'GET'}}}},
      {if: {anyOf: [{required: ['offset']}, {required: ['find']}]}, then: {properties: {format: {const: 'text'}}}},
    ]}, {anyOf: [resultObject({url, status: {type: 'integer'}, mediaType: {type: 'string'}, bytes: {type: 'integer'},
      text: {type: 'string'}, truncated: {type: 'boolean'}, characters: {type: 'integer'}, offset: {type: 'integer'},
      nextOffset: {type: 'integer'}, matchOffset: {type: ['integer', 'null']}}, ['url', 'status', 'mediaType', 'bytes']), resultObject({parts: {type: 'array'}})]}, async (input, signal) => {
      const method = (input.method ?? 'GET') as 'GET' | 'HEAD'
      const maximum = input.format === 'media' ? webLimits.maxBytes : webLimits.maxPageBytes
      const response = await readPage(http, input.url as string, maximum, signal, method)
      const metadata = {url: response.url, status: response.status, mediaType: response.headers['content-type'] ?? 'application/octet-stream', bytes: response.bytes.length,
        ...(response.headers['content-length'] ? {declaredBytes: response.headers['content-length']} : {}),
        ...(response.headers.etag ? {etag: response.headers.etag} : {}), ...(response.headers['last-modified'] ? {lastModified: response.headers['last-modified']} : {})}
      const success = response.status >= 200 && response.status < 300
      if (method === 'HEAD' && success) return {status: 'completed', value: metadata}
      const mime = method === 'HEAD' ? undefined : mediaType(response)
      const html = mime && isHTML(mime.essence)
      const decoded = mime?.textual ? decodeText(response) : undefined
      const challenge = html && challenged(decoded!)
      if (success && !challenge && input.format === 'media') return {status: 'completed', value: {parts: [{text: JSON.stringify(metadata)}, {mediaType: metadata.mediaType, raw: response.bytes.toString('base64')}]}}
      const text = challenge ? undefined : html ? readableHTML(decoded!, response.url, maximum) : decoded
      if (challenge || !success) {
        const failure = httpFailure(response, challenge ? {type: 'challenged', message: 'The site requires a browser challenge.'} : undefined)
        return {status: 'failed', value: {...metadata, ...failure,
          ...(text !== undefined && {text: text.slice(0, 2048), truncated: text.length > 2048})}}
      }
      return {status: 'completed', value: {...metadata, ...(text === undefined ? {binary: true} : textWindow(text, (input.offset ?? 0) as number, input.find as string | undefined)),
        ...(html ? {metadata: pageMetadata(decoded!, response.url)} : {})}}
    }),
    bind(log, 'web.preview', 'Read a public link card: title, description and optional host-fetched raster thumbnail. Supports page metadata and JSON oEmbed discovery, including YouTube. Never executes provider HTML or uses user cookies. A missing thumbnail does not discard metadata. This returns content; it does not publish UI or prove a page is safe.', {type: 'object', required: ['url'], properties: {url}, additionalProperties: false},
      {anyOf: [resultObject({url, title: {type: 'string'}, description: {type: 'string'}, site: {type: 'string'}, expiresAt: {type: 'integer'}}), resultObject({parts: {type: 'array'}})]}, async (input, signal) => {
      const {image, media, ...metadata} = await previews.read(input.url as string, signal)
      const part = media ?? (image ? {mediaType: image.slice(5, image.indexOf(';')), raw: image.slice(image.indexOf(',') + 1)} : undefined)
      return {status: 'completed', value: part ? {parts: [{text: JSON.stringify(metadata)}, part]} : metadata}
    }),
  ]
}
