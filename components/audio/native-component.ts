import {Component} from '../../machine/component.ts'
import {DeviceDiscoveryTool, type DeviceDiscovery, type DeviceInventory, type DeviceObservation} from '../../machine/device.ts'
import {AudioCaptureTool, AudioRecordingTool} from '../../machine/audio.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ResourceObservation} from '../../machine/resource.ts'
import {address, immutable} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {NativeAudioDevice} from './device.ts'
import {AudioHelper} from './helper.ts'
import {setImmediate as immediate} from 'node:timers/promises'

export type AudioConfiguration = Readonly<{endpoints: readonly string[]; maxSamples: number; recording?: Readonly<{maxSeconds: number; segmentSamples: number}>}>

// Shared implementation for packages choosing this bounded subprocess protocol.
// It is not a superclass required by Device or by third-party device suppliers.
export class NativeAudioComponent extends Component<ComponentContribution> implements DeviceDiscovery {
  readonly #helper: AudioHelper
  readonly #configuration: AudioConfiguration
  readonly #devices = new Map<string, NativeAudioDevice>()
  readonly #lifetime = new AbortController()
  #scope: string | undefined
  #discovering: Promise<DeviceInventory> | undefined
  #initialObservation: Promise<void> | undefined
  #observation: ResourceObservation = {at: null, complete: false, scope: 'configured native audio input endpoints', status: 'unobserved'}
  #refresh: ReturnType<typeof setInterval> | undefined
  #bindings: readonly Binding[] = []
  constructor(id: string, configuration: AudioConfiguration, helper: AudioHelper) {
    super(id)
    const captured = immutable(configuration)
    if (!Array.isArray(captured.endpoints) || captured.endpoints.length > 128 || captured.endpoints.some(id => !id || id.length > 2048)
      || new Set(captured.endpoints).size !== captured.endpoints.length || !Number.isInteger(captured.maxSamples) || captured.maxSamples < 1 || captured.maxSamples > 240000)
      throw new Error('Invalid audio capture configuration')
    this.#configuration = captured; this.#helper = helper
    if (captured.recording && (!Number.isInteger(captured.recording.maxSeconds) || captured.recording.maxSeconds < 1 || captured.recording.maxSeconds > 3600
      || !Number.isInteger(captured.recording.segmentSamples) || captured.recording.segmentSamples < 16000 || captured.recording.segmentSamples > 224000)) throw new Error('Invalid recording configuration')
  }
  get devices(): readonly NativeAudioDevice[] {return Object.freeze([...this.#devices.values()])}
  get bindings(): readonly Binding[] {return this.#bindings}
  async start(): Promise<ComponentContribution> {
    this.#lifetime.signal.throwIfAborted()
    await this.#helper.open()
    this.#scope = address({component: this.id, implementation: 'native-device-audio-v2', host: this.#helper.scope,
      revision: this.#helper.revision, configuration: this.#configuration})
    this.#bindings = Object.freeze([new DeviceDiscoveryTool(this), new AudioCaptureTool(this)].map(tool => ({id: tool.definition.name,
      version: address({scope: this.#scope!, definition: tool.definition}), tool})))
    if (this.#configuration.recording) {
      const {maxSeconds, segmentSamples} = this.#configuration.recording
      const tool = new AudioRecordingTool(this, maxSeconds)
      const port = {input: true, output: true, limits: {messages: Math.ceil(maxSeconds * 16000 / segmentSamples) + 2,
        bytes: maxSeconds * 16000 * 8, pending: 1}}
      this.#bindings = Object.freeze([...this.#bindings, {id: tool.definition.name, version: address({scope: this.#scope!, definition: tool.definition, port}), tool, port}])
    }
    // Endpoint discovery does not construct the callable contract. Publish it
    // first; the supplier owns and joins the optional bounded observation.
    this.#initialObservation = immediate(undefined, {signal: this.#lifetime.signal}).then(async () => {
      if (this.#observation.status === 'unobserved') await this.discover(this.#lifetime.signal)
    }).catch(() => {})
    // The supplier owns both explicit and periodic observation. The same
    // single-flight scan never opens capture or manufactures device continuity.
    this.#refresh = setInterval(() => {void this.discover(this.#lifetime.signal).catch(() => {})}, 60000).unref()
    const owner = this
    return {bindings: this.#bindings, get resources() {return owner.devices},
      get resourceObservation() {return owner.#observation},
      refreshResources: async signal => {await owner.discover(signal)}}
  }
  async discover(signal: AbortSignal): Promise<DeviceInventory> {
    signal.throwIfAborted(); this.#lifetime.signal.throwIfAborted()
    if (!this.#scope) throw new Error('Audio component is not active')
    // One supplier observation at a time. A caller's cancellation does not cancel
    // another caller's shared observation; the bounded helper and owner do.
    const pending = this.#discovering ??= this.#discover()
    try {const value = await pending; signal.throwIfAborted(); return value}
    finally {if (this.#discovering === pending) this.#discovering = undefined}
  }
  async #discover(): Promise<DeviceInventory> {
    try {
      const value = await this.#helper.invoke({operation: 'sources', scope: this.#helper.scope}, this.#lifetime.signal, 5000)
      this.#lifetime.signal.throwIfAborted()
      if (!isObject(value) || value.scope !== this.#helper.scope || !Array.isArray(value.sources) || value.sources.length > 128
        || typeof value.complete !== 'boolean') throw new Error('Invalid native device discovery reply')
      const seen = new Set<string>(), sources: {endpoint: string; name: string}[] = []
      for (const source of value.sources) {
        if (!isObject(source) || typeof source.endpoint !== 'string' || !source.endpoint || source.endpoint.length > 2048 || seen.has(source.endpoint)
          || typeof source.name !== 'string' || !source.name || source.name.length > 512) throw new Error('Invalid or duplicate native device description')
        seen.add(source.endpoint)
        if (!this.#configuration.endpoints.length || this.#configuration.endpoints.includes(source.endpoint)) sources.push({endpoint: source.endpoint, name: source.name})
      }
      const at = Date.now(), allowed = new Set(sources.map(source => source.endpoint))
      if (!value.complete && new Set([...this.#devices.keys(), ...allowed]).size > 128) throw new Error('Incomplete discovery exceeds the device inventory bound')
      for (const [endpoint, device] of this.#devices) if (!allowed.has(endpoint)) {
        if (value.complete) {this.#devices.delete(endpoint); await device.close('The selected endpoint disappeared from a complete discovery observation')}
        else if (!device.withdrawn) device.recordObservation({...device.observation, at, presence: 'unknown', permission: 'unknown', detail: 'Incomplete observation; endpoint availability is unknown'})
      }
      this.#lifetime.signal.throwIfAborted()
      for (const source of sources) {
        const observation: DeviceObservation = {at, name: source.name, locator: source.endpoint, presence: 'present', permission: 'unknown', continuity: 'logical-endpoint',
          detail: 'Explicit endpoint discovery; opening can still fail. Physical incarnation and changes between observations are not attested.'}
        const device = this.#devices.get(source.endpoint)
        if (device && !device.withdrawn) device.recordObservation(observation)
        else this.#devices.set(source.endpoint, new NativeAudioDevice(this.id, this.#scope!, source.endpoint,
          {kind: 'host', identity: this.#helper.scope, description: this.#helper.description}, observation, this.#helper, this.#configuration.maxSamples, this.#configuration.recording))
      }
      this.#observation = immutable({at, complete: value.complete, scope: 'configured native audio input endpoints', status: 'observed'})
      return immutable({component: this.id, at, complete: value.complete, refresh: 'explicit', devices: this.devices.map(device => device.description),
        detail: 'Scoped logical input endpoints; no capture was opened. Refresh explicitly before relying on availability; acquisition revalidates the selected endpoint.'})
    } catch (error) {
      this.#observation = immutable({at: Date.now(), complete: false, scope: 'configured native audio input endpoints', status: 'failed'})
      if (!this.#lifetime.signal.aborted) for (const device of this.#devices.values()) if (!device.withdrawn)
        device.recordObservation({...device.observation, at: Date.now(), presence: 'unknown', permission: 'unknown', detail: 'Discovery failed; previous presence is no longer current'})
      throw error
    }
  }
  override async close(): Promise<void> {
    this.#lifetime.abort()
    clearInterval(this.#refresh)
    await Promise.all([...this.#devices.values()].map(device => device.close()))
    await this.#helper.close()
    await this.#initialObservation
    await this.#discovering?.catch(() => {})
    this.#devices.clear()
  }
}
