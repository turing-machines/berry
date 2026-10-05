import {Resource, type ResourceDescription} from './resource.ts'
import {immutable} from './memory/value.ts'
import type {Tool} from './control/tool.ts'
import {validateInput, type Schema, type ToolDefinition} from './control/tool-definition.ts'

export type DeviceEnvironment = Readonly<{kind: 'host' | 'client' | 'remote'; identity: string; description: string}>
// instance identifies this supplied object's lifetime, never a physical incarnation.
export type DeviceReference = Readonly<{component: string; id: string; identity: string; instance: string}>
export type DeviceObservation = Readonly<{at: number; name: string; presence: 'present' | 'absent' | 'unknown';
  permission: 'unknown' | 'denied' | 'allowed'; continuity: 'logical-endpoint' | 'incarnation'; detail: string; locator?: string}>
export type DeviceDescription = ResourceDescription & Readonly<{device: Readonly<{reference: DeviceReference;
  environment: DeviceEnvironment; observation: DeviceObservation; withdrawn: boolean}>}>
export type DeviceInventory = Readonly<{component: string; at: number; complete: boolean;
  refresh: 'explicit'; devices: readonly DeviceDescription[]; detail: string}>

export const deviceReferenceSchema: Schema = immutable({type: 'object', properties: {
  component: {type: 'string', description: 'Exact supplying installation ID from discovery'}, id: {type: 'string', description: 'Exact device ID within that supplier'},
  identity: {type: 'string', description: 'Exact access scope identity'}, instance: {type: 'string', description: 'Exact observed live instance; a stale instance must be discovered again'},
}, required: ['component', 'id', 'identity', 'instance'], additionalProperties: false})

// Installed suppliers own these objects. Neither descriptions nor serializable
// references grant authority, open native handles or attest physical continuity.
export abstract class Device extends Resource {
  readonly id: string
  readonly component: string
  readonly reference: DeviceReference
  readonly environment: DeviceEnvironment
  #observation: DeviceObservation
  #withdrawn = false

  protected constructor(reference: DeviceReference, environment: DeviceEnvironment, observation: DeviceObservation) {
    super(reference.identity)
    for (const [field, limit] of [['component', 128], ['id', 512], ['instance', 128]] as const) {
      if (typeof reference[field] !== 'string' || !reference[field].trim() || reference[field].length > limit)
        throw new Error('Invalid device reference ' + field)
    }
    if (!['host', 'client', 'remote'].includes(environment.kind) || !environment.identity || environment.identity.length > 512
      || typeof environment.description !== 'string' || environment.description.length > 512) throw new Error('Invalid device environment')
    this.id = reference.id; this.component = reference.component
    this.reference = immutable(reference); this.environment = immutable(environment)
    this.#observation = this.#validate(observation)
  }

  get observation(): DeviceObservation {return this.#observation}
  get withdrawn(): boolean {return this.#withdrawn}
  get description(): DeviceDescription {
    return immutable({component: this.component, id: this.id, identity: this.identity, interfaces: this.interfaces,
      device: {reference: this.reference, environment: this.environment, observation: this.#observation, withdrawn: this.#withdrawn}})
  }
  matches(reference: DeviceReference): boolean {
    return !this.#withdrawn && reference.component === this.component && reference.id === this.id
      && reference.identity === this.identity && reference.instance === this.reference.instance
  }
  // The supplier publishes its observations. Withdrawal is irreversible for
  // this object; reconnection requires a newly observed instance, not resurrection.
  recordObservation(observation: DeviceObservation): void {
    const next = this.#validate(observation)
    if (this.#withdrawn) throw new Error('A withdrawn device instance cannot be revived')
    this.#observation = next
  }
  withdraw(at: number, detail: string): void {
    if (this.#withdrawn) return
    const next = this.#validate({...this.#observation, at, presence: 'unknown', permission: 'unknown', detail})
    this.#withdrawn = true; this.#observation = next
  }
  protected requireAvailable(): void {
    if (this.#withdrawn || this.#observation.presence !== 'present') throw new Error('Selected device instance is unavailable; discover before starting new work')
    if (this.#observation.permission === 'denied') throw new Error('Device access was denied by its source environment')
  }
  #validate(value: DeviceObservation): DeviceObservation {
    if (!Number.isSafeInteger(value.at) || value.at < 0 || typeof value.name !== 'string' || !value.name || value.name.length > 512
      || !['present', 'absent', 'unknown'].includes(value.presence) || !['unknown', 'denied', 'allowed'].includes(value.permission)
      || !['logical-endpoint', 'incarnation'].includes(value.continuity) || typeof value.detail !== 'string' || value.detail.length > 2048
      || value.locator !== undefined && (typeof value.locator !== 'string' || !value.locator || value.locator.length > 2048))
      throw new Error('Invalid device observation')
    return immutable(value)
  }
}

// A supplier role, not a required Component superclass or another inventory owner.
export interface DeviceDiscovery {
  readonly id: string
  readonly devices: readonly Device[]
  discover(signal: AbortSignal): Promise<DeviceInventory>
}

// One stable admitted discovery operation; hotplug changes observations only.
export class DeviceDiscoveryTool implements Tool {
  readonly definition: ToolDefinition
  readonly #discover: DeviceDiscovery['discover']
  constructor(provider: DeviceDiscovery) {
    this.#discover = provider.discover.bind(provider)
    this.definition = immutable({name: provider.id + '.devices',
      description: 'Observe devices supplied by this installed component. Discovery opens no capture or control session and grants no use. Check complete, observation time, environment and availability. Copy the exact device.reference into a separately granted family operation. A stale instance must be discovered again; a matching display name never proves continuity.',
      input: {type: 'object', properties: {}, additionalProperties: false}, output: {type: 'object'}})
  }
  async execute(args: unknown, call: Parameters<Tool['execute']>[1]) {
    validateInput(this.definition, args); call.signal.throwIfAborted()
    return {isError: false, content: await this.#discover(call.signal)}
  }
}
