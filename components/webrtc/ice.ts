import {createHmac, randomBytes} from 'node:crypto'
import type {ComponentHost} from '../host.ts'
import type {PeerConfiguration} from '../../machine/realtime-audio.ts'
import {ServiceRefusal} from '../../machine/services.ts'
import type {IceServer} from './protocol.ts'

export type ClientIce = Readonly<{iceServers: readonly Readonly<{url: string; secret?: string}>[]; relay: boolean; ttlSeconds: number}>
export type NativeIce = Readonly<{url: string; username?: string; secret?: string; issuer?: string}>

async function turnIssuer(host: ComponentHost, name: string, destination: string): Promise<string> {
  if (!host.secrets) throw new ServiceRefusal('TURN issuance requires its configured custody resolver')
  const credential = await host.secrets.use(name, destination)
  if (Buffer.byteLength(credential.value) < 32 || Buffer.byteLength(credential.value) > 4096)
    throw new ServiceRefusal('TURN authorization secret must contain 32 to 4096 bytes')
  return credential.value
}

function issue(issuer: string, expiry: number): {username: string; credential: string} {
  const username = `${expiry}:${randomBytes(18).toString('base64url')}`
  return {username, credential: createHmac('sha1', issuer).update(username).digest('base64')}
}

// Resolve the selected authority once per opening, before allocating the native
// use. Password and issuer custody have distinct grants; neither implies the other.
export async function nativeIce(host: ComponentHost, component: string, servers: readonly NativeIce[],
  seconds: number, signal: AbortSignal): Promise<{iceServers: IceServer[]; deadline: number}> {
  signal.throwIfAborted()
  const passwords = new Map<string, string>(), issuers = new Map<string, string>()
  for (const server of servers) {
    if (server.secret && !passwords.has(server.secret)) {
      if (!host.secrets) throw new ServiceRefusal('TURN requires the configured credential resolver')
      const credential = await host.secrets.use(server.secret, 'webrtc:' + component)
      if (!credential.value || credential.value.length > 4096) throw new ServiceRefusal('TURN credential is empty or exceeds its bound')
      passwords.set(server.secret, credential.value)
    }
    if (server.issuer && !issuers.has(server.issuer))
      issuers.set(server.issuer, await turnIssuer(host, server.issuer, 'webrtc-issuer:' + component))
    signal.throwIfAborted()
  }
  const deadline = host.clock.now() + seconds * 1000
  const expiry = Math.floor((deadline + 30000) / 1000)
  return {deadline, iceServers: servers.map(server => server.issuer
    ? {urls: server.url, ...issue(issuers.get(server.issuer)!, expiry)}
    : server.secret ? {urls: server.url, username: server.username!, credential: passwords.get(server.secret)!}
      : {urls: server.url})}
}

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
    secrets.set(server.secret, await turnIssuer(host, server.secret, 'webrtc-client:' + component))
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
