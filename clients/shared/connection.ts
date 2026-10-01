export type Connection = Readonly<{url: string; token: string}>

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
  return Object.freeze({url: url.origin, token: item.token})
}
