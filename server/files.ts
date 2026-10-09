import type { ContentResourceData } from '../machine/content-resources.ts'
import { MediaType } from '../utils/media-type.ts'
import {once} from 'node:events'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {fileBytes, readFile, retainFile, fileLimits} from '../machine/files.ts'
import type {Json} from '../machine/memory/value.ts'
import {HTTPError} from './request.ts'

export async function receiveFile(retain: (value: Json) => Promise<string>, request: IncomingMessage, signal: AbortSignal) {
  const name = request.headers['x-berry-filename'], mediaType = request.headers['content-type']
  if (typeof name !== 'string' || !mediaType || request.headers['content-encoding'] !== undefined)
    throw new HTTPError(415, 'File upload requires Content-Type, encoded X-Berry-Filename and uncompressed bytes')
  let filename: string
  try {filename = decodeURIComponent(name)} catch {throw new HTTPError(400, 'Invalid encoded filename')}
  const length = request.headers['content-length']
  if (length !== undefined && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > fileLimits.bytes))
    throw new HTTPError(413, 'File upload exceeds its byte allowance')
  const source = async function* () {
    let bytes = 0
    for await (const chunk of request) {signal.throwIfAborted(); bytes += chunk.length; yield chunk as Uint8Array}
    if (!request.complete || length !== undefined && bytes !== Number(length)) throw new Error('Incomplete file upload')
  }
  const {file, manifest: {chunks: _, type: __, format: ___, ...metadata}} = await retainFile(retain, source(), {filename, mediaType}, signal)
  return {file, ...metadata}
}

// This route inherits the machine host's authenticated account boundary, like
// bundle export. Tool readers instead receive only captured operand authority.
export async function serveFile(get: (root: string) => Promise<Json>, root: string, request: IncomingMessage,
  response: ServerResponse, signal: AbortSignal, ready: () => void, disposition: 'attachment' | 'inline' = 'attachment'): Promise<void> {
  const file = readFile(await get(root)), etag = `"${root}"`
  let start = 0, end = file.bytes - 1, partial = false
  const range = request.method === 'GET' && (request.headers['if-range'] === undefined || request.headers['if-range'] === etag)
    ? request.headers.range : undefined
  if (range !== undefined) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    const a = match?.[1], b = match?.[2]
    if (a) {start = Number(a); end = b ? Math.min(Number(b), end) : end}
    else if (b) start = Math.max(0, file.bytes - Number(b))
    if (!match || !a && !b || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || a && !Number.isSafeInteger(Number(a)) || b && !Number.isSafeInteger(Number(b))
      || start > end || start >= file.bytes || !a && Number(b) === 0) {
      response.writeHead(416, {'content-range': `bytes */${file.bytes}`, 'content-length': '0'}).end()
      return
    }
    partial = true
  }
  signal.throwIfAborted()
  ready()
  response.writeHead(partial ? 206 : 200, {'content-type': file.mediaType, 'content-length': String(end - start + 1),
    'content-disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(file.filename).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))}`,
    'accept-ranges': 'bytes', etag, ...(partial ? {'content-range': `bytes ${start}-${end}/${file.bytes}`} : {})})
  if (request.method !== 'HEAD') for await (const chunk of fileBytes({get}, file, start, end - start + 1, signal)) {
    signal.throwIfAborted()
    if (!response.write(chunk)) await once(response, 'drain', {signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])})
  }
  response.end()
}

export function htmlFiles(resources: readonly ContentResourceData[], index: string) {
  const entry = resources.find(resource => resource.uri === index)
  if (!entry || new MediaType(entry.mimeType).essence !== 'text/html') throw new Error('Site index must be a packaged HTML resource')
  if (new URL(index).search || new URL(index).hash) throw new Error('HTML index must not contain a query or fragment')
  const base = new URL('.', index)
  const files = resources.flatMap(resource => {
    const url = new URL(resource.uri)
    if (url.protocol !== base.protocol || url.host !== base.host || !url.pathname.startsWith(base.pathname) || url.search || url.hash) return []
    const path = '/' + decodeURIComponent(url.pathname.slice(base.pathname.length))
    if (path.includes('\\') || path.includes('\0') || path.split('/').some(part => part === '.' || part === '..') || path.startsWith('/api/')) throw new Error('Invalid or reserved site resource path')
    return [{path, mimeType: resource.mimeType, bytes: Buffer.from(resource.blob, 'base64')}]
  })
  if (new Set(files.map(file => file.path)).size !== files.length) throw new Error('Ambiguous decoded HTML resource paths')
  return {files, index: '/' + decodeURIComponent(new URL(index).pathname.slice(base.pathname.length))}
}
