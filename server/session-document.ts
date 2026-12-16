import type {IncomingMessage, ServerResponse} from 'node:http'

export const sessionMeta = 'berry-session'

export function isIndexRequest(request: IncomingMessage, path: string) {
  const filename = path.split('?', 1)[0]
  return (filename === '/' || filename === '/index.html') && (request.method === 'GET' || request.method === 'HEAD')
}

export function serveDocument(request: IncomingMessage, response: ServerResponse, html: string) {
  response.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(html)})
  response.end(request.method === 'HEAD' ? undefined : html)
}

// Bind the authored document before its scripts run. URLSearchParams escapes
// arbitrary identifiers; only the field separator needs HTML attribute escaping.
export function sessionDocument(html: string, session: string | undefined, token: string) {
  const fields = new URLSearchParams({...session && {session}, token}).toString().replaceAll('&', '&amp;')
  const meta = '<meta name="' + sessionMeta + '" content="' + fields + '">'
  const head = /<head(?:\s[^>]*)?>/i.exec(html)
  const offset = head ? head.index + head[0].length : /^(?:\uFEFF?\s*<!doctype\s[^>]*>)?/i.exec(html)![0].length
  return html.slice(0, offset) + meta + html.slice(offset)
}
