import {Component} from '../../machine/component.ts'
import type {ComponentPackage, ComponentRecord} from '../../machine/components.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {RealtimeAudioResource, realtimeAudioBinding} from '../../machine/realtime-audio.ts'
import {ServiceRefusal} from '../../machine/services.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import {WebRTCAudioConnection} from './connection.ts'
import {clientIce, nativeIce, iceEndpoint, type ClientIce, type NativeIce} from './ice.ts'
import {nativeImplementation, verifyWebRTCNative} from './native.ts'
import {randomUUID} from 'node:crypto'
import {discoverTurn, issueTurn, type TurnConnection, type TurnDiscovery} from '@berry/cloud-client/turn'

type Configuration = Readonly<{iceServers: readonly NativeIce[];
  relay: boolean; maxSeconds: number; maxConnections: number; taskMaxSeconds?: number; client?: ClientIce;
  managedRelay?: Readonly<{serviceRevision: string}>}>
type ManagedRelay = Readonly<{connection: TurnConnection; identity: string; profile: TurnDiscovery['profiles'][number]}>
const useSchema = {type: 'object' as const, properties: {seconds: {type: 'integer' as const, minimum: 1, maximum: 3600,
  description: 'Wall-time limit from native allocation, including negotiation. Expiry closes this use; it does not measure received PCM duration.'}},
  required: ['seconds'], additionalProperties: false}
export class WebRTCAudioResource extends RealtimeAudioResource {
  readonly id = 'audio'
  readonly component: string
  readonly name: string
  readonly version: string
  readonly #host: ComponentHost
  readonly #configuration: Configuration
  readonly #managed: ManagedRelay | undefined
  readonly #connections = new Map<string, WebRTCAudioConnection>()
  readonly #opening = new Map<string, Promise<WebRTCAudioConnection>>()
  readonly #lifetime = new AbortController()
  #closing: Promise<void> | undefined
  constructor(host: ComponentHost, component: string, configuration: Configuration, managed?: ManagedRelay) {
    const identity = address({component, profile: 'webrtc-audio-v1', configuration,
      ...(managed ? {account: managed.identity, relayPolicy: managed.profile} : {})})
    super(identity)
    this.component = component; this.name = 'webrtc_' + address(component).slice(7, 31)
    this.version = address({implementation: 'berry-webrtc-audio-4', native: nativeImplementation, identity})
    this.#host = host; this.#configuration = immutable(configuration); this.#managed = managed
  }
  async validate(configuration: Json) {
    validateValue(configuration, useSchema)
    if ((configuration as {seconds: number}).seconds > this.#configuration.maxSeconds) throw new ServiceRefusal(`Requested duration exceeds the installed transport limit of ${this.#configuration.maxSeconds} seconds; inspect the component settings before a new open`)
  }
  async start(id: string, configuration: Json, signal: AbortSignal): Promise<WebRTCAudioConnection> {
    await this.validate(configuration); signal.throwIfAborted()
    if (this.#lifetime.signal.aborted || this.#connections.has(id) || this.#opening.has(id)
      || this.#connections.size + this.#opening.size >= this.#configuration.maxConnections) throw new ServiceRefusal('Transport is closed, already opened or at capacity')
    const opening = this.#open((configuration as {seconds: number}).seconds, AbortSignal.any([signal, this.#lifetime.signal]))
    this.#opening.set(id, opening)
    try {
      const connection = await opening
      this.#connections.set(id, connection)
      void connection.done.finally(() => this.#connections.delete(id)).catch(() => {})
      return connection
    } finally {this.#opening.delete(id)}
  }
  connection(id: string) {return this.#connections.get(id)}
  override get taskMaxSeconds() {return this.#configuration.taskMaxSeconds ?? 300}
  async #open(seconds: number, signal: AbortSignal) {
    if (this.#configuration.managedRelay) {
      const managed = this.#managed, account = await this.#host.accountConnection?.()
      if (!managed || !account || account.identity !== managed.identity || seconds > managed.profile.maxSeconds)
        throw new ServiceRefusal('The original Berry account relay is unavailable for this audio use')
      const issued = await issueTurn(managed.connection, {id: randomUUID(), periodId: 'current', serviceRevision: managed.profile.revision, seconds}, signal)
      signal.throwIfAborted()
      const expiresAt = Date.parse(issued.expiresAt)
      if (expiresAt < this.#host.clock.now() + seconds * 1000) throw new ServiceRefusal('The original relay credential no longer covers this finite audio use')
      return WebRTCAudioConnection.open(issued.native.iceServers, true, seconds, signal, async claim => {
        claim.throwIfAborted(); signal.throwIfAborted()
        if (expiresAt <= this.#host.clock.now()) throw new ServiceRefusal('The original account relay credential has expired')
        return {...issued.client, expiresAt}
      }, {id: issued.id, enrollmentId: issued.enrollmentId, revision: managed.profile.revision, expiresAt: issued.expiresAt})
    }
    const {iceServers, deadline} = await nativeIce(this.#host, this.component, this.#configuration.iceServers, seconds, signal)
    return WebRTCAudioConnection.open(iceServers, this.#configuration.relay, seconds, signal,
      claim => clientIce(this.#host, this.component, this.#configuration.client, deadline, AbortSignal.any([signal, claim])))
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      this.#lifetime.abort()
      await Promise.allSettled(this.#opening.values())
      const results = await Promise.allSettled([...this.#connections.values()].map(connection => connection.close()))
      const failed = results.find(result => result.status === 'rejected')
      if (failed?.status === 'rejected') throw failed.reason
    })()
  }
}

export class WebRTCAudioComponent extends Component<ComponentContribution> {
  static readonly package: ComponentPackage = {id: 'webrtc-audio', revision: '10', dependencies: [], capabilities: ['{id}.open_audio'],
    credentials: [{path: ['iceServers', '*', 'secret'], destination: 'webrtc:{id}'},
      {path: ['iceServers', '*', 'issuer'], destination: 'webrtc-issuer:{id}'},
      {path: ['client', 'iceServers', '*', 'secret'], destination: 'webrtc-client:{id}'}],
    presentation: {name: 'Berry WebRTC Audio', description: 'Bounded duplex Opus transport with task-scoped audio attachments and machine-authorized signaling.',
      publisher: 'Berry', version: '6', family: 'audio'},
    defaults: {iceServers: [], relay: false, maxSeconds: 300, maxConnections: 4},
    configuration: {type: 'object', properties: {
      iceServers: {type: 'array', maxItems: 8, items: {type: 'object', properties: {
        url: {type: 'string', description: 'Explicit stun:, turn: or turns: endpoint; no embedded credentials.'},
        username: {type: 'string'}, secret: {type: 'string', description: 'Credential custody name for this installation\'s TURN password.'},
        issuer: {type: 'string', description: 'TURN REST issuer custody reference, separately authorized for webrtc-issuer. Derives a new native credential for each bounded opening; excludes username and secret.'},
      }, required: ['url'], additionalProperties: false}}, relay: {type: 'boolean'},
      maxSeconds: {type: 'integer', minimum: 1, maximum: 3600}, maxConnections: {type: 'integer', minimum: 1, maximum: 8},
      taskMaxSeconds: {type: 'integer', minimum: 1, maximum: 1860, description: 'Explicit task-scoped wall-time ceiling. Omission retains the original 300-second Tool contract.'},
      managedRelay: {type: 'object', description: 'Use the signed-in Berry account\'s included relay. Empty revision selects its sole funded policy at component activation; that exact policy and account become part of the Resource identity.',
        properties: {serviceRevision: {type: 'string'}}, required: ['serviceRevision'], additionalProperties: false},
      client: {type: 'object', description: 'Optional browser ICE profile. TURN uses coturn TURN REST credentials derived after one admitted peer claim; the issuer secret stays in custody.',
        properties: {iceServers: {type: 'array', minItems: 1, maxItems: 8, items: {type: 'object', properties: {
          url: {type: 'string'}, secret: {type: 'string', description: 'TURN REST authorization secret custody reference; requires the separate webrtc-client destination grant.'},
        }, required: ['url'], additionalProperties: false}}, relay: {type: 'boolean'},
        ttlSeconds: {type: 'integer', minimum: 30, maximum: 1890, description: 'Maximum derived credential validity, including up to 30 seconds of clock-skew margin. No automatic renewal.'}},
        required: ['iceServers', 'relay', 'ttlSeconds'], additionalProperties: false},
    }, required: ['iceServers', 'relay', 'maxSeconds', 'maxConnections'], additionalProperties: false}}
  readonly #host: ComponentHost
  readonly #settings: Configuration
  readonly #activationStop = new AbortController()
  #activation: Promise<ComponentContribution> | undefined
  #resource: WebRTCAudioResource | undefined
  get resource(): WebRTCAudioResource {
    if (!this.#resource) throw new ServiceRefusal('The account relay must activate before its audio Resource is available')
    return this.#resource
  }
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = installation.selection?.configuration ?? WebRTCAudioComponent.package.defaults!
    validateValue(configuration, WebRTCAudioComponent.package.configuration!)
    const settings = configuration as Configuration
    this.#host = host; this.#settings = settings
    if (settings.managedRelay && (settings.iceServers.length || settings.client !== undefined || settings.relay
      || settings.managedRelay.serviceRevision !== '' && !/^sha256:[a-f0-9]{64}$/.test(settings.managedRelay.serviceRevision)))
      throw new Error('Managed relay requires an optional exact policy revision and cannot combine with manually configured ICE')
    if (settings.taskMaxSeconds !== undefined && settings.taskMaxSeconds > settings.maxSeconds)
      throw new Error('The task audio allowance cannot exceed the installed transport lifetime')
    for (const server of settings.iceServers) {
      if (server.url.length > 512 || (server.username?.length ?? 0) > 256 || (server.secret?.length ?? 0) > 128 || (server.issuer?.length ?? 0) > 128
        || !iceEndpoint(server.url)
        || server.url.startsWith('stun:') && (server.username !== undefined || server.secret !== undefined || server.issuer !== undefined)
        || !server.url.startsWith('stun:') && !(server.issuer ? server.username === undefined && server.secret === undefined
          : server.issuer === undefined && !!server.username && !!server.secret))
        throw new Error('ICE endpoints require STUN, an explicit TURN username/password reference, or a separately granted TURN issuer reference')
    }
    if (settings.relay && !settings.iceServers.some(server => server.url.startsWith('turn'))) throw new Error('Relay-only transport requires an explicit TURN endpoint')
    if (settings.client) {
      for (const server of settings.client.iceServers) if (!iceEndpoint(server.url) || (server.secret?.length ?? 0) > 128
        || server.url.startsWith('stun:') && server.secret !== undefined || !server.url.startsWith('stun:') && !server.secret)
        throw new Error('Client ICE endpoints require explicit STUN or TURN REST custody references')
      if (settings.client.relay && !settings.client.iceServers.some(server => server.url.startsWith('turn')))
        throw new Error('Relay-only client requires an explicit TURN endpoint')
    }
    if (!settings.managedRelay) this.#resource = new WebRTCAudioResource(host, this.id, settings)
  }
  start(): ComponentContribution | Promise<ComponentContribution> {
    // Validate packaging without loading native code into the machine host.
    verifyWebRTCNative()
    if (this.#settings.managedRelay) return this.#activation ??= this.#startManaged()
    return {resources: [this.resource], drivers: [this.resource], bindings: [realtimeAudioBinding(this.resource)]}
  }
  async #startManaged(): Promise<ComponentContribution> {
    if (this.#resource) throw new ServiceRefusal('The account relay component is already activated')
    const connection = await this.#host.accountConnection?.()
    if (!connection) throw new ServiceRefusal('Sign in to Berry before activating account relay audio')
    const discovery = await discoverTurn(connection, AbortSignal.any([this.#activationStop.signal, AbortSignal.timeout(15000)]))
    this.#activationStop.signal.throwIfAborted()
    if (discovery.accountId !== connection.accountId) throw new ServiceRefusal('Relay discovery belongs to another account')
    const selected = this.#settings.managedRelay!.serviceRevision
    const profiles = discovery.profiles.filter(profile => (!selected || profile.revision === selected) && profile.maxSeconds >= this.#settings.maxSeconds)
    if (profiles.length !== 1) throw new ServiceRefusal('The configured Berry relay policy is not uniquely available for this audio duration')
    this.#resource = new WebRTCAudioResource(this.#host, this.id, this.#settings, {connection, identity: connection.identity, profile: profiles[0]!})
    return {resources: [this.resource], drivers: [this.resource], bindings: [realtimeAudioBinding(this.resource)]}
  }
  override async close() {this.#activationStop.abort(); await this.#activation?.catch(() => {}); await this.#resource?.close()}
}
