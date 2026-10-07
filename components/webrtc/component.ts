import {Component} from '../../machine/component.ts'
import type {ComponentPackage, ComponentRecord} from '../../machine/components.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {RealtimeAudioResource, realtimeAudioBinding} from '../../machine/realtime-audio.ts'
import {ServiceRefusal} from '../../machine/services.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import {WebRTCAudioConnection} from './connection.ts'
import type {IceServer} from './protocol.ts'
import {clientIce, iceEndpoint, type ClientIce} from './ice.ts'
import {nativeImplementation, verifyWebRTCNative} from './native.ts'

type Configuration = Readonly<{iceServers: readonly {url: string; username?: string; secret?: string}[];
  relay: boolean; maxSeconds: number; maxConnections: number; taskMaxSeconds?: number; client?: ClientIce}>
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
  readonly #connections = new Map<string, WebRTCAudioConnection>()
  readonly #opening = new Map<string, Promise<WebRTCAudioConnection>>()
  readonly #lifetime = new AbortController()
  #closing: Promise<void> | undefined
  constructor(host: ComponentHost, component: string, configuration: Configuration) {
    const identity = address({component, profile: 'webrtc-audio-v1', configuration})
    super(identity)
    this.component = component; this.name = 'webrtc_' + address(component).slice(7, 31)
    this.version = address({implementation: 'berry-webrtc-audio-1', native: nativeImplementation, identity})
    this.#host = host; this.#configuration = immutable(configuration)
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
    const iceServers: IceServer[] = []
    for (const server of this.#configuration.iceServers) {
      if (server.secret) {
        if (!this.#host.secrets) throw new ServiceRefusal('TURN requires the configured credential resolver')
        const credential = await this.#host.secrets.use(server.secret, 'webrtc:' + this.component)
        if (!credential.value || credential.value.length > 4096) throw new ServiceRefusal('TURN credential is empty or exceeds its bound')
        iceServers.push({urls: server.url, username: server.username!, credential: credential.value})
      } else iceServers.push({urls: server.url})
    }
    signal.throwIfAborted()
    const deadline = this.#host.clock.now() + seconds * 1000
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
  static readonly package: ComponentPackage = {id: 'webrtc-audio', revision: '6', dependencies: [], capabilities: ['{id}.open_audio'],
    credentials: [{path: ['iceServers', '*', 'secret'], destination: 'webrtc:{id}'},
      {path: ['client', 'iceServers', '*', 'secret'], destination: 'webrtc-client:{id}'}],
    presentation: {name: 'Berry WebRTC Audio', description: 'Bounded duplex Opus transport with task-scoped audio attachments and machine-authorized signaling.',
      publisher: 'Berry', version: '6', family: 'audio'},
    defaults: {iceServers: [], relay: false, maxSeconds: 300, maxConnections: 4},
    configuration: {type: 'object', properties: {
      iceServers: {type: 'array', maxItems: 8, items: {type: 'object', properties: {
        url: {type: 'string', description: 'Explicit stun:, turn: or turns: endpoint; no embedded credentials.'},
        username: {type: 'string'}, secret: {type: 'string', description: 'Credential custody name for this installation\'s TURN password.'},
      }, required: ['url'], additionalProperties: false}}, relay: {type: 'boolean'},
      maxSeconds: {type: 'integer', minimum: 1, maximum: 3600}, maxConnections: {type: 'integer', minimum: 1, maximum: 8},
      taskMaxSeconds: {type: 'integer', minimum: 1, maximum: 1860, description: 'Explicit task-scoped wall-time ceiling. Omission retains the original 300-second Tool contract.'},
      client: {type: 'object', description: 'Optional browser ICE profile. TURN uses coturn TURN REST credentials derived after one admitted peer claim; the issuer secret stays in custody.',
        properties: {iceServers: {type: 'array', minItems: 1, maxItems: 8, items: {type: 'object', properties: {
          url: {type: 'string'}, secret: {type: 'string', description: 'TURN REST authorization secret custody reference; requires the separate webrtc-client destination grant.'},
        }, required: ['url'], additionalProperties: false}}, relay: {type: 'boolean'},
        ttlSeconds: {type: 'integer', minimum: 30, maximum: 1890, description: 'Maximum derived credential validity, including up to 30 seconds of clock-skew margin. No automatic renewal.'}},
        required: ['iceServers', 'relay', 'ttlSeconds'], additionalProperties: false},
    }, required: ['iceServers', 'relay', 'maxSeconds', 'maxConnections'], additionalProperties: false}}
  readonly resource: WebRTCAudioResource
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = installation.selection?.configuration ?? WebRTCAudioComponent.package.defaults!
    validateValue(configuration, WebRTCAudioComponent.package.configuration!)
    const settings = configuration as Configuration
    if (settings.taskMaxSeconds !== undefined && settings.taskMaxSeconds > settings.maxSeconds)
      throw new Error('The task audio allowance cannot exceed the installed transport lifetime')
    for (const server of settings.iceServers) {
      if (server.url.length > 512 || (server.username?.length ?? 0) > 256 || (server.secret?.length ?? 0) > 128
        || !iceEndpoint(server.url)
        || server.url.startsWith('stun:') && (server.username !== undefined || server.secret !== undefined)
        || !server.url.startsWith('stun:') && (!server.username || !server.secret)) throw new Error('ICE endpoints require explicit STUN or credential-referenced TURN settings')
    }
    if (settings.relay && !settings.iceServers.some(server => server.url.startsWith('turn'))) throw new Error('Relay-only transport requires an explicit TURN endpoint')
    if (settings.client) {
      for (const server of settings.client.iceServers) if (!iceEndpoint(server.url) || (server.secret?.length ?? 0) > 128
        || server.url.startsWith('stun:') && server.secret !== undefined || !server.url.startsWith('stun:') && !server.secret)
        throw new Error('Client ICE endpoints require explicit STUN or TURN REST custody references')
      if (settings.client.relay && !settings.client.iceServers.some(server => server.url.startsWith('turn')))
        throw new Error('Relay-only client requires an explicit TURN endpoint')
    }
    this.resource = new WebRTCAudioResource(host, this.id, settings)
  }
  start(): ComponentContribution {
    // Validate packaging without loading native code into the machine host.
    verifyWebRTCNative()
    return {resources: [this.resource], drivers: [this.resource], bindings: [realtimeAudioBinding(this.resource)]}
  }
  override async close() {await this.resource.close()}
}
