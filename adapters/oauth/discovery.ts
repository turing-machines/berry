import {discoverOAuthProtectedResourceMetadata, extractWWWAuthenticateParams} from '@modelcontextprotocol/client'
import {Content} from '../../runtime/memory/content.ts'
import {Logger, logError} from '../../utils/log.ts'

// Headers coalesces multiple WWW-Authenticate fields. The SDK currently reads
// only the first challenge; isolate Bearer without splitting quoted commas or
// accepting a resource_metadata parameter belonging to another auth scheme.
function bearerChallenge(response: Response): Response {
  const pieces = response.headers.get('www-authenticate')?.match(/(?:[^",]|"(?:\\.|[^"\\])*")+/g) ?? []
  const challenges: {scheme: string; parameters: string[]}[] = []
  for (const piece of pieces) {
    const start = /^\s*([!#$%&'*+.^_`|~\w-]+)\s+(?!\s*=)(.*)$/s.exec(piece)
    if (start) challenges.push({scheme: start[1]!.toLowerCase(), parameters: [start[2]!]})
    else if (challenges.length) challenges.at(-1)!.parameters.push(piece)
  }
  const bearer = challenges.find(challenge => challenge.scheme === 'bearer')
  // Match complete parameters, not substrings inside a quoted realm. Normalize
  // optional whitespace for the SDK helper, and refuse ambiguous duplicates.
  const metadata = bearer?.parameters.flatMap(parameter => {
    const match = /^\s*resource_metadata\s*=\s*(?:"((?:\\.|[^"\\])*)"|([!#$%&'*+.^_`|~\w-]+))\s*$/i.exec(parameter)
    return match ? [(match[1] ?? match[2]!).replace(/\\(.)/g, '$1')] : []
  }) ?? []
  const value = metadata.length === 1 && !/["\\\r\n]/.test(metadata[0]!) ? metadata[0] : undefined
  return new Response(null, {headers: value ? {'www-authenticate': `Bearer resource_metadata="${value}"`} : {}})
}

export function oauthURL(value: string): URL {
  const url = new URL(value)
  if (url.username || url.password || url.hash || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('OAuth requires HTTPS or an explicit loopback HTTP endpoint without embedded credentials or a fragment')
  }
  return url
}

export function oauthFetch(send: typeof fetch, signal: AbortSignal, allowed: (url: URL) => boolean, log = Logger.silent()): typeof fetch {
  return async (input, init) => {
    const url = oauthURL(String(input))
    if (!allowed(url)) throw new Error('OAuth request leaves its original configured endpoint')
    signal.throwIfAborted()
    const started = log.time()
    let statusCode: number | undefined, bytes = 0, failed = true, failure: unknown
    try {
      const response = await send(url, {...init, redirect: 'error', credentials: 'omit', signal})
      statusCode = response.status
      const reader = response.body?.getReader(), chunks: Uint8Array[] = []
      const cancel = () => {void reader?.cancel().catch(() => {})}
      signal.addEventListener('abort', cancel, {once: true})
      try {
        while (reader) {
          signal.throwIfAborted()
          const part = await reader.read()
          signal.throwIfAborted()
          if (part.done) break
          if ((bytes += part.value.byteLength) > 65536) throw new Error('OAuth response exceeds 64 KiB')
          chunks.push(part.value)
        }
        failed = false
        return new Response(reader ? Buffer.concat(chunks) : null, {status: response.status, headers: response.headers})
      } finally {signal.removeEventListener('abort', cancel); await reader?.cancel().catch(() => {}); reader?.releaseLock()}
    } catch (error) {failure = error; throw error}
    finally {log.emit(failed ? 'warn' : 'info', 'oauth.request', {statusCode, bytes, durationMs: log.elapsed(started),
      outcome: signal.aborted ? 'cancelled' : failed ? 'failed' : 'received', ...(failed ? logError(failure) : {})})}
  }
}

export async function discoverOAuthResource(resource: string, signal: AbortSignal, send: typeof fetch = fetch, log = Logger.silent(),
  challenge: typeof fetch = send) {
  const endpoint = oauthURL(resource)
  if (resource.length > 8192 || endpoint.search) throw new Error('Resource discovery requires an exact endpoint without query credentials')
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(15000)])
  const started = log.time()
  let succeeded = false
  try {
    const response = await challenge(resource, {method: 'GET', headers: {accept: 'application/json, text/event-stream'},
      redirect: 'error', credentials: 'omit', signal: lifetime})
    let resourceMetadataUrl: URL | undefined
    try {if (response.status === 401) resourceMetadataUrl = extractWWWAuthenticateParams(bearerChallenge(response)).resourceMetadataUrl}
    finally {await response.body?.cancel()}
    if (resourceMetadataUrl && (oauthURL(resourceMetadataUrl.href).protocol !== endpoint.protocol && endpoint.protocol === 'https:'))
      throw new Error('Protected resource metadata must not downgrade HTTPS')
    const metadata = await discoverOAuthProtectedResourceMetadata(resource, resourceMetadataUrl ? {resourceMetadataUrl} : {},
      oauthFetch(send, lifetime, url => url.origin === endpoint.origin || url.href === resourceMetadataUrl?.href, log))
    if (metadata.resource !== resource || !metadata.authorization_servers?.length) throw new Error('OAuth resource metadata differs from the requested audience')
    for (const issuer of metadata.authorization_servers) {
      const url = oauthURL(issuer)
      if (url.search || endpoint.protocol === 'https:' && url.protocol !== 'https:') throw new Error('OAuth issuer must not include a query or downgrade HTTPS')
    }
    succeeded = true
    return metadata
  } finally {log.emit(succeeded ? 'info' : 'warn', 'oauth.discovery', {targetId: new Content(resource, 65536).ref,
    outcome: succeeded ? 'observed' : lifetime.aborted ? 'cancelled' : 'unavailable', durationMs: log.elapsed(started)})}
}
