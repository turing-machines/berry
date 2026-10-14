import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {validateInput, type Schema} from '../../machine/control/tool-definition.ts'
import type {Binding} from '../../machine/control/step.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import {challenged, decodeText, isHTML, mediaType, pageMetadata, readableHTML} from './html.ts'
import {LinkPreviews} from './preview.ts'
import {webFailure, WebError, type WebReader} from '../../adapters/http/client.ts'

export const webLimits = Object.freeze({timeoutMs: 30000, maxBytes: 1048576, maxTextChars: 24000})

export function webTools(installation: string, http: WebReader): readonly Binding[] {
  const previews = new LinkPreviews(http)
  const url: Schema = {type: 'string', description: 'Absolute public HTTP(S) URL, without credentials. Local/private addresses and nonstandard ports are refused, including after redirects.'}
  function bind(name: string, description: string, properties: Record<string, Schema>, required: string[],
    perform: (input: Record<string, Json>, signal: AbortSignal) => Promise<ToolResult>): Binding {
    const definition = {name: `${installation}.${name}`, description, input: {type: 'object' as const, properties, required, additionalProperties: false}}
    const version = address({implementation: 'web-v1', limits: webLimits, definition})
    const execute: Tool['execute'] = async (args, call) => {
      validateInput(definition, args)
      call.signal.throwIfAborted()
      const signal = AbortSignal.any([call.signal, AbortSignal.timeout(webLimits.timeoutMs)])
      try { return await perform(args as Record<string, Json>, signal) }
      catch (error) {
        call.signal.throwIfAborted()
        return {isError: true, content: webFailure(error, signal)}
      }
    }
    return {id: definition.name, version, tool: {definition, execute, recover: execute}}
  }
  return [
    bind('fetch', `Read one public HTTP(S) resource without JavaScript or cookies. GET returns readable HTML/text up to ${webLimits.maxTextChars} characters with explicit truncation; HEAD returns metadata only. Response bytes are limited to 1 MiB and never accepted partially. format:media returns native media bytes for supported models; without it binary content returns metadata. Fetching does not write workspace files, summarize or verify source claims. Use the browser for JavaScript, login or challenges.`, {
      url, method: {type: 'string', enum: ['GET', 'HEAD']}, format: {type: 'string', enum: ['text', 'media']},
    }, ['url'], async (input, signal) => {
      const method = input.method as 'GET' | 'HEAD' ?? 'GET'
      if (method === 'HEAD' && input.format !== undefined) throw new WebError('invalid_arguments', 'HEAD accepts only url and method')
      let response
      try { response = await http.read(input.url as string, webLimits.maxBytes, signal, {method}) }
      catch (error) {
        const failure = webFailure(error, signal)
        return {isError: true, content: failure.error.type === 'response_too_large'
          ? {...failure, error: {...failure.error, message: failure.error.message
            + '. Use the separately granted file-download Tool for complete media, then the retained-file exporter when workspace bytes are needed. Request missing access through the shared Tool chooser; do not regenerate the media.'}}
          : failure}
      }
      const mime = mediaType(response), html = isHTML(mime.essence)
      const metadata = {url: response.url, status: response.status, mediaType: response.headers['content-type'] ?? 'application/octet-stream', bytes: response.bytes.length,
        ...(response.headers['content-length'] ? {declaredBytes: response.headers['content-length']} : {}),
        ...(response.headers.etag ? {etag: response.headers.etag} : {}), ...(response.headers['last-modified'] ? {lastModified: response.headers['last-modified']} : {})}
      const success = response.status >= 200 && response.status < 300
      if (method === 'HEAD') return {isError: !success, content: metadata}
      const decoded = mime.textual ? decodeText(response) : undefined
      if (html && challenged(decoded!)) return {isError: true, content: {...metadata, error: {type: 'challenged', message: 'Page requires a browser challenge; repeated fetches may return the same challenge'}}}
      const text = html ? readableHTML(decoded!, response.url) : decoded
      if (!success) return {isError: true, content: {...metadata, ...(text !== undefined ? {text: text.slice(0, 2048), truncated: text.length > 2048} : {})}}
      if (input.format === 'media') return {isError: false, content: {parts: [{text: JSON.stringify(metadata)}, {mediaType: metadata.mediaType, raw: response.bytes.toString('base64')}]}}
      return {isError: false, content: {...metadata, ...(text === undefined ? {binary: true} : {text: text.slice(0, webLimits.maxTextChars), truncated: text.length > webLimits.maxTextChars, characters: text.length}),
        ...(html ? {metadata: pageMetadata(decoded!, response.url)} : {})}}
    }),
    bind('preview', 'Read a public link card: title, description and optional host-fetched raster thumbnail. Supports page metadata and JSON oEmbed discovery, including YouTube. Never executes provider HTML or uses user cookies. A missing thumbnail does not discard metadata. This returns content; it does not publish UI or prove a page is safe.', {url}, ['url'], async (input, signal) => {
      const {image, ...metadata} = await previews.read(input.url as string, signal)
      return {isError: false, content: image ? {parts: [{text: JSON.stringify(metadata)}, {mediaType: image.slice(5, image.indexOf(';')), raw: image.slice(image.indexOf(',') + 1)}]} : metadata}
    }),
  ]
}
