/** A finite browser destination. Never accept file, custom schemes or arbitrary callback paths. */
export function accountLink(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('Invalid account browser destination')
  const url = new URL(value)
  if (url.username || url.password || url.hash || url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) throw new Error('Account browser destinations require HTTPS')
  if (url.pathname === '/billing' && !url.search) return url.href
  const port = url.searchParams.get('port') ?? ''
  if (url.pathname !== '/connect' || url.searchParams.size !== 3 || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535
    || !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('state') ?? '') || !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('code_challenge') ?? '')) throw new Error('Start a fresh account connection before opening its browser link')
  return url.href
}
