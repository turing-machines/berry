import {OAuthClient, oauthURL, type OAuthImport} from '../../adapters/oauth/client.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import type {ManagedCredentials, CredentialStoreSelection} from '../../machine/secrets.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {HostChannel} from '../../server/channel.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import type {MCPOptions} from './configuration.ts'

// Concrete consumers may decode their documented export format. This protocol
// owner knows only normalized OAuth tokens and the explicitly configured client.
export type OAuthImportFormat = Readonly<{label: string; description: string; decode(value: string): OAuthImport}>
export function mcpAuthorization(component: string, options: MCPOptions, credentials: ManagedCredentials, clock: Clock,
  imports: ReadonlyMap<string, OAuthImportFormat> = new Map(), changed?: (id: string) => Promise<void>) {
  const clients = new Map<string, OAuthClient>()
  for (const server of options.servers ?? []) if (server.transport === 'http' && server.authorization) {
    const {secret, ...configuration} = server.authorization
    clients.set(server.id, new OAuthClient(credentials, secret, 'oauth:mcp:' + component, {...configuration, resource: server.url}))
  }
  const name = 'mcp-auth-' + address(component).slice(7, 31), stop = new AbortController()
  let subscribers = 0
  const channel: HostChannel = {
    name,
    async read(signal) {
      signal.throwIfAborted()
      const connections = []
      for (const [id, client] of clients) {
        try {connections.push({id, ...await client.inspect(), ...(imports.has(id) ? {import: {
          label: imports.get(id)!.label, description: imports.get(id)!.description, version: await client.importVersion()}} : {})})}
        catch {connections.push({id, status: 'reconnect', message: 'The configured credential is unavailable or belongs to another connection. Review its selection.'})}
      }
      return {contract: 'oauth-connections-v1', connections} as Json
    },
    async send(value, originalSignal) {
      value = immutable(value)
      const signal = AbortSignal.any([originalSignal, stop.signal])
      if (!isObject(value) || typeof value.connection !== 'string' || !clients.has(value.connection)
        || Object.keys(value).some(key => !['action', 'connection', 'redirectUri', 'store', 'credential', 'version'].includes(key))) throw new Error('Select a configured OAuth connection')
      const client = clients.get(value.connection)!
      if (value.action === 'disconnect') {await client.disconnect(signal); await changed?.(value.connection); return channel.read(signal)}
      let store: CredentialStoreSelection | undefined
      if (value.store !== undefined) {
        if (!isObject(value.store) || !hasKeys(value.store, ['identity', 'revision', 'store'])
          || Object.values(value.store).some(item => typeof item !== 'string' || !item)) throw new Error('Select exact current credential storage')
        store = value.store as CredentialStoreSelection
      }
      if (value.action === 'import') {
        const format = imports.get(value.connection)
        if (!format || typeof value.credential !== 'string' || !value.credential || value.credential.length > 16384
          || value.version !== null && typeof value.version !== 'string' || value.redirectUri !== undefined) throw new Error('Select a supported credential import and its observed version')
        let imported: OAuthImport
        try {imported = format.decode(value.credential)} catch {throw new Error('Credential does not match the selected import format')}
        await client.discoverResource(signal)
        await client.import(imported, value.version as string | null, store, signal)
        await changed?.(value.connection)
        return channel.read(signal)
      }
      if (value.action !== 'connect' || typeof value.redirectUri !== 'string' || imports.has(value.connection)
        || value.credential !== undefined || value.version !== undefined) throw new Error('Expected the configured login method or an explicit disconnect')
      const redirect = oauthURL(value.redirectUri)
      if (!redirect.pathname.endsWith(`/resources/${name}/callback`) || redirect.search) throw new Error('OAuth redirect must return to this component connection')
      redirect.searchParams.set('connection', value.connection)
      await client.discoverResource(signal)
      return client.begin(redirect.href, store, signal)
    },
    async callback(parameters, signal) {
      const client = clients.get(parameters.connection ?? '')
      if (!client) throw new Error('Unknown OAuth connection')
      await client.complete(parameters, AbortSignal.any([signal, stop.signal]))
      await changed?.(parameters.connection!)
    },
    async *subscribe(originalSignal) {
      if (subscribers >= 4) throw new Error('OAuth settings permit at most four observers')
      subscribers++
      const signal = AbortSignal.any([originalSignal, stop.signal])
      try {
        let previous = ''
        for (;;) {
          const observation = await channel.read(signal), encoded = JSON.stringify(observation)
          if (encoded !== previous) {previous = encoded; yield observation}
          await clock.wait(1000, signal)
        }
      } finally {subscribers--}
    },
    async close() {stop.abort(); await Promise.all([...clients.values()].map(client => client.close()))},
  }
  return {clients, channel}
}
