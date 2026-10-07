import {createHmac, randomBytes} from 'node:crypto'
import type {ComponentHost} from '../host.ts'
import type {PeerConfiguration} from '../../machine/realtime-audio.ts'
import {ServiceRefusal} from '../../machine/services.ts'

export type ClientIce = Readonly<{iceServers: readonly Readonly<{url: string; secret?: string}>[]; relay: boolean; ttlSeconds: number}>

// RFC 7064/7065 endpoint spelling; credentials belong in custody, never URLs.
export function iceEndpoint(url: string): boolean {
  const match = /^(stun|turn|turns):(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::([0-9]{1,5}))?(?:\?transport=(udp|tcp))?$/.exec(url)
  return url.length <= 512 && !!match && (!match[2] || Number(match[2]) > 0 && Number(match[2]) <= 65535)
    && !(match[1] === 'turns' && match[3] === 'udp')
}

// coturn's documented TURN REST formula. This derives relay bearer material;
// it does not bind a TURN allocation to a Berry call or revoke it on close.
export async function clientIce(host: ComponentHost, component: string, profile: ClientIce | undefined,
  deadline: number, signal: AbortSignal): Promise<PeerConfiguration> {
  signal.throwIfAborted()
  if (!profile) return {iceServers: [], iceTransportPolicy: 'all'}
  const secrets = new Map<string, string>()
  for (const server of profile.iceServers) if (server.secret && !secrets.has(server.secret)) {
    if (!host.secrets) throw new ServiceRefusal('Client TURN requires its configured custody resolver')
    const credential = await host.secrets.use(server.secret, 'webrtc-client:' + component)
    if (Buffer.byteLength(credential.value) < 32 || Buffer.byteLength(credential.value) > 4096)
      throw new ServiceRefusal('Client TURN authorization secret must contain 32 to 4096 bytes')
    secrets.set(server.secret, credential.value)
  }
  signal.throwIfAborted()
  const now = host.clock.now()
  if (now >= deadline) throw new ServiceRefusal('The original audio allowance ended during credential resolution')
  // A small clock-skew margin is inside the configured TTL ceiling. TURN
  // allocations have their own lifetime; this is not a remote release receipt.
  const expiry = Math.floor(Math.min(deadline + 30000, now + profile.ttlSeconds * 1000) / 1000)
  const username = `${expiry}:${randomBytes(18).toString('base64url')}`
  return {iceTransportPolicy: profile.relay ? 'relay' : 'all', expiresAt: expiry * 1000,
    iceServers: profile.iceServers.map(server => server.secret ? {urls: server.url, username,
      credential: createHmac('sha1', secrets.get(server.secret)!).update(username).digest('base64')} : {urls: server.url})}
}
