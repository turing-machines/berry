import {randomBytes, randomUUID} from 'node:crypto'
import {NativeLogin} from '@berry/cloud-client'
import type {NativeSession} from '@berry/cloud-client'
import {GatewayClient, readModelProfile, type ModelProfile} from '@berry/cloud-client/gateway'
import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {CredentialStoreSelection, ManagedCredential} from '../../machine/secrets.ts'
import {address, encode, type Json} from '../../machine/memory/value.ts'
import {readModelInventory, type ModelInventory, type ModelProvider} from '../../machine/models/provider.ts'
import type {ModelDescriptor, GenerationDescriptor} from '../../machine/models/descriptor.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {CloudGeneration} from './generation.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import {hasKeys, isObject, mergeConfiguration} from '../../utils/object.ts'

type Identity = {id: string; origin: string; machineId: string; enrollmentId: string; subject: string | null; accountId: string | null; email: string | null}
type Key = {secret: string; expiresAt: string; revision: string}
type Proposal = {secret: string; expiresAt: string; expectedRevision: string | null}
type Credentials = {connection: string; session: string | null; credential: Key | null; pending: Proposal | null; disconnecting: boolean}
type Models = {connection: string; accountId: string | null; enrollmentId: string; observedAt: string | null; profiles: readonly ModelProfile[]; active: readonly string[]}
class ConnectionRefusal extends Error {}
class CloudFailure extends Error {
  readonly status: number
  constructor(status: number) {super(status === 401 ? 'Sign in again to restore account access.' : 'Cloud did not confirm the request. The saved operation is retained; resume it when access returns.'); this.status = status}
}
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
const key = (value: unknown) => isObject(value) && typeof value.secret === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value.secret)
  && typeof value.expiresAt === 'string' && Number.isFinite(Date.parse(value.expiresAt))

/** Owns one optional account connection. State owns affinity; Secrets owns all credential material. */
export class BerryCloudComponent extends Component<ComponentContribution> implements HostChannel, ModelProvider {
  static readonly package = {id: 'berry-cloud', revision: '1', dependencies: [], capabilities: [],
    presentation: {name: 'Berry Cloud', description: 'Connect a local machine to your Berry account and shared allowances.', publisher: 'Berry', version: '1', family: 'account'},
    credentials: [{path: ['secret'], destination: 'cloud:{id}', managed: true}],
    configuration: {type: 'object' as const, properties: {
      origin: {type: 'string' as const, description: 'Exact HTTPS account origin. The current staging service is https://billing.stage.strawberry.ai.'},
      secret: {type: 'string' as const, description: 'The credential reference managed through Secrets. Use a different name for each connection.'},
    }, required: ['origin', 'secret'], additionalProperties: false}, defaults: {origin: 'https://billing.stage.strawberry.ai', secret: 'BERRY_CLOUD'}}
  readonly #host: ComponentHost
  readonly #origin: string
  readonly #secret: string
  readonly #destination: string
  readonly #stop = new AbortController()
  #login: NativeLogin | undefined
  #work: Promise<void> | undefined
  #busy = false
  #phase = 'saved'
  #message = 'Refresh to verify the saved connection with Cloud.'
  #quotas: Json = []
  #verifiedAt: string | null = null
  #inventory: ModelInventory = readModelInventory({models: [], preference: []})
  #models: Models | undefined
  #scope: Identity | undefined
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const config = mergeConfiguration(BerryCloudComponent.package.defaults, installation.selection?.configuration)
    if (!isObject(config) || !hasKeys(config, ['origin', 'secret']) || typeof config.origin !== 'string' || typeof config.secret !== 'string'
      || !/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(config.secret)) throw new ConnectionRefusal('Configure the account origin and one secret reference')
    const url = new URL(config.origin)
    if (url.origin !== config.origin || url.username || url.password || url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) throw new ConnectionRefusal('Account origin requires HTTPS or an isolated IPv4 loopback service')
    if (!host.access || !host.credentials) throw new ConnectionRefusal('Cloud connection requires machine State and managed credential custody')
    this.#host = host; this.#origin = config.origin; this.#secret = config.secret; this.#destination = `cloud:${this.id}`
  }
  get name() {return `cloud-${address(this.id).slice(7, 55)}`}
  async start(): Promise<ComponentContribution> {
    this.#scope = (await this.#identity()).value
    this.#models = (await this.#readModels(this.#scope)).value
    this.#inventory = readModelInventory({models: this.#models.profiles.map(profile => ({
      connection: `${this.id}-${profile.revision.slice(7)}`, version: profile.revision, provider: this.id, id: profile.model,
      operation: 'generation', input_modalities: ['text'], output_modalities: ['text'], interaction: 'request',
      context_length: profile.contextTokens, max_output_tokens: profile.outputTokens, tools: profile.tools,
      tool_choice: profile.tools ? ['auto', 'none'] : [], structured_output: profile.structuredOutput,
      settings: {type: 'object', properties: {max_output_tokens: {type: 'integer', minimum: 1, maximum: profile.outputTokens},
        temperature: {type: 'number', minimum: 0, maximum: 2}}, required: ['max_output_tokens'], additionalProperties: false},
      defaults: {max_output_tokens: Math.min(4096, profile.outputTokens)}, pricing: null,
      source: this.#origin + '/api/device/models', observed_at: this.#models!.observedAt!,
    })), preference: this.#models.active.map(revision => `${this.id}-${revision.slice(7)}`)}, this.id)
    return {providers: [this], channels: [this], views: [{id: 'account', title: 'Berry Cloud', profile: 'berry-cloud-account-v1', resource: this.name}]}
  }
  describe() {return this.#inventory}
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, _clock: Clock): CloudGeneration {
    const original = this.#inventory.models.find(model => model.connection === descriptor.connection)
    if (!this.#scope || !this.#models || descriptor.operation !== 'generation' || encode(original) !== encode(descriptor)
      || credential !== undefined) throw new ConnectionRefusal('Cloud models require the original saved profile and managed account custody')
    const profile = this.#models.profiles.find(profile => profile.revision === descriptor.version)!
    const scope = this.#scope
    const access = {identity: address({origin: this.#origin, connection: scope.id, enrollmentId: scope.enrollmentId,
      accountId: scope.accountId, profile: profile.revision}), authorize: async () => {await this.#device(scope, this.#stop.signal)}}
    return new CloudGeneration(descriptor as GenerationDescriptor, profile, this.#gateway(scope, send), access,
      this.#models.active.includes(profile.revision) && Date.parse(profile.expiresAt) > this.#host.clock.now())
  }
  async #readModels(identity: Identity): Promise<{value: Models; version: number}> {
    const found = await this.#host.access!.state.get('account', 'models')
    if (found.value === null) return {version: found.version, value: {connection: identity.id, accountId: identity.accountId,
      enrollmentId: identity.enrollmentId, observedAt: null, profiles: [], active: []}}
    const value = found.value
    if (!isObject(value) || !hasKeys(value, ['connection', 'accountId', 'enrollmentId', 'observedAt', 'profiles', 'active'])
      || value.connection !== identity.id || value.accountId !== identity.accountId || value.enrollmentId !== identity.enrollmentId
      || typeof value.observedAt !== 'string' || !Number.isFinite(Date.parse(value.observedAt)) || !Array.isArray(value.profiles)
      || value.profiles.length > 512 || !Array.isArray(value.active) || value.active.length > 256) throw new ConnectionRefusal('The saved model catalog does not match this account connection')
    const profiles = value.profiles.map(readModelProfile), revisions = new Set(profiles.map(profile => profile.revision))
    if (revisions.size !== profiles.length || new Set(value.active).size !== value.active.length || value.active.some(revision => typeof revision !== 'string' || !revisions.has(revision))) throw new ConnectionRefusal('The saved Cloud model identities are invalid')
    return {version: found.version, value: {connection: identity.id, accountId: identity.accountId,
      enrollmentId: identity.enrollmentId, observedAt: value.observedAt, profiles, active: value.active as string[]}}
  }
  async #device(scope: Identity, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted(); this.#stop.signal.throwIfAborted()
    const identity = (await this.#identity()).value, held = await this.#load()
    if (identity.id !== scope.id || identity.accountId !== scope.accountId || identity.enrollmentId !== scope.enrollmentId
      || !held?.value.session || !held.value.credential || held.value.pending || held.value.disconnecting
      || Date.parse(held.value.credential.expiresAt) <= this.#host.clock.now()) throw new ConnectionRefusal('Restore the original Cloud account connection and machine access before using this model')
    signal.throwIfAborted(); this.#stop.signal.throwIfAborted()
    return held.value.credential.secret
  }
  #gateway(scope: Identity, send: typeof fetch = fetch) {
    return new GatewayClient(this.#origin, scope.enrollmentId, signal => this.#device(scope, signal),
      (input, init) => send(input, {...init, signal: AbortSignal.any([this.#stop.signal, ...(init?.signal ? [init.signal] : [])])}))
  }
  async #refreshModels() {
    const identity = (await this.#identity()).value
    const observed = await this.#gateway(identity).models(this.#stop.signal)
    if (observed.accountId !== identity.accountId) throw new ConnectionRefusal('Cloud model discovery belongs to a different account')
    const saved = await this.#readModels(identity), profiles = new Map(saved.value.profiles.map(profile => [profile.revision, profile]))
    for (const profile of observed.models) {
      const original = profiles.get(profile.revision)
      if (original && encode(original) !== encode(profile)) throw new ConnectionRefusal('An existing Cloud model revision changed; its original profile was retained')
      profiles.set(profile.revision, profile)
    }
    if (profiles.size > 512) throw new ConnectionRefusal('The retained model catalog is full. Original recovery profiles were preserved; no catalog change was saved.')
    await this.#host.access!.state.set('account', 'models', saved.version, {connection: identity.id, accountId: identity.accountId,
      enrollmentId: identity.enrollmentId, observedAt: observed.observedAt, profiles: [...profiles.values()], active: observed.models.map(profile => profile.revision)})
    this.#message = observed.models.length ? 'Cloud models saved. Reopen the machine to apply changed model availability; existing work keeps its original connections.'
      : 'No Cloud models are currently available for this account. Existing model requests retain their original recovery access.'
  }
  async #identity(): Promise<{value: Identity; version: number}> {
    const state = this.#host.access!.state
    let found = await state.get('account', 'identity')
    if (found.value === null) found = await state.set('account', 'identity', found.version, {
      id: randomUUID(), origin: this.#origin, machineId: randomUUID(), enrollmentId: randomUUID(), subject: null, accountId: null, email: null,
    })
    const value = found.value
    if (!isObject(value) || !hasKeys(value, ['id', 'origin', 'machineId', 'enrollmentId', 'subject', 'accountId', 'email'])
      || !uuid(value.id) || !uuid(value.machineId) || !uuid(value.enrollmentId) || value.origin !== this.#origin
      || value.subject !== null && typeof value.subject !== 'string' || value.accountId !== null && !uuid(value.accountId)
      || value.email !== null && typeof value.email !== 'string') throw new ConnectionRefusal('This connection belongs to its original account origin. Restore that origin or install a separate connection.')
    return {value: value as Identity, version: found.version}
  }
  async #load(): Promise<{observed: ManagedCredential; value: Credentials} | null> {
    const observed = await this.#host.credentials!.read(this.#secret, this.#destination)
    if (!observed) return null
    let value: unknown
    try {value = JSON.parse(observed.value)} catch {throw new ConnectionRefusal('The saved Cloud credential is invalid. Inspect its original custody in Secrets.')}
    if (!isObject(value) || !hasKeys(value, ['connection', 'session', 'credential', 'pending', 'disconnecting']) || value.connection !== (await this.#identity()).value.id
      || value.session !== null && (typeof value.session !== 'string' || !/^[^\s]{1,4096}$/.test(value.session)) || typeof value.disconnecting !== 'boolean'
      || value.credential !== null && (!key(value.credential) || !isObject(value.credential) || !hasKeys(value.credential, ['secret', 'expiresAt', 'revision']) || typeof value.credential.revision !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value.credential.revision))
      || value.pending !== null && (!key(value.pending) || !isObject(value.pending) || !hasKeys(value.pending, ['secret', 'expiresAt', 'expectedRevision']) || value.pending.expectedRevision !== null && (typeof value.pending.expectedRevision !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value.pending.expectedRevision)))) throw new ConnectionRefusal('The saved credential does not match this connection. It was not replaced.')
    return {observed, value: value as Credentials}
  }
  async #save(value: Credentials, observed: ManagedCredential | null, selected?: CredentialStoreSelection): Promise<void> {
    this.#stop.signal.throwIfAborted()
    if (observed) await this.#host.credentials!.replace(this.#secret, this.#destination, observed, JSON.stringify(value))
    else {
      if (!selected) throw new ConnectionRefusal('Select the original credential store before signing in')
      await this.#host.credentials!.create(this.#secret, this.#destination, selected, JSON.stringify(value))
    }
  }
  async #request(path: string, session: string, method = 'GET', input?: Json, expected?: ManagedCredential): Promise<unknown> {
    // Custody revocation is checked at every outbound use. Logout alone may
    // release a newly created, unsaved session after failed local custody.
    if (path !== '/api/auth/sign-out') {
      const held = await this.#load()
      if (!held || ![held.value.session, held.value.credential?.secret, held.value.pending?.secret].includes(session)) throw new ConnectionRefusal('Credential access changed. Inspect Secrets before resuming.')
      if (expected && held.observed.version !== expected.version) throw new ConnectionRefusal('The saved operation changed before dispatch. Inspect Secrets before resuming.')
    }
    let response: Response
    try {response = await fetch(this.#origin + path, {method, redirect: 'error', signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(15000)]),
      headers: {authorization: `Bearer ${session}`, ...(input === undefined ? {} : {'content-type': 'application/json'})}, ...(input === undefined ? {} : {body: JSON.stringify(input)})})}
    catch {throw new CloudFailure(0)}
    if (!response.ok) {await response.body?.cancel(); throw new CloudFailure(response.status)}
    const reader = response.body?.getReader()
    if (!reader) throw new CloudFailure(0)
    const chunks: Uint8Array[] = []; let size = 0
    try {
      for (;;) {const next = await reader.read(); if (next.done) break; size += next.value.length; if (size > 262144) {await reader.cancel(); throw new CloudFailure(0)} chunks.push(next.value)}
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    } catch {throw new CloudFailure(0)} finally {reader.releaseLock()}
  }
  async #begin(selected: CredentialStoreSelection) {
    const held = await this.#load()
    if (held && (held.observed.revision !== selected.revision || held.observed.reference.store !== selected.store || held.observed.reference.identity !== selected.identity)) throw new ConnectionRefusal('Credential storage changed. Refresh before signing in.')
    if (held?.value.disconnecting) throw new ConnectionRefusal('Resume the pending disconnect before signing in')
    if (held?.value.session) {
      try {
        const current = await this.#request('/api/auth/get-session?disableRefresh=true&disableCookieCache=true', held.value.session)
        if (current !== null) throw new ConnectionRefusal('A session is already saved. Resume the connection or disconnect it before signing in again.')
      }
      catch (error) {if (!(error instanceof CloudFailure) || error.status !== 401) throw error}
    }
    const login = await NativeLogin.open(this.#origin)
    this.#login = login; this.#phase = 'signing-in'; this.#message = 'Finish sign-in in the browser on this computer.'
    this.#work = login.authenticated.then(session => this.#accept(session, held?.observed ?? null, selected))
      .catch(error => {this.#phase = 'pending'; this.#message = error instanceof CloudFailure || error instanceof ConnectionRefusal ? error.message : 'Sign-in was not confirmed. Refresh the connection and inspect Secrets before starting again.'})
      .finally(() => {login.close(); if (this.#login === login) this.#login = undefined; this.#busy = false; this.#work = undefined})
  }
  async #accept(session: NativeSession, observed: ManagedCredential | null, selected: CredentialStoreSelection) {
    let saved = false
    this.#phase = 'pending'; this.#message = 'Saving authorization and connecting the local machine.'
    try {
      const identity = await this.#identity()
      if (identity.value.subject !== null && identity.value.subject !== session.subject) throw new ConnectionRefusal('Sign in to the account already linked to this connection')
      if (identity.value.subject === null) await this.#host.access!.state.set('account', 'identity', identity.version, {...identity.value, subject: session.subject, email: session.email})
      await this.#save({connection: identity.value.id, session: session.token, credential: null, pending: null, disconnecting: false}, observed, selected)
      saved = true
      await this.#resume()
    } finally {
      // No enrollment request precedes confirmed custody. A failed custody write
      // can have persisted, so revoke this new session without erasing that evidence.
      if (!saved) try {await this.#request('/api/auth/sign-out', session.token, 'POST', {})} catch { /* Remote logout remains unconfirmed; no credentials are exposed. */ }
    }
  }
  async #resume(rotate = false) {
    let held = await this.#load()
    if (!held?.value.session) throw new ConnectionRefusal('Sign in before connecting this machine')
    if (held.value.disconnecting) {await this.#disconnect(); return}
    const identity = await this.#identity(), token = held.value.session
    const session = await this.#request('/api/auth/get-session?disableRefresh=true&disableCookieCache=true', token)
    if (!isObject(session) || !isObject(session.user) || session.user.id !== identity.value.subject || session.user.emailVerified !== true) throw new CloudFailure(401)
    const account = await this.#request('/api/account', token, 'POST', {})
    if (!isObject(account) || !uuid(account.id) || identity.value.accountId !== null && identity.value.accountId !== account.id) throw new ConnectionRefusal('The saved session does not match the original account')
    if (identity.value.accountId === null) await this.#host.access!.state.set('account', 'identity', identity.version, {...identity.value, accountId: account.id})
    if (!held.value.pending && held.value.credential && !rotate) {
      try {
        const device = await this.#request('/api/device', held.value.credential.secret)
        if (!isObject(device) || device.id !== identity.value.enrollmentId || device.accountId !== account.id || device.machineId !== identity.value.machineId) throw new ConnectionRefusal('Machine credential scope changed')
        await this.#refresh(); return
      } catch (error) {if (!(error instanceof CloudFailure) || error.status !== 401) throw error}
    }
    if (!held.value.pending) {
      const machine = await this.#request('/api/local-machines', token, 'POST', {id: identity.value.machineId})
      if (!isObject(machine) || machine.id !== identity.value.machineId || machine.kind !== 'local' || machine.accountId !== account.id) throw new ConnectionRefusal('Cloud did not confirm the retained local machine identity')
      let revision: string | null = null, after = ''
      for (let page = 0; page < 3; page++) {
        const values = await this.#request('/api/enrollments' + (after ? '?after=' + encodeURIComponent(after) : ''), token)
        if (!Array.isArray(values)) throw new ConnectionRefusal('Cloud enrollment observation is invalid')
        const found = values.find(value => isObject(value) && value.id === identity.value.enrollmentId)
        if (found) {
          if (found.machineId !== identity.value.machineId || found.accountId !== account.id || found.revokedAt !== null || !/^[1-9][0-9]{0,18}$/.test(found.revision)) throw new ConnectionRefusal('The retained enrollment is revoked or changed. Inspect it in your account.')
          revision = found.revision; break
        }
        if (values.length < 50) break
        after = values.at(-1)?.id
        if (!uuid(after) || page === 2) throw new ConnectionRefusal('Enrollment observation is incomplete; no key was issued')
      }
      await this.#save({...held.value, pending: {secret: randomBytes(32).toString('base64url'), expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(), expectedRevision: revision}}, held.observed)
      held = (await this.#load())!
    }
    const pending = held.value.pending!
    const response = pending.expectedRevision === null
      ? await this.#request('/api/enrollments', token, 'POST', {id: identity.value.enrollmentId, machineId: identity.value.machineId, secret: pending.secret, expiresAt: pending.expiresAt}, held.observed)
      : await this.#request(`/api/enrollments/${identity.value.enrollmentId}/rotate`, token, 'POST', pending, held.observed)
    const revision = String(BigInt(pending.expectedRevision ?? '0') + 1n)
    if (!isObject(response) || response.id !== identity.value.enrollmentId || response.machineId !== identity.value.machineId || response.accountId !== account.id
      || response.revision !== revision || response.expiresAt !== pending.expiresAt || response.revokedAt !== null || response.sessionBound !== true) throw new ConnectionRefusal('Enrollment acknowledgement did not match its retained proposal')
    await this.#save({...held.value, credential: {secret: pending.secret, expiresAt: pending.expiresAt, revision}, pending: null}, held.observed)
    await this.#refresh()
  }
  async #refresh() {
    const held = await this.#load()
    if (!held?.value.session) {this.#phase = 'signed-out'; this.#quotas = []; this.#message = 'Sign in to connect this local machine.'; return}
    if (held.value.disconnecting) {this.#phase = 'disconnecting'; this.#message = 'Remote logout is not yet confirmed. Resume disconnect.'; return}
    if (held.value.pending || !held.value.credential) {this.#phase = 'pending'; this.#message = 'Resume the saved connection operation.'; return}
    const result = await this.#request('/api/account', held.value.session), identity = (await this.#identity()).value
    if (!isObject(result) || !isObject(result.account) || result.account.id !== identity.accountId || !Array.isArray(result.quotas)) throw new ConnectionRefusal('Cloud account observation does not match this connection')
    const device = await this.#request('/api/device', held.value.credential.secret)
    if (!isObject(device) || device.accountId !== identity.accountId || device.id !== identity.enrollmentId || device.machineId !== identity.machineId) throw new ConnectionRefusal('Machine access could not be confirmed')
    this.#quotas = result.quotas.flatMap(item => isObject(item) && ['unit', 'available', 'reserved', 'charged'].every(key => typeof item[key] === 'string')
      ? [{unit: item.unit as string, available: item.available as string, reserved: item.reserved as string, charged: item.charged as string}] : [])
    this.#phase = 'connected'; this.#message = 'Account and local machine access verified. Allowances are shared across your account.'
    this.#verifiedAt = new Date().toISOString()
  }
  async #disconnect() {
    let held = await this.#load()
    if (!held) throw new ConnectionRefusal('The local credential is missing. Remote logout cannot be confirmed; inspect sessions in your browser account.')
    if (!held.value.disconnecting) {await this.#save({...held.value, disconnecting: true}, held.observed); held = (await this.#load())!}
    if (held.value.session) try {await this.#request('/api/auth/sign-out', held.value.session, 'POST', {})} catch (error) {if (!(error instanceof CloudFailure) || error.status !== 401) throw error}
    await this.#save({...held.value, session: null, credential: null, pending: null, disconnecting: false}, held.observed)
    this.#phase = 'signed-out'; this.#quotas = []; this.#message = 'Disconnected. Your local machine, history and account allowances are retained.'
  }
  async read(signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted()
    const identity = (await this.#identity()).value
    let phase = this.#phase, message = this.#message, credential: Key | null = null
    try {
      const held = await this.#load(); credential = held?.value.credential ?? null
      // Observe the operation after asynchronous custody reads so a completed
      // browser attempt cannot appear idle while still showing its old link.
      phase = this.#phase; message = this.#message
      if (!this.#busy && (!held || !held.value.session)) {
        phase = 'signed-out'
        message = !held && identity.subject ? 'Local credentials are missing. Remote sessions may remain active; inspect your browser account or sign in again.' : 'Sign in to connect this local machine.'
      }
      if (!this.#busy && held?.value.disconnecting) phase = 'disconnecting'
      if (!this.#busy && held?.value.pending && phase !== 'expired') phase = 'pending'
    } catch {phase = 'unavailable'; message = 'Credential custody is unavailable. Restore or inspect the saved reference in Secrets.'}
    const models = (await this.#readModels(identity)).value
    return {contract: 'berry-cloud-account-v1', origin: this.#origin, secret: this.#secret, machineId: this.#host.access!.machineId,
      phase, message, busy: this.#busy, email: identity.email, accountId: identity.accountId, enrollmentId: identity.enrollmentId,
      expiresAt: credential?.expiresAt ?? null, revision: credential?.revision ?? null, verifiedAt: this.#verifiedAt,
      models: {observedAt: models.observedAt, available: models.active.length, applied: this.#models?.active.length ?? 0,
        reopenRequired: encode(models.active) !== encode(this.#models?.active ?? [])},
      quotas: phase === 'connected' ? this.#quotas : [], browserURL: phase === 'signing-in' ? this.#login?.url ?? null : null}
  }
  async send(input: Json, signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted(); this.#stop.signal.throwIfAborted()
    if (!isObject(input) || typeof input.action !== 'string') throw new ConnectionRefusal('Select a Cloud connection action')
    if (input.action === 'cancel' && hasKeys(input, ['action'])) {this.#login?.close(); await this.#work; return this.read(signal)}
    if (this.#busy) throw new ConnectionRefusal('Wait for the current connection action or cancel browser sign-in')
    if (input.action === 'begin') {
      if (!hasKeys(input, ['action', 'store', 'identity', 'revision']) || typeof input.store !== 'string' || typeof input.identity !== 'string' || typeof input.revision !== 'string') throw new ConnectionRefusal('Select the observed secret store before signing in')
    } else if (!['resume', 'refresh', 'models', 'rotate', 'disconnect'].includes(input.action) || !hasKeys(input, ['action'])) throw new ConnectionRefusal('Unsupported Cloud connection action')
    this.#busy = true
    try {
      if (input.action === 'begin') await this.#begin({store: input.store as string, identity: input.identity as string, revision: input.revision as string})
      else if (input.action === 'disconnect') await this.#disconnect()
      else if (input.action === 'refresh') await this.#refresh()
      else if (input.action === 'models') await this.#refreshModels()
      else await this.#resume(input.action === 'rotate')
    } catch (error) {this.#phase = error instanceof CloudFailure && error.status === 401 ? 'expired' : 'pending'; this.#message = error instanceof CloudFailure || error instanceof ConnectionRefusal ? error.message : 'Connection could not be confirmed. Inspect Secrets and resume the retained operation.'}
    finally {if (!this.#login) this.#busy = false}
    return this.read(signal)
  }
  async *subscribe(signal: AbortSignal) {while (!signal.aborted) {yield await this.read(signal); await this.#host.clock.wait(1000, signal)}}
  override async close() {this.#stop.abort(); this.#login?.close(); await this.#work}
}
