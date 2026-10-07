// sameHost is explicit routing configuration, not an authorization grant or a
// fact inferred from an API hostname (which may address a tunnel).
export type Connection = Readonly<{url: string; token: string; sameHost?: boolean}>

export function connection(value: unknown): Connection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid machine connection')
  const item = value as Record<string, unknown>
  if (typeof item.url !== 'string') throw new Error('Invalid machine address')
  const url = new URL(item.url)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/'
    || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error('Use an HTTPS machine address or local HTTP address')
  }
  if (typeof item.token !== 'string' || !/^[\x21-\x7e]{32,256}$/.test(item.token)) throw new Error('Enter the machine access token (32–256 characters)')
  if (item.sameHost !== undefined && typeof item.sameHost !== 'boolean') throw new Error('Invalid machine interface route')
  return Object.freeze({url: url.origin, token: item.token, ...(item.sameHost === undefined ? {} : {sameHost: item.sameHost})})
}
