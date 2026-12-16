import {once} from 'node:events'
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {FileContent} from '../utils/file-reader.ts'
import {HTTPError} from './request.ts'

// The caller supplies an authorized reader. Release its open handle when
// present. A retained page reader borrows its request's storage instead.
export async function serveFile(file: Omit<FileContent, 'close'> & Partial<Pick<FileContent, 'close'>>, request: IncomingMessage,
  response: ServerResponse, signal: AbortSignal, disposition: 'attachment' | 'inline' = 'attachment'): Promise<void> {
  try {
    const {etag, size} = file
    const matches = (header: string, weak: boolean) => header === '*' || (header.match(/(?:W\/)?"[^"]*"/g) ?? [])
      .some(tag => weak ? tag.replace(/^W\//, '') === etag.replace(/^W\//, '') : !tag.startsWith('W/') && tag === etag)
    if (request.headers['if-match'] !== undefined && !matches(request.headers['if-match'], false)) throw new HTTPError(412, 'The file representation changed')
    if (request.headers['if-none-match'] !== undefined && matches(request.headers['if-none-match'], true)) {
      response.writeHead(304, {etag}).end()
      return
    }
    let start = 0, end = size - 1, partial = false
    const range = request.method === 'GET' && (request.headers['if-range'] === undefined || request.headers['if-range'] === etag)
      ? request.headers.range : undefined
    if (range !== undefined) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range)
      const a = match?.[1], b = match?.[2]
      if (a) {start = Number(a); end = b ? Math.min(Number(b), end) : end}
      else if (b) start = Math.max(0, size - Number(b))
      if (!match || !a && !b || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
        || b && !Number.isSafeInteger(Number(b))
        || start > end || start >= size || !a && Number(b) === 0) {
        response.writeHead(416, {'content-range': `bytes */${size}`, 'content-length': '0'}).end()
        return
      }
      partial = true
    }
    signal.throwIfAborted()
    response.writeHead(partial ? 206 : 200, {'content-type': file.mediaType, 'content-length': String(end - start + 1),
      'content-disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(file.filename).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))}`,
      'accept-ranges': 'bytes', etag, ...(partial ? {'content-range': `bytes ${start}-${end}/${size}`} : {})})
    if (request.method !== 'HEAD') for await (const chunk of file.read(start, end - start + 1, signal)) {
      signal.throwIfAborted()
      if (!response.write(chunk)) await once(response, 'drain', {signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])})
    }
    response.end()
  } finally {await file.close?.()}
}
