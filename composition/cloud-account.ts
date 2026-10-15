import {describeModels} from './models.ts'
import type {StateCondition} from '../machine/history/state.ts'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {GatewayClient, readModelProfile, type MediaProfile, type ModelProfile} from '@berry/cloud-client/gateway'
import {NativeLogin} from '@berry/cloud-client'
import {cloudServers, defaultCloud} from '../server/account.ts'
import {readMachine, readMachinePage, readHosting, readHostedMachine, readHostedAccount, readHostedConnection} from '@berry/cloud-client/machines'
import type {HostedAccount, HostedMachine, HostingOffer, Machine as CloudMachine} from '@berry/cloud-client/machines'
import {readMailDirectory, readMailbox, readMailboxAccess, readMailActivity, type MailActivity, type MailDirectory} from '@berry/cloud-client/mailboxes'
import type {CredentialStoreSelection, ManagedCredential, ManagedCredentials, SecretsSnapshot} from '../machine/secrets.ts'
import {address, encode, type Json} from '../machine/memory/value.ts'
import {readModelInventory, type ModelInventory, type ModelProvider} from '../machine/models/provider.ts'
import type {ModelDescriptor, GenerationDescriptor, MediaGenerationDescriptor, SessionDescriptor} from '../machine/models/descriptor.ts'
import {mediaInput} from '../machine/models/media.ts'
import type {Clock} from '../machine/control/clock.ts'
import {CloudGeneration} from '../adapters/models/cloud.ts'
import {CloudClassification} from '../adapters/models/cloud-classification.ts'
import {CloudMedia} from '../adapters/models/cloud-media.ts'
import {CloudGeminiLiveResource, cloudSessionDescriptor} from '../components/gemini-live/cloud.ts'
import type {HostChannel} from '../server/channel.ts'
import type {ComponentState, ComponentContent} from '../components/contracts.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {errorDiagnostic} from '../utils/error.ts'
import {transportError} from '../adapters/models/transport.ts'
import type {Machine} from '../machine/machine.ts'
import type {Secrets} from '../machine/secrets.ts'
import type {ComponentManager} from '../machine/components.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import type {State, StateWrite} from '../machine/history/state.ts'

/** Account affinity survives a machine reset; custody remains with Secrets. */
export async function retainCloudAccount(state: State): Promise<readonly Omit<StateWrite, 'version'>[]> {
  const namespace = 'machine.cloud-account', entries = new Map<string, Omit<StateWrite, 'version'>>()
  const keep = async (namespace: string, key: string) => {
    const {value} = await state.get(namespace, key)
    entries.set(encode([namespace, key]), {namespace, key, value})
    return value
  }
  const collection = async (scope: string) => {
    let after = ''
    for (;;) {
      const keys = state.keys(scope, '', after, 256)
      for (const key of keys) await keep(scope, key)
      if (keys.length < 256) break
      after = keys.at(-1)!
    }
  }
  const selected = await state.get(namespace, 'configuration')
  if (selected.value === null) return []
  await collection(namespace)
  const configurations = [...entries.values()].filter(entry => entry.key === 'configuration' || entry.key.startsWith('server:'))
  for (const entry of configurations) {
    const {value} = entry
    if (value === null) continue
    if (!isObject(value) || typeof value.namespace !== 'string' || typeof value.secret !== 'string') throw new Error('Saved account configuration is invalid; reset was not started')
    if (value.predecessor !== null) {
      if (!isObject(value.predecessor) || typeof value.predecessor.id !== 'string'
        || (await state.get('machine.components', value.predecessor.id)).value !== null) throw new Error('Finish the saved account migration before resetting this machine')
      entries.set(encode([entry.namespace, entry.key]), {...entry, value: {...value, predecessor: null}})
    }
    await collection(value.namespace)
    const {value: reference} = await state.get('machine.secret-references', value.secret)
    if (reference === null) continue
    await keep('machine.secret-references', value.secret)
    if (!isObject(reference) || typeof reference.store !== 'string') throw new Error('Account custody reference is invalid; reset was not started')
    const selection = await keep('machine.components', reference.store)
    entries.set(encode(['machine.configuration', 'components']), {namespace: 'machine.configuration', key: 'components', value: false})
    // Berry Vault owns its complete custody outside History and workspace.
    // A different implementation needs its own retention contract before reset
    // may discard State on which it could depend. Never silently substitute it.
    if (selection !== null && (!isObject(selection) || !isObject(selection.package)
      || selection.package.id !== 'vault')) throw new Error('This account uses a secret store whose reset retention is not supported; no data was erased')
  }
  return [...entries.values()]
}

export type CloudAccountHost = Readonly<{clock: Clock; machineId: string; state: ComponentState; content?: ComponentContent;
  credentials: ManagedCredentials; stores(): Promise<SecretsSnapshot>; permissions?: MachinePermissions; namespace?: string;
  modelsAvailable?(): void;
  initializeModels?(profiles: readonly ModelProfile[], connection: string, conditions: readonly StateCondition[]): Promise<void>;
  server?: {read(): Promise<{version: number; origin: string}>; select(origin: string, version: number, signal: AbortSignal): Promise<void>}}>
// Media has one stable connection per operation (berry-cloud-image,
// berry-cloud-video), so agents can name it; text profiles stay revision-scoped.
function connectionOf(id: string, profile: ModelProfile): string {
  return id + '-' + (profile.profile === 'berry-cloud-media-v1' ? profile.operation === 'image-generation' ? 'image' : 'video' : profile.revision.slice(7))
}
// The first currently offered profile of each media operation holds its connection.
function offered(profiles: readonly ModelProfile[], active: readonly string[]): ModelProfile[] {
  const held = new Set<string>()
  return profiles.filter(profile => {
    if (profile.profile !== 'berry-cloud-media-v1') return true
    if (!active.includes(profile.revision) || held.has(profile.operation)) return false
    held.add(profile.operation); return true
  }).sort((a, b) => a.profile === 'berry-cloud-media-v1' && b.profile === 'berry-cloud-media-v1' ? active.indexOf(a.revision) - active.indexOf(b.revision) : 0)
}

export type CloudAccountConfiguration = Readonly<{id: string; origin: string; secret: string; hosted?: HostedAccount}>

function accountOrigin(value: unknown): string {
  if (typeof value !== 'string' || value.length > 256) throw new Error('Enter a Cloud server origin')
  const url = new URL(value)
  if (url.origin !== value || url.username || url.password || url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))
    throw new Error('Use an HTTPS origin, or http://127.0.0.1 with a port for local development. Paths, queries and credentials are not allowed.')
  return url.origin
}

export async function openCloudAccount(machine: Machine, secrets: Secrets, manager: ComponentManager, clock: Clock,
  permissions = new MachinePermissions(machine.state!), projection?: HostedAccount, modelsAvailable?: () => void, initializeModels?: CloudAccountHost['initializeModels']): Promise<CloudAccount> {
  const state = machine.state!, namespace = 'machine.cloud-account'
  let selected = await state.get(namespace, 'configuration')
  const retained = await state.get(namespace, 'hosted')
  const hosted = projection === undefined ? undefined : readHostedAccount(projection)
  if (retained.value !== null && (!hosted || encode(retained.value) !== encode(hosted))) throw new Error('Restore the original hosted account projection before opening this machine')
  if (hosted && retained.value === null) {
    if (selected.value !== null || state.version(namespace) !== 0
      || (await manager.list()).some(record => record.selection?.package.id === 'berry-cloud')) throw new Error('Hosted affinity cannot adopt an existing account configuration')
    await state.setBatch([
      {namespace, key: 'hosted', version: retained.version, value: hosted},
      {namespace, key: 'configuration', version: selected.version, value: {id: 'berry-cloud', origin: hosted.origin,
        secret: 'BERRY_CLOUD', namespace, predecessor: null}},
    ], undefined, [{namespace, version: 0}])
    selected = await state.get(namespace, 'configuration')
  }
  if (selected.value === null) {
    const candidates = (await manager.list()).filter(record => record.selection?.package.id === 'berry-cloud')
    if (candidates.length > 1) throw new Error('Multiple saved Cloud connections need an explicit migration selection; all original credentials and model identities are retained')
    const prior = candidates[0], configuration = prior?.selection?.configuration
    if (prior?.selection?.enabled === false) throw new Error('The saved Cloud selection is disabled. Enable or remove that selection before migrating; its credentials and model identities were retained')
    if (configuration !== undefined && !isObject(configuration)) throw new Error('Invalid retained Cloud configuration')
    const config = {id: prior?.id ?? 'berry-cloud', origin: configuration?.origin ?? defaultCloud.origin,
      secret: configuration?.secret ?? 'BERRY_CLOUD', namespace: prior ? 'component:' + address([prior.id, 'account']).slice(7) : namespace,
      predecessor: prior ? {id: prior.id, version: prior.version} : null}
    selected = await state.set(namespace, 'configuration', selected.version, config, undefined,
      prior ? [{namespace: 'machine.components', key: prior.id, version: prior.version}] : [{namespace: 'machine.components', version: state.version('machine.components')}])
  }
  const config = selected.value
  if (!isObject(config) || !hasKeys(config, ['id', 'origin', 'secret', 'namespace', 'predecessor'])
    || typeof config.id !== 'string' || typeof config.origin !== 'string' || typeof config.secret !== 'string' || typeof config.namespace !== 'string') throw new Error('Invalid retained account configuration')
  if (hosted && (config.origin !== hosted.origin || config.namespace !== namespace || config.predecessor !== null)) throw new Error('Hosted account configuration differs from its retained projection')
  const scope = config.namespace
  const account = new CloudAccount({clock, machineId: machine.id, permissions, namespace: scope,
    ...(modelsAvailable ? {modelsAvailable} : {}), ...(initializeModels ? {initializeModels} : {}), credentials: secrets.manage('Berry Account', [{name: config.secret, destination: `cloud:${config.id}`}]),
    server: {
      async read() {
        const current = await state.get(namespace, 'configuration')
        if (!isObject(current.value) || typeof current.value.origin !== 'string') throw new Error('Account configuration is unavailable')
        return {version: current.version, origin: current.value.origin}
      },
      async select(origin, version, signal) {
        accountOrigin(origin)
        if (hosted && origin !== hosted.origin) throw new Error('A hosted machine remains with its assigned Cloud account origin')
        const current = await state.get(namespace, 'configuration')
        if (version !== current.version || encode(current.value) !== encode(config)) throw new Error('The Cloud server selection changed. Read it again before selecting a server.')
        if (origin === config.origin) return
        const previousKey = 'server:' + address(config.origin).slice(7), nextKey = 'server:' + address(origin).slice(7)
        const previous = await state.get(namespace, previousKey), next = await state.get(namespace, nextKey)
        const suffix = address(origin).slice(7)
        const selection = next.value ?? {id: 'berry-cloud-' + suffix, origin, secret: 'BERRY_CLOUD_' + suffix,
          namespace: namespace + ':' + suffix, predecessor: null}
        if (!isObject(selection) || selection.origin !== origin) throw new Error('The saved server connection does not match its origin')
        await state.setBatch([
          {namespace, key: previousKey, version: previous.version, value: {...config, predecessor: null}},
          {namespace, key: 'configuration', version, value: selection},
        ], signal, [{namespace, key: nextKey, version: next.version}])
      },
    },
    content: {admit: machine.admit.bind(machine), retain: machine.retain.bind(machine), export: machine.export.bind(machine), value: machine.value.bind(machine)},
    stores: () => secrets.snapshot(), state: {get: (_collection, key) => state.get(scope, key),
      set: (_collection, key, version, value, signal) => state.set(scope, key, version, value, signal),
      keys: (_collection, filter, after, limit) => state.keys(scope, filter, after, limit)}}, {id: config.id, origin: config.origin, secret: config.secret, ...(hosted ? {hosted} : {})})
  await account.start()
  if (config.predecessor !== null) {
    const prior = config.predecessor
    if (!isObject(prior) || typeof prior.id !== 'string' || typeof prior.version !== 'number') throw new Error('Invalid account migration receipt')
    const record = await manager.read(prior.id)
    if (record.selection) {
      if (record.version !== prior.version || record.selection.package.id !== 'berry-cloud') throw new Error('Cloud selection changed during migration; the original account was retained')
      await manager.select(prior.id, prior.version, null, undefined, [{namespace, key: 'configuration', version: selected.version}])
    }
  }
  return account
}

type Identity = {id: string; origin: string; machineId: string; enrollmentId: string; subject: string | null; accountId: string | null; email: string | null}
type Key = {secret: string; expiresAt: string; revision: string}
type Proposal = {secret: string; expiresAt: string; expectedRevision: string | null}
type Credentials = {connection: string; session: string | null; credential: Key | null; pending: Proposal | null; disconnecting: boolean}
type Models = {connection: string; accountId: string | null; enrollmentId: string; observedAt: string | null; profiles: readonly ModelProfile[]; active: readonly string[]}
class ConnectionRefusal extends Error {}
class CloudFailure extends Error {
  readonly status: number
  readonly confirmedRefusal: boolean
  readonly sessionExpired: boolean
  constructor(status: number, detail?: string, authority: 'session' | 'machine' = 'session') {
    const sessionExpired = status === 401 && authority === 'session'
    super(sessionExpired ? 'Sign in again to restore account access.' : status === 401
      ? 'Your account is signed in. Reconnect this machine to restore its Cloud access.'
      : detail ?? 'Cloud did not confirm the request. The saved operation is retained; resume it when access returns.')
    this.status = status; this.confirmedRefusal = detail !== undefined; this.sessionExpired = sessionExpired
  }
}
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
const key = (value: unknown) => isObject(value) && typeof value.secret === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value.secret)
  && typeof value.expiresAt === 'string' && Number.isFinite(Date.parse(value.expiresAt))
async function responseBody(response: Response, maximum = 262144): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new CloudFailure(0)
  const chunks: Uint8Array[] = []; let size = 0
  try {
    for (;;) {const next = await reader.read(); if (next.done) break; size += next.value.length; if (size > maximum) {await reader.cancel(); throw new CloudFailure(0)} chunks.push(next.value)}
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {throw new CloudFailure(0)} finally {reader.releaseLock()}
}

/** Built-in account access. State owns affinity; Secrets owns all credentials. */
export class CloudAccount implements HostChannel, ModelProvider {
  readonly id: string
  readonly #host: CloudAccountHost
  readonly #origin: string
  readonly #secret: string
  readonly #destination: string
  readonly #hosted: HostedAccount | undefined
  readonly #stop = new AbortController()
  #busy = false
  #nativeLogin: NativeLogin | undefined
  #phase = 'saved'
  #message = 'Refresh to verify the saved connection with Cloud.'
  #connectionFailure: Json = null
  #feedback: 'info' | 'success' | 'error' = 'info'
  #quotas: Json = []
  #verifiedAt: string | null = null
  #profile: Json = null
  #catalog: Json = null
  #billing: Json = null
  #periods: Json = []
  #mail: {directory: MailDirectory; machines: {id: string; kind: 'local' | 'hosted'}[]; thisMachineId: string; activity?: MailActivity} | null = null
  #hosting: {profile: HostingOffer | null; machines: readonly CloudMachine[]; next: string | null; selected: HostedMachine | null} | null = null
  #hostingFresh = false
  #hostingMessage = ''
  #mailFresh = false
  #mailMessage = ''
  #inventory: ModelInventory = readModelInventory({models: [], preference: []})
  #models: Models | undefined
  #scope: Identity | undefined
  // A short-lived observation of the human session, never another credential
  // or durable login flag. Restart and custody changes require fresh evidence.
  #access: {version: string; until: number} | undefined
  #checking: Promise<void> | undefined
  #verifying: Promise<void> | undefined
  #checkAfter = 0
  #accessEpoch = 0
  #signIn: {state: string; verifier: string; until: number; observed: ManagedCredential | null; selected: CredentialStoreSelection} | undefined
  constructor(host: CloudAccountHost, config: CloudAccountConfiguration) {
    this.id = config.id
    if (!isObject(config) || !hasKeys(config, ['id', 'origin', 'secret'], ['hosted']) || typeof config.origin !== 'string' || typeof config.secret !== 'string'
      || !/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(config.secret)) throw new ConnectionRefusal('Configure the account origin and one secret reference')
    accountOrigin(config.origin)
    this.#hosted = config.hosted === undefined ? undefined : readHostedAccount(config.hosted)
    if (this.#hosted && this.#hosted.origin !== config.origin) throw new ConnectionRefusal('Hosted account origin differs from this connection')
    this.#host = host; this.#origin = config.origin; this.#secret = config.secret; this.#destination = `cloud:${this.id}`
  }
  get name() {return 'account'}
  get hostedAccount(): HostedAccount | undefined {return this.#hosted}
  async start(): Promise<void> {
    this.#scope = (await this.#identity()).value
    this.#models = (await this.#readModels(this.#scope)).value
    const media = (profile: MediaProfile): MediaGenerationDescriptor => {
      const settings = {type: 'object', properties: profile.settings.properties, additionalProperties: false} as MediaGenerationDescriptor['settings']
      return {connection: connectionOf(this.id, profile), version: profile.revision, provider: this.id, id: profile.model,
        operation: profile.operation, input_modalities: ['text', 'image'], output_modalities: [profile.operation === 'image-generation' ? 'image' : 'video'],
        interaction: 'request', settings, defaults: profile.defaults, input: mediaInput(profile.operation, settings),
        pricing: null, source: this.#origin + '/api/device/models', observed_at: this.#models!.observedAt!}
    }
    this.#inventory = readModelInventory({models: offered(this.#models.profiles, this.#models.active).map(profile => profile.profile === 'berry-cloud-gemini-live-v1'
      ? cloudSessionDescriptor(this.id, profile, this.#origin, this.#models!.observedAt!) : profile.profile === 'berry-cloud-media-v1' ? media(profile) : ({
      connection: connectionOf(this.id, profile), version: profile.revision, provider: this.id, id: profile.model,
      ...(profile.profile === 'berry-cloud-classification-v1' ? {
        operation: 'classification', input_modalities: ['text'], output_modalities: ['decisions'], interaction: 'request',
        context_length: profile.contextTokens, max_input_tokens: profile.inputTokens,
        settings: {type: 'object', properties: {}, additionalProperties: false}, defaults: {},
      } : {operation: 'generation', input_modalities: ['berry-cloud-responses-request-v1', 'berry-cloud-responses-stream-v1', 'berry-cloud-chat-request-v1', 'berry-cloud-chat-stream-v1'].includes(profile.profile) ? ['text', 'image'] : ['text'], output_modalities: ['text'],
      interaction: ['berry-cloud-responses-stream-v1', 'berry-cloud-chat-stream-v1'].includes(profile.profile) ? 'stream' : 'request',
      ...(['berry-cloud-responses-stream-v1', 'berry-cloud-chat-stream-v1'].includes(profile.profile) ? {port: {input: false, output: true, limits: {messages: 16384, bytes: 2097152, pending: 1}}} : {}),
      context_length: profile.contextTokens, max_output_tokens: profile.outputTokens, tools: profile.tools,
      tool_choice: profile.tools ? ['auto', 'none'] : [], structured_output: profile.structuredOutput,
      settings: {type: 'object', properties: {max_output_tokens: {type: 'integer', minimum: 1, maximum: profile.outputTokens},
        temperature: {type: 'number', minimum: 0, maximum: 2},
        ...(profile.reasoningEfforts ? {effort: {enum: profile.reasoningEfforts}} : {})}, required: ['max_output_tokens'], additionalProperties: false},
      defaults: {max_output_tokens: Math.min(4096, profile.outputTokens)}}), pricing: null,
      source: this.#origin + '/api/device/models', observed_at: this.#models!.observedAt!,
    })), preference: this.#models.active.filter(revision => this.#models!.profiles.find(profile => profile.revision === revision)?.profile !== 'berry-cloud-media-v1')
      .map(revision => `${this.id}-${revision.slice(7)}`)}, this.id)
  }
  describe() {return this.#inventory}
  async accountConnection() {
    const scope = (await this.#identity()).value
    if (!scope.accountId) return undefined
    return {identity: address({origin: this.#origin, connection: scope.id, accountId: scope.accountId, enrollmentId: scope.enrollmentId}),
      origin: this.#origin, accountId: scope.accountId, enrollmentId: scope.enrollmentId,
      credential: (signal: AbortSignal) => this.#device(scope, signal)}
  }
  connect(descriptor: GenerationDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): CloudGeneration
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): CloudGeneration | CloudClassification | CloudGeminiLiveResource | CloudMedia
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): CloudGeneration | CloudClassification | CloudGeminiLiveResource | CloudMedia {
    const original = this.#inventory.models.find(model => model.connection === descriptor.connection)
    if (!this.#scope || !this.#models || encode(original) !== encode(descriptor)
      || credential !== undefined) throw new ConnectionRefusal('Cloud models require the original saved profile and managed account custody')
    const profile = this.#models.profiles.find(profile => profile.revision === descriptor.version)!
    const scope = this.#scope
    const access = {identity: address({origin: this.#origin, connection: scope.id, enrollmentId: scope.enrollmentId,
      accountId: scope.accountId, profile: profile.revision}), authorize: async () => {await this.#device(scope, this.#stop.signal)}}
    const active = this.#models.active.includes(profile.revision) && Date.parse(profile.expiresAt) > this.#host.clock.now()
    if (profile.profile === 'berry-cloud-gemini-live-v1' && descriptor.interaction === 'session') {
      if (!this.#host.content?.retain) throw new ConnectionRefusal('Cloud Live requires the existing Content owner')
      return new CloudGeminiLiveResource(descriptor as SessionDescriptor, profile, {origin: this.#origin, enrollmentId: scope.enrollmentId,
        credential: signal => this.#device(scope, signal)}, clock, this.#host.content, access, active)
    }
    if (profile.profile === 'berry-cloud-media-v1' && (descriptor.operation === 'image-generation' || descriptor.operation === 'video-generation')) {
      return new CloudMedia(descriptor as MediaGenerationDescriptor, profile, this.#gateway(scope, send), this.#host.content?.retain, access, active)
    }
    if (profile.profile === 'berry-cloud-classification-v1' && descriptor.operation === 'classification') {
      return new CloudClassification(descriptor, profile, this.#gateway(scope, send), clock, access, active)
    }
    if (profile.profile !== 'berry-cloud-classification-v1' && profile.profile !== 'berry-cloud-gemini-live-v1' && profile.profile !== 'berry-cloud-media-v1' && descriptor.operation === 'generation') {
      return new CloudGeneration(descriptor as GenerationDescriptor, profile, this.#gateway(scope, send), access, active)
    }
    throw new ConnectionRefusal('Cloud operation does not match its retained profile')
  }
  async #readModels(identity: Identity): Promise<{value: Models; version: number}> {
    const found = await this.#host.state.get('account', 'models')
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
    await this.#assertServer()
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
    await this.#host.state.set('account', 'models', saved.version, {connection: identity.id, accountId: identity.accountId,
      enrollmentId: identity.enrollmentId, observedAt: observed.observedAt, profiles: [...profiles.values()], active: observed.models.map(profile => profile.revision)})
    this.#message = observed.models.length ? 'Cloud models saved. Reopen the machine to apply changed model availability; existing work keeps its original connections.'
      : 'No Cloud models are currently available for this account. Existing model requests retain their original recovery access.'
    // Finish the already-authorized initial setup when a usable model appears.
    // Other catalog offers must neither block those grants nor acquire authority.
    const selected = await this.#readModels(identity)
    if (this.#host.initializeModels) await this.#host.initializeModels(observed.models.filter(profile => observed.preference?.includes(profile.revision)
      || profile.profile === 'berry-cloud-media-v1'), this.id,
      [{namespace: this.#host.namespace!, key: 'models', version: selected.version}])
    const review = await this.#modelReview(identity)
    if (this.#host.modelsAvailable && !this.#inventory.models.length
      && review?.connections.some(id => review.permissions.permissions.includes(id))) this.#host.modelsAvailable()
  }
  async #modelReview(identity: Identity) {
    if (!this.#host.permissions || !this.#host.namespace) return undefined
    const saved = await this.#readModels(identity), permissions = await this.#host.permissions.read()
    const active = offered(saved.value.profiles, saved.value.active).filter(profile => saved.value.active.includes(profile.revision) && Date.parse(profile.expiresAt) > this.#host.clock.now())
    const connections = active.map(profile => connectionOf(this.id, profile))
    return {review: address({connection: identity.id, account: identity.accountId, modelsVersion: saved.version, permissionsVersion: permissions.version, connections}),
      modelsVersion: saved.version, permissions, connections, required: connections.some(id => !permissions.permissions.includes(id))}
  }
  async #applyModels(input: Record<string, Json>, signal: AbortSignal) {
    if (!hasKeys(input, ['action', 'review']) || typeof input.review !== 'string') throw new ConnectionRefusal('Apply the model selection shown in the current account view')
    const identity = await this.#identity()
    await this.#device(identity.value, signal)
    const current = await this.#modelReview(identity.value)
    if (!current || input.review !== current.review || !current.connections.length) throw new ConnectionRefusal('Available models or machine permissions changed. Review the current account view before applying models.')
    if (current.required) await this.#host.permissions!.select(current.permissions.version,
      [...new Set([...current.permissions.permissions, ...current.connections])], signal,
      [{namespace: this.#host.namespace!, key: 'models', version: current.modelsVersion},
        {namespace: this.#host.namespace!, key: 'identity', version: identity.version}])
    this.#message = 'Cloud model access is selected for new work. Reopen the machine to apply it; existing work retains its original permissions and connections.'
  }
  async #identity(): Promise<{value: Identity; version: number}> {
    const state = this.#host.state
    let found = await state.get('account', 'identity')
    if (found.value === null) found = await state.set('account', 'identity', found.version, {
      id: randomUUID(), origin: this.#origin, machineId: this.#hosted?.machineId ?? randomUUID(), enrollmentId: randomUUID(), subject: null, accountId: this.#hosted?.accountId ?? null, email: null,
    })
    const value = found.value
    if (!isObject(value) || !hasKeys(value, ['id', 'origin', 'machineId', 'enrollmentId', 'subject', 'accountId', 'email'])
      || !uuid(value.id) || !uuid(value.machineId) || !uuid(value.enrollmentId) || value.origin !== this.#origin
      || value.subject !== null && typeof value.subject !== 'string' || value.accountId !== null && !uuid(value.accountId)
      || value.email !== null && typeof value.email !== 'string') throw new ConnectionRefusal('This connection belongs to its original account origin. Restore the original account configuration.')
    if (this.#hosted && (value.accountId !== this.#hosted.accountId || value.machineId !== this.#hosted.machineId)) throw new ConnectionRefusal('Saved account identity differs from the original hosted machine')
    return {value: value as Identity, version: found.version}
  }
  async #load(): Promise<{observed: ManagedCredential; value: Credentials} | null> {
    const observed = await this.#host.credentials.read(this.#secret, this.#destination)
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
    if (observed) await this.#host.credentials.replace(this.#secret, this.#destination, observed, JSON.stringify(value))
    else {
      if (!selected) throw new ConnectionRefusal('Select the original credential store before signing in')
      await this.#host.credentials.create(this.#secret, this.#destination, selected, JSON.stringify(value))
    }
  }
  async #request(path: string, session: string, method = 'GET', input?: Json, expected?: ManagedCredential): Promise<unknown> {
    await this.#assertServer()
    let authority: 'session' | 'machine' = 'session'
    // Custody revocation is checked at every outbound use. Logout alone may
    // release a newly created, unsaved session after failed local custody.
    if (path !== '/api/auth/sign-out') {
      const held = await this.#load()
      if (!held || ![held.value.session, held.value.credential?.secret, held.value.pending?.secret].includes(session)) throw new ConnectionRefusal('Credential access changed. Inspect Secrets before resuming.')
      if (session !== held.value.session) authority = 'machine'
      if (expected && held.observed.version !== expected.version) throw new ConnectionRefusal('The saved operation changed before dispatch. Inspect Secrets before resuming.')
    }
    let response: Response
    try {response = await fetch(this.#origin + path, {method, redirect: 'error', signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(15000)]),
      headers: {origin: this.#origin, authorization: `Bearer ${session}`, ...(input === undefined ? {} : {'content-type': 'application/json'})}, ...(input === undefined ? {} : {body: JSON.stringify(input)})})}
    catch (error) {
      this.#connectionFailure = {at: this.#host.clock.now(), path: path.split('?')[0]!, method, stage: 'transport', status: null,
        cause: errorDiagnostic(transportError(error)) as unknown as Json}
      throw new CloudFailure(0)
    }
    if (!response.ok) {
      this.#connectionFailure = {at: this.#host.clock.now(), path: path.split('?')[0]!, method, stage: 'response', status: response.status}
      let detail: string | undefined
      if (path.startsWith('/api/mailboxes') || path.startsWith('/api/hosted-machines') || path === '/api/hosting') {
        try {
          const value = await responseBody(response, 4096)
          const statuses: Record<string, number> = {invalid: 400, absent: 404, conflict: 409, capacity: 429, state: 409}
          if (isObject(value) && isObject(value.error) && statuses[String(value.error.code)] === response.status
            && typeof value.error.message === 'string' && value.error.message.length <= 512 && !/[\u0000-\u001f]/.test(value.error.message)) detail = value.error.message
        } catch { /* An unreadable refusal does not establish the result of a saved mutation. */ }
      } else await response.body?.cancel()
      throw new CloudFailure(response.status, detail, authority)
    }
    try {return await responseBody(response, path.startsWith('/api/mailboxes') ? 524288 : 262144)}
    catch (error) {
      this.#connectionFailure = {at: this.#host.clock.now(), path: path.split('?')[0]!, method, stage: 'body', status: response.status}
      throw error
    }
  }

  async #machineAccess(input: Record<string, Json>, signal: AbortSignal): Promise<Json> {
    if (!hasKeys(input, ['action', 'id']) || !uuid(input.id)) throw new ConnectionRefusal('Select the original hosted machine')
    await this.#assertServer()
    const held = await this.#load(), identity = (await this.#identity()).value
    if (!held?.value.session || held.value.disconnecting || !identity.accountId) throw new ConnectionRefusal('Sign in before opening a hosted machine')
    if (this.#hosted && input.id !== this.#hosted.machineId) throw new ConnectionRefusal('This hosted connection can issue access only to its own machine')
    const result = readHostedConnection(await this.#request(`/api/hosted-machines/${input.id}/access`, held.value.session, 'POST', {}, held.observed),
      {origin: this.#origin, accountId: identity.accountId, machineId: input.id})
    signal.throwIfAborted(); this.#stop.signal.throwIfAborted()
    const current = await this.#load()
    if (current?.observed.version !== held.observed.version || current?.value.disconnecting) throw new ConnectionRefusal('Account custody changed before opening the machine')
    return result
  }

  async #refreshHosting(after: string | null = null, selected = this.#hosting?.selected?.id): Promise<void> {
    this.#hostingFresh = false
    const held = await this.#load(), identity = (await this.#identity()).value
    if (!held?.value.session || held.value.disconnecting || !identity.accountId) throw new ConnectionRefusal('Sign in before managing machines')
    const profile = readHosting(await this.#request('/api/hosting', held.value.session, 'GET', undefined, held.observed))
    const machines = readMachinePage(await this.#request('/api/machines' + (after ? '?after=' + after : ''), held.value.session, 'GET', undefined, held.observed), identity.accountId, after)
    const detail = selected ? readHostedMachine(await this.#request(`/api/hosted-machines/${selected}`, held.value.session, 'GET', undefined, held.observed), identity.accountId, selected) : null
    this.#hosting = {profile, machines, next: machines.length === 50 ? machines.at(-1)!.id : null, selected: detail}
    this.#hostingFresh = true
  }
  #hostingRequest(input: Record<string, Json>): void {
    if (input.action === 'machines-create' && hasKeys(input, ['action', 'id', 'profileRevision']) && uuid(input.id)
      && typeof input.profileRevision === 'string' && /^sha256:[a-f0-9]{64}$/.test(input.profileRevision)) return
    if (input.action === 'machines-desire' && hasKeys(input, ['action', 'id', 'expectedRevision', 'desired']) && uuid(input.id)
      && typeof input.expectedRevision === 'string' && /^[1-9][0-9]{0,18}$/.test(input.expectedRevision)
      && ['running', 'stopped'].includes(String(input.desired))) return
    throw new ConnectionRefusal('Select the current hosting profile or the current machine revision')
  }
  async #hostingAction(input: Record<string, Json>): Promise<void> {
    const held = await this.#load(), identity = (await this.#identity()).value
    if (!held?.value.session || held.value.disconnecting || !identity.accountId) throw new ConnectionRefusal('Sign in before managing machines')
    if (input.action === 'machines-refresh') {
      if (!hasKeys(input, ['action'], ['after', 'id']) || input.after !== undefined && !uuid(input.after)
        || input.id !== undefined && !uuid(input.id)) throw new ConnectionRefusal('Select a valid machine or inventory page')
      await this.#refreshHosting(input.after as string | undefined ?? null, input.id as string | undefined)
      this.#hostingMessage = 'Machine inventory refreshed.'; return
    }
    let saved = await this.#host.state.get('account', 'hosting-request')
    if (input.action === 'machines-dismiss') {
      if (!hasKeys(input, ['action', 'requestId']) || !isObject(saved.value) || saved.value.requestId !== input.requestId
        || saved.value.accountId !== identity.accountId) throw new ConnectionRefusal('Inspect the original saved machine request first')
      await this.#host.state.set('account', 'hosting-request', saved.version, null)
      this.#hostingMessage = 'Saved request forgotten. This did not cancel or stop a machine. Refresh the inventory before creating another.'; return
    }
    if (input.action === 'machines-resume') {
      if (!hasKeys(input, ['action'])) throw new ConnectionRefusal('Resume the original saved machine request')
    } else {
      this.#hostingRequest(input)
      if (saved.value !== null) throw new ConnectionRefusal('Inspect or resume the saved machine request before starting another')
      saved = await this.#host.state.set('account', 'hosting-request', saved.version, {requestId: randomUUID(), accountId: identity.accountId, input})
    }
    const proposal = saved.value
    if (!isObject(proposal) || proposal.accountId !== identity.accountId || !isObject(proposal.input)) throw new ConnectionRefusal('Saved machine request belongs to a different account or is unavailable')
    const request = proposal.input as Record<string, Json>
    this.#hostingRequest(request)
    const create = request.action === 'machines-create', id = request.id as string
    this.#hostingFresh = false
    try {
      const result = readMachine(await this.#request(create ? '/api/hosted-machines' : `/api/hosted-machines/${id}/desired`, held.value.session,
        create ? 'POST' : 'PUT', create ? {id, profileRevision: request.profileRevision!}
          : {expectedRevision: request.expectedRevision!, desired: request.desired!}, held.observed), identity.accountId, id)
      if (result.kind !== 'hosted' || !create && (result.desired !== request.desired || BigInt(result.revision) !== BigInt(String(request.expectedRevision)) + 1n)) throw new CloudFailure(0)
    } catch (error) {
      if (input.action !== 'machines-resume' && error instanceof CloudFailure && error.confirmedRefusal && [400, 404, 409, 429].includes(error.status)) {
        await this.#host.state.set('account', 'hosting-request', saved.version, null)
      }
      throw error
    }
    await this.#host.state.set('account', 'hosting-request', saved.version, null)
    this.#hostingMessage = 'Machine request accepted. Process status is observed separately.'
    try {await this.#refreshHosting(null, id)}
    catch {this.#hostingMessage = 'Machine request accepted; current process status could not be read. Refresh machines.'}
  }
  async #refreshMail(): Promise<void> {
    this.#mailFresh = false
    const held = await this.#load(), identity = (await this.#identity()).value
    if (!held?.value.session || held.value.disconnecting || !identity.accountId) throw new ConnectionRefusal('Sign in before managing email')
    await this.#checkSession(held, true)
    const directory = readMailDirectory(await this.#request('/api/mailboxes', held.value.session), identity.accountId)
    const machines: {id: string; kind: 'local' | 'hosted'}[] = []
    let after: string | undefined
    for (let page = 0; page < 3; page++) {
      const values = await this.#request('/api/machines' + (after ? '?after=' + after : ''), held.value.session)
      if (!Array.isArray(values) || values.length > 50) throw new ConnectionRefusal('Cloud returned an invalid machine list; refresh email settings')
      for (const value of values) {
        if (!isObject(value) || !uuid(value.id) || value.accountId !== identity.accountId || !['local', 'hosted'].includes(String(value.kind))
          || machines.some(machine => machine.id === value.id) || machines.length >= 100) throw new ConnectionRefusal('Cloud machine ownership could not be confirmed')
        machines.push({id: value.id, kind: value.kind as 'local' | 'hosted'})
      }
      if (values.length < 50) break
      after = machines.at(-1)!.id
    }
    if (directory.access.some(permission => !machines.some(machine => machine.id === permission.machineId))) {
      throw new ConnectionRefusal('The account machine list changed while loading email access; refresh it')
    }
    this.#mail = {directory, machines, thisMachineId: identity.machineId}
    this.#mailFresh = true; this.#mailMessage = ''
  }

  async #mailAction(input: Record<string, Json>): Promise<void> {
    if (input.action === 'mail-refresh') {
      if (!hasKeys(input, ['action'])) throw new ConnectionRefusal('Refresh email without mutation fields')
      await this.#refreshMail(); return
    }
    const held = await this.#load(), identity = (await this.#identity()).value
    if (!held?.value.session || held.value.disconnecting || !identity.accountId) throw new ConnectionRefusal('Sign in before managing email')
    await this.#checkSession(held, true)
    if (input.action === 'mail-activity') {
      if (!hasKeys(input, ['action', 'id']) || !uuid(input.id) || !this.#mail?.directory.mailboxes.some(box => box.id === input.id)) throw new ConnectionRefusal('Select an observed mailbox before inspecting delivery')
      const activity = readMailActivity(await this.#request(`/api/mailboxes/${input.id}/activity`, held.value.session), input.id)
      this.#mail = {...this.#mail, activity}; return
    }
    let saved = await this.#host.state.get('account', 'mail-request')
    if (input.action === 'mail-resume' || input.action === 'mail-dismiss') {
      if (!hasKeys(input, ['action', 'requestId']) || !isObject(saved.value) || saved.value.requestId !== input.requestId) {
        throw new ConnectionRefusal('The saved email request changed; refresh and inspect it')
      }
      if (input.action === 'mail-dismiss') {
        await this.#host.state.set('account', 'mail-request', saved.version, null)
        this.#mailFresh = false; this.#mailMessage = 'Saved request dismissed. This does not undo a change already accepted by Cloud. Refresh email before making another change.'
        return
      }
    } else {
      this.#validateMailRequest(input)
      if (saved.value !== null) throw new ConnectionRefusal('Resume or dismiss the saved email request before making another change')
      saved = await this.#host.state.set('account', 'mail-request', saved.version, {requestId: randomUUID(), accountId: identity.accountId, input})
    }
    const proposal = saved.value
    if (!isObject(proposal) || !uuid(proposal.requestId) || proposal.accountId !== identity.accountId || !isObject(proposal.input)) {
      throw new ConnectionRefusal('The saved email request does not match this account')
    }
    const request = proposal.input
    this.#validateMailRequest(request)
    let path: string, body: Json, method = 'POST'
    if (request.action === 'mail-default' && hasKeys(request, ['action'])) {path = '/api/mailboxes/default'; body = {}}
    else if (request.action === 'mail-create' && hasKeys(request, ['action', 'id']) && uuid(request.id)) {path = '/api/mailboxes'; body = {id: request.id}}
    else if (request.action === 'mail-rename' && uuid(request.id) && hasKeys(request, ['action', 'id', 'expectedRevision', 'handle'])) {
      path = `/api/mailboxes/${request.id}/name`; body = {expectedRevision: request.expectedRevision!, handle: request.handle!}
    } else if (request.action === 'mail-access' && uuid(request.id) && uuid(request.machineId) && hasKeys(request, ['action', 'id', 'machineId', 'expectedRevision', 'mode'])) {
      path = `/api/mailboxes/${request.id}/access/${request.machineId}`; method = 'PUT'; body = {expectedRevision: request.expectedRevision!, mode: request.mode!}
    } else throw new ConnectionRefusal('The saved email request is invalid; inspect it before dismissing')
    this.#mailFresh = false
    try {
      const result = await this.#request(path, held.value.session, method, body, held.observed)
      if (request.action === 'mail-access') {
        const permission = readMailboxAccess(result)
        if (permission.mailboxId !== request.id || permission.machineId !== request.machineId || permission.mode !== request.mode) throw new CloudFailure(0)
      } else {
        const box = readMailbox(result, identity.accountId)
        if (request.action === 'mail-default' ? !box.isDefault : box.id !== request.id || request.action === 'mail-rename' && box.handle !== request.handle) throw new CloudFailure(0)
      }
    } catch (error) {
      if (input.action !== 'mail-resume' && error instanceof CloudFailure && error.confirmedRefusal && [400, 404, 409, 429].includes(error.status)) {
        await this.#host.state.set('account', 'mail-request', saved.version, null)
      }
      throw error
    }
    await this.#host.state.set('account', 'mail-request', saved.version, null)
    try {await this.#refreshMail(); this.#mailMessage = 'Email settings saved.'}
    catch {this.#mailMessage = 'The change was confirmed, but the latest email settings could not be loaded. Refresh email.'}
  }
  #validateMailRequest(input: Record<string, Json>): void {
    const fields: Record<string, string[]> = {'mail-default': ['action'], 'mail-create': ['action', 'id'],
      'mail-rename': ['action', 'id', 'expectedRevision', 'handle'], 'mail-access': ['action', 'id', 'machineId', 'expectedRevision', 'mode']}
    const expected = fields[String(input.action)]
    if (!expected || !hasKeys(input, expected) || input.action !== 'mail-default' && !uuid(input.id)
      || ['mail-rename', 'mail-access'].includes(String(input.action)) && (typeof input.expectedRevision !== 'string'
        || !/^(0|[1-9][0-9]{0,18})$/.test(input.expectedRevision) || BigInt(input.expectedRevision) > 9223372036854775807n)
      || input.action === 'mail-rename' && (input.expectedRevision === '0' || typeof input.handle !== 'string' || !/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(input.handle))
      || input.action === 'mail-access' && (!uuid(input.machineId) || !['none', 'read', 'send', 'read-send'].includes(String(input.mode)))) {
      throw new ConnectionRefusal('Use a mailbox name of 3–32 lowercase letters, digits or internal hyphens, and the latest observed permission or address revision.')
    }
  }
  async #checkSession(held: {observed: ManagedCredential; value: Credentials}, force = false): Promise<void> {
    if (!held.value.session || held.value.disconnecting) {this.#access = undefined; return}
    if (this.#checking) return this.#checking
    const now = this.#host.clock.now()
    if (!force && this.#phase !== 'unavailable' && this.#access?.version === held.observed.version && this.#access.until > now + 15000) return
    const epoch = this.#accessEpoch, phase = this.#phase, message = this.#message
    const checking = (async () => {
      const identity = (await this.#identity()).value
      const session = await this.#request('/api/auth/get-session?disableRefresh=true&disableCookieCache=true', held.value.session!, 'GET', undefined, held.observed)
      if (!isObject(session) || !isObject(session.user) || session.user.id !== identity.subject || session.user.emailVerified !== true
        || !isObject(session.session) || typeof session.session.expiresAt !== 'string'
        || !Number.isFinite(Date.parse(session.session.expiresAt)) || Date.parse(session.session.expiresAt) <= this.#host.clock.now()) throw new CloudFailure(401)
      const current = await this.#load()
      if (epoch !== this.#accessEpoch || current?.observed.version !== held.observed.version || current.value.disconnecting) return
      this.#access = {version: held.observed.version, until: Math.min(Date.parse(session.session.expiresAt), now + 60000)}
      this.#profile = {name: typeof session.user.name === 'string' ? session.user.name : '', email: identity.email}
    })()
    this.#checking = checking
    try {
      await checking
      // An account action that settled meanwhile keeps its own outcome.
      if (this.#access?.version === held.observed.version && this.#phase === 'unavailable' && phase === 'unavailable' && this.#message === message) {
        this.#phase = 'saved'; this.#message = 'Your session is verified. Refreshing account details.'
      }
    } catch (error) {
      // A transport failure cannot revoke or extend an already verified lease.
      // A refusal or changed custody invalidates it immediately.
      if (!(error instanceof CloudFailure) || error.status === 401 || error.status === 403) this.#access = undefined
      throw error
    } finally {if (this.#checking === checking) this.#checking = undefined; this.#checkAfter = this.#host.clock.now() + 10000}
  }
  async #credentialSelection(observed: ManagedCredential | null): Promise<CredentialStoreSelection> {
    if (observed) return {...observed.reference, revision: observed.revision}
    const stores = (await this.#host.stores()).stores.filter(store => store.available && store.writable)
    const store = stores.find(store => store.id === 'vault') ?? (stores.length === 1 ? stores[0] : undefined)
    if (!store) throw new ConnectionRefusal('Set up a writable credential store in Settings → Secrets before signing in')
    return {store: store.id, identity: store.identity, revision: store.revision}
  }
  async #hostedSignIn(input: Record<string, Json>, signal: AbortSignal): Promise<Json> {
    if (!this.#hosted) throw new ConnectionRefusal('Hosted sign-in requires the original host account projection')
    if (input.action === 'prepare-signin') {
      if (!hasKeys(input, ['action'])) throw new ConnectionRefusal('Sign-in preparation accepts no supplied proof key')
      this.#signIn = undefined
      const held = await this.#load()
      if (held?.value.disconnecting) throw new ConnectionRefusal('Finish the original sign-out before opening again')
      if (held?.value.session) {
        try {
          await this.#checkSession(held, true)
          if (this.#access) {
            await this.#resume()
            signal.throwIfAborted()
            return {...this.#hosted, contract: 'berry-hosted-signin-v1', status: 'ready', subject: (await this.#identity()).value.subject}
          }
        } catch (error) {if (!(error instanceof CloudFailure) || error.status !== 401) throw error}
      }
      const selected = await this.#credentialSelection(held?.observed ?? null)
      signal.throwIfAborted()
      const state = randomBytes(32).toString('base64url'), verifier = randomBytes(32).toString('base64url')
      this.#signIn = {state, verifier, until: this.#host.clock.now() + 120000, observed: held?.observed ?? null, selected}
      return {...this.#hosted, contract: 'berry-hosted-signin-v1', status: 'prepared', state, challenge: createHash('sha256').update(verifier).digest('base64url')}
    }
    const pending = this.#signIn
    if (!hasKeys(input, ['action', 'state', 'code']) || typeof input.code !== 'string' || !/^[A-Za-z0-9]{32}$/.test(input.code)
      || !pending || input.state !== pending.state || this.#host.clock.now() >= pending.until) throw new ConnectionRefusal('Start a fresh application sign-in')
    // One exchange only, even after an uncertain response or custody failure.
    // The verifier never enters a public observation, client or durable intent.
    this.#signIn = undefined
    const response = await fetch(this.#origin + '/api/auth/electron/token', {method: 'POST', redirect: 'error',
      signal: AbortSignal.any([signal, this.#stop.signal, AbortSignal.timeout(15000)]), headers: {'content-type': 'application/json'},
      body: JSON.stringify({token: input.code, state: pending.state, code_verifier: pending.verifier})})
    const token = response.headers.get('set-auth-token'), result = await responseBody(response, 65536)
    if (!response.ok || !token || !/^[^\s]{1,4096}$/.test(token) || !isObject(result) || !isObject(result.user)
      || typeof result.user.id !== 'string' || typeof result.user.email !== 'string' || result.user.emailVerified !== true)
      throw new ConnectionRefusal('Application sign-in was not confirmed. Start a fresh attempt; the previous code cannot be reused.')
    await this.#accept({token, subject: result.user.id, email: result.user.email}, pending.observed, pending.selected)
    if (this.#phase === 'connected') await this.#refreshModels()
    return this.read(signal)
  }
  async #authenticate(input: Record<string, Json>) {
    const action = input.action
    const paths: Record<string, string> = {signin: 'sign-in/email', signup: 'sign-up/email', verify: 'send-verification-email', reset: 'request-password-reset'}
    const path = paths[String(action)]
    if (!path || typeof input.email !== 'string' || input.email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) throw new ConnectionRefusal('Enter a valid email address.')
    const fields: Record<string, Json> = {email: input.email.trim()}
    if (action === 'signin' || action === 'signup') {
      if (typeof input.password !== 'string' || input.password.length < 12 || input.password.length > 128) throw new ConnectionRefusal('Use a password with 12–128 characters')
      fields.password = input.password
    }
    if (action === 'signup') {
      if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 128) throw new ConnectionRefusal('Enter your profile name')
      fields.name = input.name.trim()
    }
    if (action === 'signup' || action === 'verify') fields.callbackURL = this.#origin + '/account'
    if (action === 'reset') fields.redirectTo = this.#origin + '/reset-password'
    const held = await this.#load()
    if (held?.value.disconnecting) throw new ConnectionRefusal('Finish signing out before signing in')
    if (held?.value.session && action !== 'reset') {
      const session = await this.#request('/api/auth/get-session?disableRefresh=true&disableCookieCache=true', held.value.session)
      if (session !== null) throw new ConnectionRefusal('An account session is already saved. Resume it or sign out first.')
    }
    let selected: CredentialStoreSelection | undefined
    if (action === 'signin') {
      selected = await this.#credentialSelection(held?.observed ?? null)
    }
    const response = await fetch(this.#origin + '/api/auth/' + path, {method: 'POST', redirect: 'error',
      headers: {origin: this.#origin, 'content-type': 'application/json'}, body: JSON.stringify(fields),
      signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(15000)])})
    // Better Auth's signed header, never the unsigned token in its JSON body.
    const token = response.headers.get('set-auth-token')
    const result = await responseBody(response, 65536)
    if (!response.ok) throw new ConnectionRefusal(response.status === 403 ? 'Verify your email before signing in. You can resend the verification email.'
      : response.status === 429 ? 'Too many attempts. Wait before trying again.'
      : response.status === 401 ? 'The email or password is incorrect. Try again or reset your password.'
      : isObject(result) && ['USER_ALREADY_EXISTS', 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL'].includes(String(result.code)) ? 'An account already exists for this email. Sign in instead.'
      : 'Account request was declined. Check your details and try again.')
    if (action === 'signin') {
      if (!token || !/^[^\s]{1,4096}$/.test(token) || !isObject(result) || !isObject(result.user)
        || typeof result.user.id !== 'string' || typeof result.user.email !== 'string' || result.user.emailVerified !== true) throw new CloudFailure(0)
      await this.#accept({token, subject: result.user.id, email: result.user.email}, held?.observed ?? null, selected!)
      if (this.#phase === 'connected') await this.#refreshModels()
    } else {
      this.#phase = 'signed-out'
      this.#message = action === 'reset' ? 'If this account exists, a password reset email is on its way.' : 'Check your email for the verification link, then sign in here.'
    }
  }
  async #providers() {
    const response = await fetch(this.#origin + '/api/auth/providers', {redirect: 'error',
      signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(15000)])})
    const value = await responseBody(response, 4096)
    if (!response.ok || !isObject(value) || !Array.isArray(value.providers) || value.providers.length > 2 ||
      value.providers.some(provider => !['google', 'apple'].includes(String(provider))) ||
      value.applicationOrigin !== null && (typeof value.applicationOrigin !== 'string' || accountOrigin(value.applicationOrigin) !== value.applicationOrigin)) throw new CloudFailure(0)
    return value as {providers: string[]; applicationOrigin: string | null}
  }
  async #social(provider: Json | undefined): Promise<Json> {
    if (typeof provider !== 'string' || !['google', 'apple'].includes(provider)) throw new ConnectionRefusal('Select an available sign-in provider')
    const configuration = await this.#providers()
    if (!configuration.providers.includes(provider) || !configuration.applicationOrigin) throw new ConnectionRefusal('This sign-in provider is unavailable')
    const held = await this.#load()
    if (held?.value.disconnecting) throw new ConnectionRefusal('Finish signing out before signing in')
    if (held?.value.session && await this.#request('/api/auth/get-session?disableRefresh=true&disableCookieCache=true', held.value.session) !== null)
      throw new ConnectionRefusal('Resume the saved account or sign out before signing in')
    const selected = await this.#credentialSelection(held?.observed ?? null)
    const login = await NativeLogin.open(this.#origin)
    this.#nativeLogin = login
    const opening = new URL(login.url), url = new URL(opening.pathname + opening.search, configuration.applicationOrigin)
    url.searchParams.set('provider', provider)
    this.#message = 'Complete sign-in in your browser, then return to Berry.'; this.#feedback = 'info'
    void (async () => {
      try {
        const session = await login.authenticated
        // Ordinary account mutations cancel this exact attempt. Reads remain
        // available while the user completes provider interaction in a browser.
        while (this.#busy && this.#nativeLogin === login) await this.#host.clock.wait(50, this.#stop.signal)
        if (this.#nativeLogin !== login) return
        await this.#assertServer()
        this.#busy = true
        try {await this.#accept(session, held?.observed ?? null, selected); if (this.#phase === 'connected') await this.#refreshModels(); this.#feedback = 'success'}
        finally {this.#busy = false}
      } catch {
        if (this.#nativeLogin === login && !this.#stop.signal.aborted) {
          this.#feedback = 'error'; this.#message = 'Browser sign-in was not confirmed. Start a new attempt.'
        }
      } finally {if (this.#nativeLogin === login) this.#nativeLogin = undefined; login.close()}
    })()
    return {url: url.href}
  }
  async #accountAction(input: Record<string, Json>) {
    const held = await this.#load()
    if (!held?.value.session || held.value.disconnecting) throw new ConnectionRefusal('Sign in before changing your account')
    if (input.action === 'profile') {
      if (!hasKeys(input, ['action', 'name']) || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 128) throw new ConnectionRefusal('Enter a profile name with 1–128 characters')
      await this.#request('/api/auth/update-user', held.value.session, 'POST', {name: input.name.trim()})
    } else if (input.action === 'billing-refresh') {
      if (!hasKeys(input, ['action'])) throw new ConnectionRefusal('Refresh billing without additional fields')
      await this.#request('/api/billing/refresh', held.value.session, 'POST', {})
    } else if (input.action === 'subscription') {
      if (!hasKeys(input, input.change === 'plan' ? ['action', 'id', 'subscriptionId', 'expected', 'change', 'priceId'] : ['action', 'id', 'subscriptionId', 'expected', 'change']) ||
        !uuid(input.id) || typeof input.subscriptionId !== 'string' || typeof input.expected !== 'string' ||
        !['plan', 'cancel', 'keep'].includes(String(input.change)) || input.change === 'plan' && typeof input.priceId !== 'string') throw new ConnectionRefusal('Select an observed subscription action')
      const identity = (await this.#identity()).value, key = `subscription-change/${identity.accountId}`
      const previous = await this.#host.state.get('account', key)
      const proposal = {id: input.id, subscriptionId: input.subscriptionId, expected: input.expected, change: input.change!, ...(input.priceId ? {priceId: input.priceId} : {})}
      if (previous.value !== null && encode(previous.value) !== encode(proposal)) throw new ConnectionRefusal('Resume the original saved subscription request first')
      const saved = previous.value === null ? await this.#host.state.set('account', key, previous.version, proposal) : previous
      const {change, ...terms} = proposal
      try {await this.#request('/api/billing/changes', held.value.session, 'POST', {...terms, action: change})}
      catch (error) {
        if (error instanceof CloudFailure && error.status === 409) await this.#host.state.set('account', key, saved.version, null)
        throw error
      }
      await this.#host.state.set('account', key, saved.version, null)
    } else if (input.action === 'checkout') {
      if (!hasKeys(input, ['action', 'id', 'priceId']) || !uuid(input.id) || typeof input.priceId !== 'string' || !/^price_[A-Za-z0-9]{1,128}$/.test(input.priceId)) throw new ConnectionRefusal('Choose an available plan from the current catalog')
      const previous = await this.#host.state.get('account', 'purchase')
      const proposal = {id: input.id, priceId: input.priceId}
      if (previous.value !== null && encode(previous.value) !== encode(proposal)) throw new ConnectionRefusal('Resume the original saved purchase before choosing another plan')
      const saved = previous.value === null ? await this.#host.state.set('account', 'purchase', previous.version, proposal) : previous
      await this.#request('/api/billing/checkouts', held.value.session, 'POST', {...proposal, presentation: 'embedded_page'})
      await this.#host.state.set('account', 'purchase', saved.version, null)
    } else if (input.action === 'cancel-checkout') {
      if (!hasKeys(input, ['action', 'id']) || !uuid(input.id)) throw new ConnectionRefusal('Select the original purchase')
      await this.#request(`/api/billing/checkouts/${input.id}/cancel`, held.value.session, 'POST', {})
    } else if (input.action === 'catalog') {
      if (!hasKeys(input, ['action', 'after']) || typeof input.after !== 'string' || input.after.length > 128) throw new ConnectionRefusal('Use the observed catalog cursor')
      this.#catalog = await this.#request('/api/catalog?after=' + encodeURIComponent(input.after), held.value.session) as Json
      return
    }
    await this.#refresh()
  }
  async #accept(session: {token: string; subject: string; email: string}, observed: ManagedCredential | null, selected: CredentialStoreSelection) {
    let saved = false
    this.#phase = 'pending'; this.#message = 'Saving authorization and connecting this machine.'
    try {
      const identity = await this.#identity()
      if (identity.value.subject !== null && identity.value.subject !== session.subject) throw new ConnectionRefusal('Sign in to the account already linked to this connection')
      if (this.#hosted) {
        // This freshly issued session has not entered custody. Observe its exact
        // account before retaining subject affinity; no account is created here.
        await this.#assertServer()
        const response = await fetch(this.#origin + '/api/account', {redirect: 'error', headers: {origin: this.#origin, authorization: 'Bearer ' + session.token},
          signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(15000)])})
        const account = await responseBody(response)
        if (!response.ok && response.status !== 404) throw new ConnectionRefusal('Cloud could not verify this hosted account. Retry sign-in after account access returns.')
        if (!response.ok || !isObject(account) || !isObject(account.account) || account.account.id !== this.#hosted.accountId) throw new ConnectionRefusal('Sign in to the account that owns this hosted machine')
      }
      if (identity.value.subject === null) await this.#host.state.set('account', 'identity', identity.version, {...identity.value, subject: session.subject, email: session.email})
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
    await this.#checkSession(held, true)
    const account = await this.#request('/api/account', token, 'POST', {})
    if (!isObject(account) || !uuid(account.id) || identity.value.accountId !== null && identity.value.accountId !== account.id) throw new ConnectionRefusal('The saved session does not match the original account')
    if (identity.value.accountId === null) await this.#host.state.set('account', 'identity', identity.version, {...identity.value, accountId: account.id})
    if (!held.value.pending && held.value.credential && !rotate) {
      try {
        const device = await this.#request('/api/device', held.value.credential.secret)
        if (!isObject(device) || device.id !== identity.value.enrollmentId || device.accountId !== account.id || device.machineId !== identity.value.machineId) throw new ConnectionRefusal('Machine credential scope changed')
        await this.#refresh(); return
      } catch (error) {if (!(error instanceof CloudFailure) || error.status !== 401) throw error}
    }
    if (!held.value.pending) {
      const machine = this.#hosted
        ? await this.#request(`/api/hosted-machines/${identity.value.machineId}`, token)
        : await this.#request('/api/local-machines', token, 'POST', {id: identity.value.machineId})
      if (!isObject(machine) || machine.id !== identity.value.machineId || machine.kind !== (this.#hosted ? 'hosted' : 'local') || machine.accountId !== account.id) throw new ConnectionRefusal('Cloud did not confirm this machine\'s original account and kind')
      let revision: string | null = null
      try {
        const found = await this.#request(`/api/enrollments/${identity.value.enrollmentId}`, token)
        if (!isObject(found) || found.id !== identity.value.enrollmentId || found.machineId !== identity.value.machineId || found.accountId !== account.id
          || found.revokedAt !== null || typeof found.revision !== 'string' || !/^[1-9][0-9]{0,18}$/.test(found.revision)) throw new ConnectionRefusal('The retained enrollment is revoked or changed. Inspect it in your account.')
        revision = found.revision
      } catch (error) {if (!(error instanceof CloudFailure) || error.status !== 404) throw error}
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
    this.#phase = 'connected'; this.#message = 'Account and machine access verified. Allowances are shared across your account.'
    this.#verifiedAt = new Date().toISOString()
    this.#periods = Array.isArray(result.periods) ? result.periods : []
    await this.#checkSession(held, true)
    this.#catalog = await this.#request('/api/catalog', held.value.session) as Json
    this.#billing = await this.#request('/api/billing', held.value.session) as Json
  }
  async #disconnect() {
    this.#accessEpoch++; this.#access = undefined
    this.#phase = 'disconnecting'
    let held = await this.#load()
    if (!held) throw new ConnectionRefusal('The local credential is missing. Remote logout cannot be confirmed; inspect sessions in your browser account.')
    if (!held.value.disconnecting) {await this.#save({...held.value, disconnecting: true}, held.observed); held = (await this.#load())!}
    if (held.value.session) try {await this.#request('/api/auth/sign-out', held.value.session, 'POST', {})} catch (error) {if (!(error instanceof CloudFailure) || error.status !== 401) throw error}
    await this.#save({...held.value, session: null, credential: null, pending: null, disconnecting: false}, held.observed)
    this.#phase = 'signed-out'; this.#quotas = []; this.#message = 'You are signed out. Your conversations and local machine are still here.'
    this.#profile = null; this.#catalog = null; this.#billing = null
    this.#hosting = null; this.#hostingFresh = false; this.#hostingMessage = ''
    this.#mail = null; this.#mailFresh = false; this.#mailMessage = ''
  }
  async read(signal: AbortSignal) {
    signal.throwIfAborted()
    const selected = await this.#host.server?.read()
    const changed = !!selected && selected.origin !== this.#origin
    const server = selected ? {...selected, choices: cloudServers, reopenRequired: changed} : undefined
    if (server?.reopenRequired) {
      this.#accessEpoch++; this.#access = undefined
      const models: {observedAt: string | null; available: number; applied: number; reopenRequired: boolean;
        review?: string; selectionRequired?: boolean; connections?: string[]} = {observedAt: null, available: 0, applied: 0, reopenRequired: true}
      return {contract: 'berry-cloud-account-v1', origin: this.#origin, machineId: this.#host.machineId,
        server, phase: 'server-changed', message: 'Cloud server saved. Reopen this machine to connect to the selected server.',
        feedback: this.#feedback, busy: this.#busy, access: null, email: null, accountId: null, enrollmentId: null,
        expiresAt: null, revision: null, verifiedAt: null, profile: null, catalog: null, billing: null, mail: null, hosting: null,
        periods: [], pendingPurchase: null, quotas: [], models}
    }
    const identity = (await this.#identity()).value
    let phase = this.#phase, message = this.#message, credential: Key | null = null
    try {
      const held = await this.#load(); credential = held?.value.credential ?? null
      if (!held?.value.session || held.value.disconnecting || this.#access?.version !== held.observed.version) this.#access = undefined
      if (!this.#busy && held?.value.session && !held.value.disconnecting && this.#phase !== 'expired'
        && (this.#phase === 'unavailable' || !this.#access || this.#access.until <= this.#host.clock.now() + 15000) && this.#checkAfter <= this.#host.clock.now()
        && !this.#verifying) {
        const phase = this.#phase, message = this.#message
        const refused = (error: unknown) => {
          const expired = error instanceof CloudFailure && error.sessionExpired
          // Expiry always locks; a transport failure does not replace the
          // outcome of an account action that settled during the check.
          if (!expired && (this.#phase !== phase || this.#message !== message)) return
          this.#phase = expired ? 'expired' : 'unavailable'
          this.#message = error instanceof CloudFailure ? error.message : 'Your saved session could not be verified. Retry when account access returns.'
        }
        // Renewing a current lease keeps it while confirming. Without one, the
        // saved sign-in opens the local machine at once and the session is
        // confirmed in the background; a refusal or expiry locks the client again.
        if (this.#access && this.#access.until > this.#host.clock.now()) {
          try {await this.#checkSession(held)} catch (error) {refused(error)}
        } else this.#verifying = this.#checkSession(held).catch(refused).finally(() => {this.#verifying = undefined})
      }
      phase = this.#phase; message = this.#message
      if (!this.#busy && (!held || !held.value.session)) {
        phase = 'signed-out'
        if (!held && identity.subject) message = 'Local credentials are missing. Remote sessions may remain active; restore Secrets or sign in again.'
        else if (this.#phase === 'saved' && this.#feedback !== 'error') message = 'Sign in to connect this machine.'
      }
      if (!this.#busy && held?.value.disconnecting) phase = 'disconnecting'
      if (!this.#busy && held?.value.pending && phase !== 'expired') phase = 'pending'
    } catch {this.#access = undefined; phase = 'unavailable'; message = 'Credential custody is unavailable. Restore the original credential store, then retry signing in.'}
    const models = (await this.#readModels(identity)).value
    const review = await this.#modelReview(identity)
    const pendingPurchase = (await this.#host.state.get('account', 'purchase')).value
    const pendingSubscription = phase === 'connected' ? (await this.#host.state.get('account', `subscription-change/${identity.accountId}`)).value : null
    const pendingHosting = (await this.#host.state.get('account', 'hosting-request')).value
    const pendingMail = (await this.#host.state.get('account', 'mail-request')).value
    return {contract: 'berry-cloud-account-v1', origin: this.#origin, secret: this.#secret, machineId: this.#host.machineId,
      ...(this.#hosted ? {hosted: this.#hosted} : {}),
      ...(server ? {server} : {}),
      phase, message, feedback: this.#feedback, busy: this.#busy, email: identity.email, accountId: identity.accountId, enrollmentId: identity.enrollmentId,
      connectionFailure: this.#connectionFailure,
      access: this.#access && this.#access.until > this.#host.clock.now() ? {until: this.#access.until} : null,
      ...(this.#verifying && !(this.#access && this.#access.until > this.#host.clock.now()) && credential
        && Date.parse(credential.expiresAt) > this.#host.clock.now() ? {verifying: true} : {}),
      expiresAt: credential?.expiresAt ?? null, revision: credential?.revision ?? null, verifiedAt: this.#verifiedAt,
      models: {observedAt: models.observedAt, available: models.active.length, applied: this.#models?.active.length ?? 0,
        ...(review ? {review: review.review, selectionRequired: review.required, connections: review.connections} : {}),
        reopenRequired: review?.required === true || encode(models.active) !== encode(this.#models?.active ?? [])},
      profile: this.#access && this.#access.until > this.#host.clock.now() ? this.#profile : null, catalog: phase === 'connected' ? this.#catalog : null,
      billing: phase === 'connected' ? this.#billing : null,
      hosting: phase === 'connected' ? {data: this.#hosting, fresh: this.#hostingFresh, message: this.#hostingMessage, pending: pendingHosting} : null,
      mail: phase === 'connected' ? {data: this.#mail, fresh: this.#mailFresh, message: this.#mailMessage, pending: pendingMail} : null,
      periods: phase === 'connected' ? this.#periods : [], pendingPurchase, pendingSubscription,
      quotas: phase === 'connected' ? this.#quotas : []}
  }
  async send(input: Json, signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted(); this.#stop.signal.throwIfAborted()
    if (!isObject(input) || typeof input.action !== 'string') throw new ConnectionRefusal('Select a Cloud connection action')
    // Transport renewal changes no machine account state. It must not lose the
    // workspace merely because an ordinary account action is in flight. Custody
    // is rechecked before dispatch and publication, including concurrent logout.
    if (input.action === 'machine-access') return this.#machineAccess(input, signal)
    // Public provider discovery has no session or mutation ownership. Opening
    // the sign-in form cannot conflict with a sign-in already being accepted.
    if (input.action === 'providers') {
      if (!hasKeys(input, ['action'])) throw new ConnectionRefusal('Unsupported provider discovery fields')
      return this.#providers()
    }
    if (this.#busy) throw new ConnectionRefusal('Wait for the current account action')
    if (!['session', 'refresh'].includes(input.action)) {
      const pending = this.#nativeLogin; this.#nativeLogin = undefined; pending?.close()
    }
    if (input.action === 'social') {
      if (!hasKeys(input, ['action', 'provider'])) throw new ConnectionRefusal('Select an available sign-in provider')
      this.#busy = true
      try {await this.#assertServer(); return await this.#social(input.provider)} finally {this.#busy = false}
    }
    if (['account-export', 'close-account', 'withdraw-closure'].includes(input.action)) {
      const held = await this.#load()
      if (!held?.value.session || held.value.disconnecting) throw new ConnectionRefusal('Sign in before managing account data')
      if (input.action === 'account-export') {
        if (!hasKeys(input, ['action','section','after']) || typeof input.section !== 'string' || typeof input.after !== 'string') throw new ConnectionRefusal('Select an account export page')
        return await this.#request('/api/account/export?section=' + encodeURIComponent(input.section) + '&after=' + encodeURIComponent(input.after), held.value.session) as Json
      }
      if (input.action === 'close-account') {
        if (!hasKeys(input, ['action','id','password']) || !uuid(input.id) || typeof input.password !== 'string') throw new ConnectionRefusal('Confirm account closure with your password')
        return await this.#request('/api/account/closure', held.value.session, 'POST', {id: input.id, password: input.password}) as Json
      }
      if (!hasKeys(input, ['action','id']) || !uuid(input.id)) throw new ConnectionRefusal('Select the original account closure')
      return await this.#request('/api/account/closure', held.value.session, 'DELETE', {id: input.id}) as Json
    }
    if (input.action === 'disconnect') this.#signIn = undefined
    if (input.action === 'select-server') {
      if (!hasKeys(input, ['action', 'origin', 'version']) || typeof input.origin !== 'string' || !Number.isSafeInteger(input.version)
        || !this.#host.server) throw new ConnectionRefusal('Select a server from the current account screen')
      this.#busy = true
      try {
        const held = await this.#load()
        if (held?.value.session || held?.value.pending || held?.value.disconnecting) throw new ConnectionRefusal('Finish signing out before changing the Cloud server. Your current connection has been retained.')
        await this.#host.server.select(input.origin, Number(input.version), signal)
        this.#accessEpoch++; this.#access = undefined; this.#feedback = 'success'
      } catch (error) {
        this.#feedback = 'error'; this.#message = error instanceof Error ? error.message : 'Server selection was not confirmed. Refresh before trying again.'
      } finally {this.#busy = false}
      return this.read(signal)
    }
    await this.#assertServer()
    if (input.action === 'prepare-signin' || input.action === 'complete-signin') {
      this.#busy = true
      try {return await this.#hostedSignIn(input, signal)} finally {this.#busy = false}
    }
    if (input.action === 'apply-models') {
      this.#busy = true
      try {await this.#applyModels(input, signal); return {applied: input.review!}}
      finally {this.#busy = false}
    }
    if (input.action === 'payment') {
      if (!hasKeys(input, ['action', 'id']) || !uuid(input.id)) throw new ConnectionRefusal('Select the original purchase')
      const held = await this.#load()
      if (!held?.value.session || held.value.disconnecting) throw new ConnectionRefusal('Sign in before opening payment')
      const payment = await this.#request(`/api/billing/checkouts/${input.id}/payment`, held.value.session)
      if (!isObject(payment) || !hasKeys(payment, ['clientSecret', 'publishableKey']) || typeof payment.clientSecret !== 'string' || typeof payment.publishableKey !== 'string') throw new CloudFailure(0)
      return {origin: this.#origin, clientSecret: payment.clientSecret, publishableKey: payment.publishableKey}
    }
    if (input.action === 'billing-portal') {
      if (!hasKeys(input, ['action', 'id']) || !uuid(input.id)) throw new ConnectionRefusal('Select a billing management request')
      const held = await this.#load()
      if (!held?.value.session || held.value.disconnecting) throw new ConnectionRefusal('Sign in before managing payment')
      const result = await this.#request('/api/billing/portal', held.value.session, 'POST', {id: input.id})
      if (!isObject(result) || typeof result.url !== 'string' || new URL(result.url).origin !== 'https://billing.stripe.com') throw new CloudFailure(0)
      return {url: result.url}
    }
    if (['signin', 'signup', 'verify', 'reset'].includes(input.action)) {
      const fields = input.action === 'signup' ? ['action', 'email', 'password', 'name'] : input.action === 'signin' ? ['action', 'email', 'password'] : ['action', 'email']
      if (!hasKeys(input, fields)) throw new ConnectionRefusal('Unsupported account form fields')
    } else if (!['profile', 'checkout', 'cancel-checkout', 'catalog', 'subscription', 'billing-refresh', 'machines-refresh', 'machines-create', 'machines-desire', 'machines-resume', 'machines-dismiss', 'mail-refresh', 'mail-activity', 'mail-default', 'mail-create', 'mail-rename', 'mail-access', 'mail-resume', 'mail-dismiss'].includes(input.action)
      && (!['session', 'resume', 'refresh', 'models', 'rotate', 'disconnect'].includes(input.action) || !hasKeys(input, ['action']))) throw new ConnectionRefusal('Unsupported Cloud connection action')
    // Retain the observed entry state while a form is in flight. A fresh owner
    // can have no session even though its initial internal phase is "saved".
    const previousPhase = (await this.read(signal)).phase
    if (this.#busy) throw new ConnectionRefusal('Wait for the current account action')
    this.#phase = previousPhase; this.#busy = true; this.#feedback = 'info'
    try {
      if (['signin', 'signup', 'verify', 'reset'].includes(input.action)) await this.#authenticate(input)
      else if (['profile', 'checkout', 'cancel-checkout', 'catalog', 'subscription', 'billing-refresh'].includes(input.action)) await this.#accountAction(input)
      else if (input.action.startsWith('machines-')) {this.#hostingMessage = ''; await this.#hostingAction(input)}
      else if (input.action.startsWith('mail-')) {this.#mailMessage = ''; await this.#mailAction(input)}
      else if (input.action === 'disconnect') await this.#disconnect()
      else if (input.action === 'session') {
        const held = await this.#load()
        if (held) await this.#checkSession(held, true)
      }
      else if (input.action === 'refresh') await this.#refresh()
      else if (input.action === 'models') await this.#refreshModels()
      else await this.#resume(input.action === 'rotate')
      this.#feedback = 'success'
    } catch (error) {if (error instanceof CloudFailure && error.sessionExpired) this.#access = undefined
      this.#feedback = 'error'; this.#phase = error instanceof CloudFailure && error.sessionExpired ? 'expired'
      : error instanceof CloudFailure && error.status === 401 ? 'pending'
      : ['signin', 'signup', 'verify', 'reset'].includes(input.action) && ['signed-out', 'expired'].includes(this.#phase) ? this.#phase
      : ['session', 'refresh', 'models'].includes(input.action) ? 'unavailable'
      : previousPhase === 'connected' && (['profile', 'checkout', 'cancel-checkout', 'catalog', 'subscription', 'billing-refresh'].includes(input.action) || input.action.startsWith('mail-') || input.action.startsWith('machines-')) ? 'connected' : 'pending'
      this.#message = error instanceof CloudFailure || error instanceof ConnectionRefusal ? error.message : input.action.startsWith('machines-')
        ? 'Machine request could not be confirmed. Refresh the inventory or resume the exact saved request.' : input.action.startsWith('mail-')
        ? 'Email settings could not be confirmed. Refresh to inspect the current state; any saved request remains available.'
        : 'Connection could not be confirmed. Inspect Secrets and resume the retained operation.'
      if (input.action.startsWith('machines-')) this.#hostingMessage = this.#message
      if (input.action.startsWith('mail-')) {
        this.#mailMessage = input.action === 'mail-refresh' && error instanceof CloudFailure && error.status === 404
          ? 'Email settings are not available from this account service yet. Your account remains connected.' : this.#message
      }}
    finally {this.#busy = false}
    return this.read(signal)
  }
  async *subscribe(signal: AbortSignal) {while (!signal.aborted) {yield await this.read(signal); await this.#host.clock.wait(1000, signal)}}
  async #assertServer() {
    const selected = await this.#host.server?.read()
    if (selected && selected.origin !== this.#origin) throw new ConnectionRefusal('Reopen the machine to use its selected Cloud server. The previous connection has not been redirected.')
  }
  async close() {this.#signIn = undefined; this.#nativeLogin?.close(); this.#nativeLogin = undefined; this.#stop.abort()}
}

/** The captured machine declaration authorizes initial account model roles.
 * Resolve their exact identities once, before any application has been selected.
 * Catalog refresh never changes an existing machine or its accepted work. */
export async function initializeAccountModels(machine: Machine, configured: readonly string[], defaults: readonly string[],
  providers: readonly ModelProvider[], profiles: readonly ModelProfile[], connection: string, conditions: readonly StateCondition[]): Promise<void> {
  if (machine.selections.length || machine.installations.length || machine.executions.length) return
  const state = machine.state!, source = await state.get('machine.configuration', 'source')
  const selectionVersion = state.version('selected.installations'), installationVersion = state.version('installations')
  const authority = new MachinePermissions(state), selected = await authority.read()
  if (selected.permissions.length !== defaults.length || defaults.some(id => !selected.permissions.includes(id))) return
  const descriptions = describeModels(providers).models
  const connections: string[] = []
  for (const id of configured) {
    const descriptor = descriptions.find(model => model.connection === id)
    if (!descriptor || !defaults.includes(id)) return
    const kind = descriptor.operation === 'classification' ? 'berry-cloud-classification-v1'
      : descriptor.operation === 'generation' && descriptor.interaction === 'request' ? 'berry-cloud-chat-request-v1'
      : descriptor.operation === 'generation' && descriptor.interaction === 'stream' ? 'berry-cloud-chat-stream-v1' : undefined
    if (!kind) return
    const matches = profiles.filter(profile => profile.profile === kind)
    // An ambiguous catalog needs an explicit selection, never first-match routing.
    if (matches.length !== 1) return
    connections.push(connection + '-' + matches[0]!.revision.slice(7))
  }
  // A subscription includes every offered media operation from the start.
  for (const profile of offered(profiles, profiles.map(profile => profile.revision)))
    if (profile.profile === 'berry-cloud-media-v1') connections.push(connectionOf(connection, profile))
  if (!connections.length) return
  await authority.select(selected.version, [...new Set([...defaults, ...connections])], undefined,
    [...conditions, {namespace: 'machine.configuration', key: 'source', version: source.version},
      {namespace: 'selected.installations', version: selectionVersion}, {namespace: 'installations', version: installationVersion}])
}
