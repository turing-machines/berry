import type {FileContent} from '../utils/file-reader.ts'
import type {RequestHandler} from './listener.ts'
import {fileFormat, fileName} from '../utils/file-format.ts'
import {HTTPError} from './request.ts'
import {serveFile} from './file-response.ts'

// A caller mounts only its public file reader. There are no reserved paths.
export function staticFiles(open: (path: string) => FileContent | undefined, index = 'index.html'): RequestHandler {
  return async (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, {allow: 'GET, HEAD'}).end()
      return
    }
    const target = request.url?.split('?', 1)[0]
    if (!target?.startsWith('/') || target.startsWith('//')) throw new HTTPError(400, 'Invalid file target')
    let path: string
    try {path = decodeURIComponent(target.slice(1))}
    catch {throw new HTTPError(400, 'Invalid encoded path')}
    if (path.includes('\\') || path.includes('\0') || path.split('/').some(part => part === '.' || part === '..'))
      throw new HTTPError(400, 'Invalid public file path')
    const name = path === '' ? index : path.endsWith('/') ? path + 'index.html' : path
    let file = open(name)
    if (!file) {
      const packed = open(name + '.br')
      if (!packed) throw new HTTPError(404, 'File not found')
      response.setHeader('vary', 'Accept-Encoding')
      const accepted = request.headers['accept-encoding']
      if (accepted !== undefined) {
        const offered = accepted.toLowerCase().split(',').map(item => item.trim().split(/\s*;\s*/))
        const preference = offered.find(([coding]) => coding === 'br') ?? offered.find(([coding]) => coding === '*')
        if (!preference || preference[1] !== undefined && !(Number(preference[1].replace(/^q=/, '')) > 0)) {
          await packed.close()
          throw new HTTPError(406, 'This resource uses Brotli content encoding')
        }
      }
      file = {...packed, filename: fileName(name), mediaType: fileFormat(name)?.mediaTypes[0] ?? 'application/octet-stream'}
      response.setHeader('content-encoding', 'br')
    }
    response.setHeader('cache-control', 'private, no-cache')
    if (!path && index.includes('/')) {
      await file.close()
      response.writeHead(307, {location: '/' + index.split('/').map(encodeURIComponent).join('/') + request.url!.slice(target.length)}).end()
      return
    }
    const stop = new AbortController()
    const cancel = () => stop.abort()
    response.once('close', cancel)
    try {await serveFile(file, request, response, stop.signal, 'inline')}
    finally {response.off('close', cancel)}
  }
}
