// sameHost is explicit routing configuration, not an authorization grant or a
// fact inferred from an API hostname (which may address a tunnel).
export type Connection = Readonly<{url: string; token: string; sameHost?: boolean;
  hosted?: Pick<HostedConnection, 'accountId' | 'machineId' | 'expiresAt'>}>

/** Only the private action response supplies a hosted transport credential. */
export function hostedConnection(value: unknown, expected: Pick<HostedAccount, 'origin' | 'accountId' | 'machineId'>): Connection {
  const access = readHostedConnection(value, expected)
  return Object.freeze({url: access.origin + prefix('machines.proxy', {machine: access.machineId}), token: access.token, sameHost: false,
    hosted: Object.freeze({accountId: access.accountId, machineId: access.machineId, expiresAt: access.expiresAt})})
}

export function connection(value: unknown): Connection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid machine connection')
  const item = value as Record<string, unknown>
  if (typeof item.url !== 'string') throw new Error('Invalid machine address')
  const url = new URL(item.url)
  if (item.hosted !== undefined) {
    if (!item.hosted || typeof item.hosted !== 'object' || Array.isArray(item.hosted)
      || Object.keys(item.hosted).sort().join() !== 'accountId,expiresAt,machineId' || item.sameHost === true) throw new Error('Invalid hosted machine connection')
    const scope = item.hosted as Connection['hosted'] & {}
    const result = hostedConnection({contract: 'berry-hosted-connection-v1', origin: url.origin, ...scope, token: item.token},
      {origin: url.origin, accountId: scope.accountId, machineId: scope.machineId})
    if (item.url !== result.url || item.sameHost !== undefined && item.sameHost !== false) throw new Error('Use the original hosted machine mount')
    return result
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/'
    || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error('Use an HTTPS machine address or local HTTP address')
  }
  if (typeof item.token !== 'string' || !/^[\x21-\x7e]{32,256}$/.test(item.token)) throw new Error('Enter the machine access token (32–256 characters)')
  if (item.sameHost !== undefined && typeof item.sameHost !== 'boolean') throw new Error('Invalid machine interface route')
  return Object.freeze({url: url.origin, token: item.token, ...(item.sameHost === undefined ? {} : {sameHost: item.sameHost})})
}
import {readHostedConnection, type HostedAccount, type HostedConnection} from '@berry/cloud-client/machines'
import {prefix} from '@berry/cloud-client/api'
