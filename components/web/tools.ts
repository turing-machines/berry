import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {validateInput, type Schema} from '../../machine/control/tool-definition.ts'
import type {Binding} from '../../machine/control/step.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import {Workspace, Refusal, workspacePath} from '../../adapters/workspace/workspace.ts'
import {challenged, decodeText, isHTML, isText, mediaType, pageMetadata, readableHTML} from './html.ts'
import {LinkPreviews} from './preview.ts'
import {webFailure, WebError, type WebReader} from '../../adapters/http/client.ts'
import type {Search} from './search.ts'

export const webLimits = Object.freeze({timeoutMs: 30000, maxBytes: 1048576, maxTextChars: 24000})

export function webTools(http: WebReader, search: Search, workspace?: Workspace): readonly Binding[] {
  const previews = new LinkPreviews(http)
  const url: Schema = {type: 'string', description: 'Absolute public HTTP(S) URL, without credentials. Local/private addresses and nonstandard ports are refused, including after redirects.'}
  function bind(name: string, description: string, properties: Record<string, Schema>, required: string[],
    perform: (input: Record<string, Json>, signal: AbortSignal) => Promise<ToolResult>, recover?: (args: Record<string, Json>) => boolean): Binding {
    const definition = {name, description, input: {type: 'object' as const, properties, required, additionalProperties: false}}
    const version = address({implementation: 'web-v1', limits: webLimits, definition,
      ...(name === 'web_search' ? {provider: search.provider} : {}), ...(name === 'web_fetch' ? {workspace: workspace?.version ?? null} : {})})
    const execute: Tool['execute'] = async (args, call) => {
      validateInput(definition, args)
      call.signal.throwIfAborted()
      const signal = AbortSignal.any([call.signal, AbortSignal.timeout(webLimits.timeoutMs)])
      try { return await perform(args as Record<string, Json>, signal) }
      catch (error) {
        call.signal.throwIfAborted()
        if (error instanceof Refusal) return {isError: true, content: {error: {type: 'workspace_refusal', message: error.message}}}
        // File publication exceptions are deliberately outside this catch: a
        // failed acknowledgement cannot establish whether bytes were written.
        if (name === 'web_fetch' && (args as Record<string, Json>).to !== undefined && !(error instanceof WebError)) throw error
        return {isError: true, content: webFailure(error, signal)}
      }
    }
    return {id: name, version, tool: {definition, execute, ...(recover ? {recover: async (args, call) => recover(args as Record<string, Json>) ? execute(args, call) : undefined} : {})}}
  }
  return [
    bind('web_search', `Search the public web with ${search.provider}; returns titles, source URLs and snippets, not full page evidence. Open relevant sources with web_fetch. Provider challenges/failures are errors, never empty results. No cookies or browser interaction. One request, no hidden retry or fallback.`, {
      query: {type: 'string', description: 'Search query, 1–4096 characters.'},
      limit: {type: 'integer', minimum: 1, maximum: 20, description: 'Maximum results, defaults to 10.'},
    }, ['query'], async (input, signal) => {
      const query = input.query as string
      if (!query.trim() || query.length > 4096) throw new WebError('invalid_query', 'Search query requires 1–4096 characters')
      return {isError: false, content: await search.search(query, input.limit as number ?? 10, signal)}
    }),
    bind('web_fetch', `Read one public HTTP(S) resource without JavaScript or cookies. GET returns readable HTML/text up to ${webLimits.maxTextChars} characters with explicit truncation; HEAD returns metadata only. Response bytes are limited to 1 MiB and never accepted partially. format:media returns native media bytes for supported models; without it binary content returns metadata. ${workspace ? 'to saves complete response bytes through the ordinary workspace version check; it requires a successful GET, and version is mandatory when replacing an existing file. Downloaded bytes are not executed.' : ''} Fetching does not summarize or verify source claims. Use the browser for JavaScript, login or challenges.`, {
      url, method: {type: 'string', enum: ['GET', 'HEAD']}, format: {type: 'string', enum: ['text', 'media']},
      ...(workspace ? {to: workspacePath, version: {type: 'string' as const, description: 'Exact sha256: version of an existing destination, from its last read/write. Omit only for a new file.'}} : {}),
    }, ['url'], async (input, signal) => {
      const method = input.method as 'GET' | 'HEAD' ?? 'GET'
      if (input.version !== undefined && input.to === undefined || method === 'HEAD' && (input.to !== undefined || input.format !== undefined)) throw new WebError('invalid_arguments', 'version requires to; HEAD accepts only url and method')
      let response
      try { response = await http.read(input.url as string, webLimits.maxBytes, signal, {method}) }
      catch (error) { return {isError: true, content: webFailure(error, signal)} }
      const mime = mediaType(response), html = isHTML(mime.essence)
      const metadata = {url: response.url, status: response.status, mediaType: mime.essence, bytes: response.bytes.length,
        ...(response.headers['content-length'] ? {declaredBytes: response.headers['content-length']} : {}),
        ...(response.headers.etag ? {etag: response.headers.etag} : {}), ...(response.headers['last-modified'] ? {lastModified: response.headers['last-modified']} : {})}
      const success = response.status >= 200 && response.status < 300
      if (method === 'HEAD') return {isError: !success, content: metadata}
      const decoded = isText(mime.essence) || html ? decodeText(response) : undefined
      if (html && challenged(decoded!)) return {isError: true, content: {...metadata, error: {type: 'challenged', message: 'Page requires a browser challenge; repeated fetches may return the same challenge'}}}
      const text = html ? readableHTML(decoded!, response.url) : decoded
      if (!success) return {isError: true, content: {...metadata, ...(text !== undefined ? {text: text.slice(0, 2048), truncated: text.length > 2048} : {})}}
      if (input.to !== undefined) return {isError: false, content: {...metadata, file: await workspace!.writeBytes(input.to as string, response.bytes, input.version as string | undefined, signal)}}
      if (input.format === 'media') return {isError: false, content: {parts: [{text: JSON.stringify(metadata)}, {mediaType: mime.essence, raw: response.bytes.toString('base64')}]}}
      return {isError: false, content: {...metadata, ...(text === undefined ? {binary: true} : {text: text.slice(0, webLimits.maxTextChars), truncated: text.length > webLimits.maxTextChars, characters: text.length}),
        ...(html ? {metadata: pageMetadata(decoded!, response.url)} : {})}}
    }, args => args.to === undefined),
    bind('web_preview', 'Read a public link card: title, description and optional host-fetched raster thumbnail. Supports page metadata and JSON oEmbed discovery, including YouTube. Never executes provider HTML or uses user cookies. A missing thumbnail does not discard metadata. This returns content; it does not publish UI or prove a page is safe.', {url}, ['url'], async (input, signal) => {
      const {image, ...metadata} = await previews.read(input.url as string, signal)
      return {isError: false, content: image ? {parts: [{text: JSON.stringify(metadata)}, {mediaType: image.slice(5, image.indexOf(';')), raw: image.slice(image.indexOf(',') + 1)}]} : metadata}
    }, () => true),
  ]
}
