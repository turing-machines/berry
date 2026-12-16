import {capture} from '../../runtime/memory/value.ts'
import {Resource, type ResourceDescription, type ResourceIdentity} from '../resource.ts'

export type DeviceEnvironment = Readonly<{kind: 'host' | 'client' | 'remote'; identity: string; description: string}>
// instance identifies this supplied object's lifetime, never a physical incarnation.
export type DeviceReference = ResourceIdentity & Readonly<{instance: string}>
export type DeviceObservation = Readonly<{at: number; name: string; presence: 'present' | 'absent' | 'unknown';
  permission: 'unknown' | 'denied' | 'allowed'; continuity: 'logical-endpoint' | 'incarnation'; detail: string; locator?: string}>
export type DeviceDescription = ResourceDescription<DeviceReference> & Readonly<{device: Readonly<{
  environment: DeviceEnvironment; observation: DeviceObservation; withdrawn: boolean}>}>
export type DeviceInventory = Readonly<{package: string; at: number; complete: boolean;
  refresh: 'explicit'; devices: readonly DeviceDescription[]; detail: string}>

export const deviceReferenceSchema = capture({type: 'object', properties: {
  package: {type: 'string', description: 'Exact supplying installation ID from discovery'}, id: {type: 'string', description: 'Exact device ID within that supplier'},
  identity: {type: 'string', description: 'Exact access scope identity'}, instance: {type: 'string', description: 'Exact observed live instance; a stale instance must be discovered again'},
}, required: ['package', 'id', 'identity', 'instance'], additionalProperties: false}, 4096)

// Installed suppliers own these objects. Neither descriptions nor serializable
// references grant authority, open native handles or attest physical continuity.
export abstract class Device extends Resource<DeviceReference> {
  readonly #environment: DeviceEnvironment
  #observation: DeviceObservation
  #withdrawn = false

  protected constructor(reference: DeviceReference, environment: DeviceEnvironment, observation: DeviceObservation) {
    super(reference)
    const {instance} = this.reference
    if (typeof instance !== 'string' || !instance.trim() || instance.length > 128)
      throw new Error('Invalid device instance')
    environment = capture(environment, 16384) as DeviceEnvironment
    if (!['host', 'client', 'remote'].includes(environment.kind) || typeof environment.identity !== 'string' || !environment.identity.trim() || environment.identity.length > 512
      || typeof environment.description !== 'string' || environment.description.length > 512) throw new Error('Invalid device environment')
    this.#environment = environment
    this.#observation = this.#validate(observation)
  }

  get observation(): DeviceObservation {return this.#observation}
  get withdrawn(): boolean {return this.#withdrawn}
  override describe(): DeviceDescription {
    return Object.freeze({...super.describe(), device: Object.freeze({environment: this.#environment,
      observation: this.#observation, withdrawn: this.#withdrawn})})
  }
  matches(reference: DeviceReference): boolean {
    return !this.#withdrawn && reference.package === this.package && reference.id === this.id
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
    this.#withdrawn = true
    this.#observation = next
  }
  protected requireAvailable(): void {
    if (this.#withdrawn || this.#observation.presence !== 'present') throw new Error('Selected device instance is unavailable; discover before starting new work')
    if (this.#observation.permission === 'denied') throw new Error('Device access was denied by its source environment')
  }
  #validate(value: DeviceObservation): DeviceObservation {
    value = capture(value, 65536) as DeviceObservation
    if (!Number.isSafeInteger(value.at) || value.at < 0 || typeof value.name !== 'string' || !value.name || value.name.length > 512
      || !['present', 'absent', 'unknown'].includes(value.presence) || !['unknown', 'denied', 'allowed'].includes(value.permission)
      || !['logical-endpoint', 'incarnation'].includes(value.continuity) || typeof value.detail !== 'string' || value.detail.length > 2048
      || value.locator !== undefined && (typeof value.locator !== 'string' || !value.locator || value.locator.length > 2048))
      throw new Error('Invalid device observation')
    return value
  }
}

// A supplier role, not a required Package superclass or another inventory owner.
export interface DeviceDiscovery {
  readonly id: string
  discover(signal: AbortSignal): Promise<DeviceInventory>
}
