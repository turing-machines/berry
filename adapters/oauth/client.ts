import {randomBytes, randomUUID} from 'node:crypto'
import {discoverAuthorizationServerMetadata, discoverOAuthProtectedResourceMetadata, exchangeAuthorization, extractWWWAuthenticateParams, refreshAuthorization, registerClient, startAuthorization,
  type AuthorizationServerMetadata, type OAuthClientInformationFull, type OAuthTokens} from '@modelcontextprotocol/client'
import {OAuthTokensSchema} from '@modelcontextprotocol/core'
import type {CredentialStoreSelection, ManagedCredential, ManagedCredentials} from '../../machine/secrets.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'

export type OAuthConfiguration = Readonly<{issuer: string; resource: string; clientId?: string; scopes: readonly string[]}>
type Grant = {contract: 'oauth-pkce-v1'; configuration: string; id: string;
  phase: 'preparing' | 'authorizing' | 'exchanging' | 'ready' | 'refreshing' | 'disconnected';
  attempt?: string;
  client?: OAuthClientInformationFull; metadata?: AuthorizationServerMetadata;
  redirectUri?: string; state?: string; verifier?: string; deadline?: number;
  tokens?: OAuthTokens; expiresAt?: number | null}
export type OAuthObservation = Readonly<{status: 'disconnected' | 'pending' | 'ready' | 'reconnect'; issuer: string; resource: string; scopes: readonly string[]}>
export type OAuthImport = Readonly<{tokens: OAuthTokens; expiresAt: number | null}>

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

/** One configured OAuth grant owns its protocol lifetime. Secrets owns every
 * durable value and CAS; no token copy or competing grant store enters State.
 * The MCP SDK supplies standard OAuth primitives, without its retrying auth()
 * orchestrator or transport's automatic replay of a resource request. */
export class OAuthClient {
  readonly #credentials: ManagedCredentials
  readonly #name: string
  readonly #destination: string
  readonly #configuration: OAuthConfiguration
  readonly #identity: string
  readonly #send: typeof fetch
  readonly #now: () => number
  readonly #stop = new AbortController()
  #tail: Promise<unknown> = Promise.resolve()
  #queued = 0
  #attempt: string | undefined

  constructor(credentials: ManagedCredentials, name: string, destination: string, configuration: OAuthConfiguration, send: typeof fetch = fetch, now = Date.now) {
    const issuer = oauthURL(configuration.issuer), resource = oauthURL(configuration.resource)
    if (issuer.search || resource.search || !Array.isArray(configuration.scopes) || configuration.scopes.length > 64
      || configuration.scopes.some(scope => typeof scope !== 'string' || !/^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/.test(scope))
      || new Set(configuration.scopes).size !== configuration.scopes.length
      || configuration.clientId !== undefined && (!configuration.clientId || configuration.clientId.length > 1024)) throw new Error('Invalid configured OAuth issuer, resource, client or scopes')
    this.#credentials = credentials; this.#name = name; this.#destination = destination
    this.#configuration = Object.freeze({...configuration, scopes: Object.freeze([...configuration.scopes])})
    this.#identity = address(configuration as unknown as Json)
    this.#send = send; this.#now = now
  }

  async #read(): Promise<{held: ManagedCredential; grant: Grant} | undefined> {
    const held = await this.#credentials.read(this.#name, this.#destination)
    if (!held) return undefined
    let value: unknown
    try {value = JSON.parse(held.value)} catch {throw new Error('Selected OAuth custody contains an unsupported credential')}
    if (!isObject(value) || value.contract !== 'oauth-pkce-v1' || value.configuration !== this.#identity
      || typeof value.id !== 'string' || !['preparing', 'authorizing', 'exchanging', 'ready', 'refreshing', 'disconnected'].includes(String(value.phase))) {
      throw new Error('Selected OAuth grant belongs to another configuration; select its original custody or explicitly configure a new credential')
    }
    return {held, grant: value as unknown as Grant}
  }

  async #save(held: ManagedCredential, grant: Grant): Promise<void> {
    const value = JSON.stringify(grant)
    // Another credential may change the store-wide revision. Re-observe the
    // same item; never repeat the network exchange or overwrite a changed grant.
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await this.#credentials.read(this.#name, this.#destination)
      if (!current) throw new Error('OAuth custody was removed during the operation')
      if (current.value === value) return
      if (current.version !== held.version) throw new Error('OAuth grant changed during the operation; its original result was not substituted')
      try {await this.#credentials.replace(this.#name, this.#destination, current, value); return}
      catch {if (attempt === 2) throw new Error('OAuth custody update is unconfirmed; reconnect explicitly before further use')}
    }
  }

  #run<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.#queued >= 8) return Promise.reject(new Error('OAuth connection is busy; no additional exchange was admitted'))
    this.#queued++
    const lifetime = AbortSignal.any([signal, this.#stop.signal, AbortSignal.timeout(30000)])
    const result = this.#tail.then(() => {lifetime.throwIfAborted(); return work(lifetime)}).finally(() => {this.#attempt = undefined})
    this.#tail = result.catch(() => {}).finally(() => {this.#queued--})
    return result
  }

  #fetch(signal: AbortSignal, allowed: (url: URL) => boolean): typeof fetch {
    return async (input, init) => {
      const url = oauthURL(String(input))
      if (!allowed(url)) throw new Error('OAuth request leaves its original configured endpoint')
      signal.throwIfAborted()
      const response = await this.#send(url, {...init, redirect: 'error', credentials: 'omit', signal})
      const reader = response.body?.getReader(), chunks: Uint8Array[] = []
      let size = 0
      const cancel = () => {void reader?.cancel().catch(() => {})}
      signal.addEventListener('abort', cancel, {once: true})
      try {
        while (reader) {
          signal.throwIfAborted()
          const part = await reader.read()
          signal.throwIfAborted()
          if (part.done) break
          if ((size += part.value.byteLength) > 65536) throw new Error('OAuth response exceeds 64 KiB')
          chunks.push(part.value)
        }
        return new Response(reader ? Buffer.concat(chunks) : null, {status: response.status, headers: response.headers})
      } finally {signal.removeEventListener('abort', cancel); await reader?.cancel().catch(() => {}); reader?.releaseLock()}
    }
  }

  async inspect(): Promise<OAuthObservation> {
    const attempt = this.#attempt
    const grant = (await this.#read())?.grant
    // An admitted exchange is pending on its original live owner. A reconstructed
    // owner cannot mistake the durable intent for a still-running request.
    const exchanging = grant?.attempt !== undefined && [attempt, this.#attempt].includes(grant.attempt)
      && (grant.phase === 'exchanging' || grant.phase === 'refreshing')
    const status = !grant || grant.phase === 'disconnected' ? 'disconnected' : grant.phase === 'ready' ? 'ready'
      : exchanging || grant.phase === 'authorizing' && (grant.deadline ?? 0) > this.#now() ? 'pending' : 'reconnect'
    return {status, issuer: this.#configuration.issuer, resource: this.#configuration.resource, scopes: this.#configuration.scopes}
  }

  async importVersion(): Promise<string | null> {return (await this.#read())?.held.version ?? null}

  // Explicit host setup transfers a known public client's grant into existing
  // managed custody. The observed version prevents a lost import reply from
  // overwriting a subsequently refreshed credential with the original tokens.
  async import(value: OAuthImport, version: string | null, store: CredentialStoreSelection | undefined, signal: AbortSignal): Promise<void> {
    value = immutable(value)
    store = store === undefined ? undefined : immutable(store)
    return this.#run(signal, async signal => {
      const c = this.#configuration
      if (!c.clientId) throw new Error('Credential import requires an explicitly configured original OAuth client')
      const tokens = this.#tokens(value.tokens)
      if (value.expiresAt !== null && (!Number.isSafeInteger(value.expiresAt) || value.expiresAt <= 0)) throw new Error('Invalid imported OAuth expiry')
      if (value.expiresAt !== null && value.expiresAt <= this.#now() + 30000 && !tokens.refresh_token) throw new Error('Expired OAuth access requires a refresh token or a new login')
      const prior = await this.#read()
      if ((prior?.held.version ?? null) !== version) throw new Error('OAuth custody changed; inspect before importing again')
      const metadata = await discoverAuthorizationServerMetadata(c.issuer, {fetchFn: this.#fetch(signal, url => url.origin === new URL(c.issuer).origin)})
      if (!metadata || metadata.issuer !== c.issuer || !metadata.token_endpoint) throw new Error('Issuer metadata does not establish the configured OAuth token endpoint')
      oauthURL(metadata.token_endpoint)
      const grant: Grant = {contract: 'oauth-pkce-v1', configuration: this.#identity, id: randomUUID(), phase: 'ready',
        client: {client_id: c.clientId, redirect_uris: []}, metadata, tokens, expiresAt: value.expiresAt}
      signal.throwIfAborted()
      if (prior) await this.#save(prior.held, grant)
      else {
        if (!store) throw new Error('Select credential storage before importing this resource')
        await this.#credentials.create(this.#name, this.#destination, store, JSON.stringify(grant))
      }
    })
  }

  async discoverResource(signal: AbortSignal): Promise<void> {
    const c = this.#configuration, lifetime = AbortSignal.any([signal, this.#stop.signal, AbortSignal.timeout(15000)])
    try {
      // An unauthenticated observation obtains the resource's own challenge.
      // Only headers are needed: cancel a public SSE body instead of waiting
      // for its lifetime, and never send credentials to metadata discovery.
      const response = await this.#send(c.resource, {method: 'GET', headers: {accept: 'application/json, text/event-stream'},
        redirect: 'error', credentials: 'omit', signal: lifetime})
      let resourceMetadataUrl: URL | undefined
      try {if (response.status === 401) resourceMetadataUrl = extractWWWAuthenticateParams(bearerChallenge(response)).resourceMetadataUrl}
      finally {await response.body?.cancel()}
      if (resourceMetadataUrl) oauthURL(resourceMetadataUrl.href)
      const resource = await discoverOAuthProtectedResourceMetadata(c.resource, resourceMetadataUrl ? {resourceMetadataUrl} : {},
        this.#fetch(lifetime, url => url.origin === new URL(c.resource).origin || url.href === resourceMetadataUrl?.href))
      if (resource.resource !== c.resource || !resource.authorization_servers?.includes(c.issuer)) throw new Error('OAuth resource metadata differs')
    } catch {throw new Error('The resource does not advertise the configured OAuth issuer and exact audience')}
  }

  async begin(redirectUri: string, store: CredentialStoreSelection | undefined, signal: AbortSignal): Promise<{url: string}> {
    store = store === undefined ? undefined : immutable(store)
    oauthURL(redirectUri)
    return this.#run(signal, async signal => {
      const prior = await this.#read(), grant: Grant = {contract: 'oauth-pkce-v1', configuration: this.#identity, id: randomUUID(), phase: 'preparing'}
      if (prior?.grant.client) grant.client = prior.grant.client
      if (prior) await this.#save(prior.held, grant)
      else {
        if (!store) throw new Error('Select credential storage before connecting this resource')
        await this.#credentials.create(this.#name, this.#destination, store, JSON.stringify(grant))
      }
      const held = (await this.#read())!.held, c = this.#configuration
      try {
        const metadata = await discoverAuthorizationServerMetadata(c.issuer, {fetchFn: this.#fetch(signal, url => url.origin === new URL(c.issuer).origin)})
        if (!metadata || metadata.issuer !== c.issuer || !metadata.authorization_endpoint || !metadata.token_endpoint
          || !metadata.code_challenge_methods_supported?.includes('S256')) throw new Error('Issuer metadata does not establish the configured PKCE contract')
        oauthURL(metadata.authorization_endpoint); oauthURL(metadata.token_endpoint)
        const client = c.clientId ? {client_id: c.clientId, redirect_uris: [redirectUri]}
          : grant.client?.redirect_uris.includes(redirectUri) ? grant.client : await registerClient(c.issuer, {metadata,
          clientMetadata: {client_name: 'Berry', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none'},
          fetchFn: this.#fetch(signal, url => url.href === metadata.registration_endpoint)})
        const state = randomBytes(32).toString('base64url')
        const authorization = await startAuthorization(c.issuer, {metadata, clientInformation: client, redirectUrl: redirectUri,
          scope: c.scopes.join(' '), state, resource: c.resource})
        signal.throwIfAborted()
        await this.#save(held, {...grant, phase: 'authorizing', client, metadata, redirectUri, state,
          verifier: authorization.codeVerifier, deadline: this.#now() + 300000})
        return {url: authorization.authorizationUrl.href}
      } catch {throw new Error('OAuth connection could not be prepared. Inspect the configured issuer and start a new connection explicitly.')}
    })
  }

  async complete(parameters: Readonly<Record<string, string>>, signal: AbortSignal): Promise<void> {
    parameters = immutable(parameters)
    return this.#run(signal, async signal => {
      const current = await this.#read(), grant = current?.grant
      if (!current || grant?.phase !== 'authorizing' || grant.state !== parameters.state || !parameters.code || parameters.code.length > 4096
        || (grant.deadline ?? 0) <= this.#now() || parameters.error || parameters.iss !== undefined && parameters.iss !== this.#configuration.issuer
        || !grant.client || !grant.metadata || !grant.verifier || !grant.redirectUri) throw new Error('OAuth callback does not match an unexpired pending connection')
      const exchanging: Grant = {...grant, phase: 'exchanging', attempt: randomUUID()}
      this.#attempt = exchanging.attempt
      await this.#save(current.held, exchanging)
      const held = (await this.#read())!.held
      try {
        const tokens = await exchangeAuthorization(this.#configuration.issuer, {metadata: grant.metadata, clientInformation: grant.client,
          authorizationCode: parameters.code, codeVerifier: grant.verifier, redirectUri: grant.redirectUri, resource: this.#configuration.resource,
          fetchFn: this.#fetch(signal, url => url.href === grant.metadata!.token_endpoint)})
        await this.#ready(held, grant, tokens)
      } catch {throw new Error('OAuth exchange is unconfirmed or refused. Start a new connection; the authorization code was not replayed.')}
    })
  }

  #tokens(tokens: OAuthTokens): OAuthTokens {
    const parsed = OAuthTokensSchema.safeParse(tokens)
    if (!parsed.success) throw new Error('Unsupported OAuth token response')
    tokens = parsed.data
    if (tokens.token_type.toLowerCase() !== 'bearer' || !tokens.access_token || tokens.access_token.length > 8192 || /[\r\n\0]/.test(tokens.access_token)
      || tokens.refresh_token !== undefined && (!tokens.refresh_token || tokens.refresh_token.length > 8192 || /[\r\n\0]/.test(tokens.refresh_token))
      || tokens.scope !== undefined && (tokens.scope.split(' ').length !== this.#configuration.scopes.length
        || tokens.scope.split(' ').some(scope => !this.#configuration.scopes.includes(scope)))
      || tokens.expires_in !== undefined && (!Number.isSafeInteger(tokens.expires_in) || tokens.expires_in <= 0 || tokens.expires_in > 31536000)) {
      throw new Error('OAuth token response changed the selected scope or has unsupported expiry')
    }
    return tokens
  }

  async #ready(held: ManagedCredential, grant: Grant, tokens: OAuthTokens): Promise<void> {
    tokens = this.#tokens(tokens)
    await this.#save(held, {contract: grant.contract, configuration: grant.configuration, id: grant.id, phase: 'ready',
      client: grant.client!, metadata: grant.metadata!, tokens, expiresAt: tokens.expires_in === undefined ? null : this.#now() + tokens.expires_in * 1000})
  }

  use(signal: AbortSignal, expectedGrant?: string): Promise<{token: string; grant: string}> {
    return this.#run(signal, async signal => {
      const current = await this.#read(), grant = current?.grant
      if (!current || grant?.phase !== 'ready' || !grant.tokens || expectedGrant !== undefined && grant.id !== expectedGrant) {
        throw new Error('OAuth resource access requires its original ready grant; reconnect and rediscover explicitly')
      }
      if (grant.expiresAt !== null && (grant.expiresAt ?? 0) <= this.#now() + 30000) {
        if (!grant.tokens.refresh_token || !grant.client || !grant.metadata) throw new Error('OAuth access expired; reconnect this resource')
        // Independently reconstructed owners can read the same ready grant.
        // Distinct intent prevents a winner's saved phase from being mistaken
        // for another owner's lost custody acknowledgement.
        this.#attempt = randomUUID()
        await this.#save(current.held, {...grant, phase: 'refreshing', attempt: this.#attempt})
        const held = (await this.#read())!.held
        try {
          const tokens = await refreshAuthorization(this.#configuration.issuer, {metadata: grant.metadata, clientInformation: grant.client,
            refreshToken: grant.tokens.refresh_token, resource: this.#configuration.resource,
            fetchFn: this.#fetch(signal, url => url.href === grant.metadata!.token_endpoint)})
          // A refresh response may retain the original refresh token by omitting
          // its replacement. Only a supplied replacement rotates that credential.
          await this.#ready(held, grant, {...tokens, refresh_token: tokens.refresh_token ?? grant.tokens.refresh_token})
        } catch {throw new Error('OAuth refresh is unconfirmed or refused. Reconnect explicitly; the original refresh token was not replayed.')}
      }
      const ready = await this.#read()
      if (ready?.grant.phase !== 'ready' || ready.grant.id !== grant.id || !ready.grant.tokens) throw new Error('OAuth grant changed before resource access')
      signal.throwIfAborted()
      return {token: ready.grant.tokens.access_token, grant: grant.id}
    })
  }

  rejected(grantId: string, token: string, signal: AbortSignal): Promise<void> {
    return this.#run(signal, async () => {
      const current = await this.#read()
      if (current?.grant.phase === 'ready' && current.grant.id === grantId && current.grant.tokens?.access_token === token)
        await this.#save(current.held, {...current.grant, expiresAt: 0})
    })
  }

  disconnect(signal: AbortSignal): Promise<void> {
    return this.#run(signal, async () => {
      const current = await this.#read()
      if (current) await this.#save(current.held, {contract: current.grant.contract, configuration: current.grant.configuration,
        id: current.grant.id, phase: 'disconnected', ...(current.grant.client ? {client: current.grant.client} : {})})
    })
  }
  async close(): Promise<void> {this.#stop.abort(); await this.#tail}
}
