export const audioProtocol = 'berry-pcm-v1'

// Browsers offer credentials in a subprotocol because WebSocket cannot set
// Authorization. The server selects only the media protocol in its reply.
type Access = Readonly<{token: string}>

export function audioProtocols(access: Access): string[] {
  const credential = access.token
  if (!credential || !/^[\x21-\x7e]+$/.test(credential)) throw new Error('Invalid audio transport credential')
  return [audioProtocol, 'bearer.' + btoa(credential).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')]
}

export function audioAccess(offer: string | undefined): Access | undefined {
  const fields = offer?.split(',').map(value => value.trim())
  if (fields?.length !== 2 || fields[0] !== audioProtocol) return
  const match = /^bearer\.([A-Za-z0-9_-]+)$/.exec(fields[1]!)
  if (!match) return
  try {
    const value = atob(match[1]!.replaceAll('-', '+').replaceAll('_', '/'))
    const access = {token: value}
    if (audioProtocols(access)[1] === fields[1]) return access
  } catch {return}
}
