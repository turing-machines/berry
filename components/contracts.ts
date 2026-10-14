import type {SecretStore} from '../machine/secrets.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ComponentInstance} from '../machine/component.ts'
import type {StateValue} from '../machine/history/state.ts'
import type {BundleLimits} from '../machine/memory/bundle.ts'
import type {Json} from '../machine/memory/value.ts'
import type {Recipient} from '../machine/endpoint.ts'
import type {Message} from '../machine/ports/port.ts'
import type {ModelProvider} from '../machine/models/provider.ts'
import type {HostedServiceDriver} from '../machine/service-driver.ts'
import type {HostChannel} from '../server/channel.ts'
import type {ComponentView} from '../machine/ui/components.ts'
import type {Resource, ResourceObservation} from '../machine/resource.ts'
import type {CallAuthority} from '../machine/invocation-authority.ts'
import type {ToolDelegation} from '../machine/control/tool.ts'
import type {Target} from '../machine/control/call.ts'
import type {HistorySource} from '../machine/history-source.ts'

// Possible ownership is declarative; it supplies no implementation or access.
// A trailing * reserves a namespace whose exact names come from its supplier.
export type ComponentContributions = Readonly<{
  channels?: readonly string[]
  drivers?: readonly string[]
  providers?: readonly string[]
  models?: readonly string[]
  environment?: readonly string[]
}>

export interface ComponentContent {
  admit(bytes: Uint8Array): Promise<string>
  retain?(value: Json): Promise<string>
  export(root: string, limits?: BundleLimits): Promise<Uint8Array>
  value(root: string): Promise<Json>
}
export interface ComponentState {
  get(collection: string, key: string): Promise<StateValue>
  set(collection: string, key: string, version: number, value: Json, signal?: AbortSignal): Promise<StateValue>
  keys(collection: string, prefix?: string, after?: string, limit?: number): readonly string[]
}
export interface ComponentInputs {
  readonly delegation?: ToolDelegation
  authorize(recipient: Recipient, callId: string, authority?: CallAuthority['kind']): Promise<void>
  accept(scope: string, recipient: Recipient, message: Message, callId: string, authority?: CallAuthority['kind']): Promise<Readonly<{executionId: string; sequence?: number}>>
}

// Read the original public instance of an accepted call to this component.
// This is provenance, not authority to send input or read conversation content.
export type ComponentOrigin = (callId: string) => Promise<Readonly<{instance: string; execution: string}>>

// Host implementations receive the operations they use, never the Machine
// facade. State collections and input receipt identities are component-scoped.
// This interface is a dependency boundary, not a sandbox for host code.
export type BindingContext = Readonly<{machineId: string; content: ComponentContent; state: ComponentState; inputs: ComponentInputs; origin?: ComponentOrigin}>
export type BoundComponent = Readonly<{bindings: readonly Binding[]; resources?: readonly Resource[]; channels?: readonly HostChannel[];
  history?: HistorySource;
  // Reconstruct an exact accepted callable over this same owned lifetime.
  // Returning no binding refuses it; the host verifies the complete Target.
  bindingFor?(target: Target): Binding | undefined;
  resourceObservation?: ResourceObservation;
  observe?(signal: AbortSignal): Promise<Json>;
  refreshResources?(signal: AbortSignal): Promise<void>;
  scope?(id: string, connections: readonly string[]): Binding}>
export type ComponentContribution = Readonly<{
  resources?: readonly Resource[]
  resourceObservation?: ResourceObservation
  // Public, bounded facts from existing owners. Reading cannot open a resource,
  // refresh credentials, probe a provider or disclose configuration/secret values.
  observe?(signal: AbortSignal): Promise<Json>
  // Explicit read-only observation. It cannot acquire use, grant authority or
  // change the admitted executable contribution. The supplier keeps the inventory.
  refreshResources?(signal: AbortSignal): Promise<void>
  secrets?: SecretStore
  environment?: Readonly<Record<string, string>>
  views?: readonly ComponentView[]
  providers?: readonly ModelProvider[]
  bindings?: readonly Binding[]
  channels?: readonly HostChannel[]
  drivers?: readonly HostedServiceDriver[]
  scope?(id: string, connections: readonly string[]): Binding
  bind?(context: BindingContext): ComponentInstance<BoundComponent> | Promise<ComponentInstance<BoundComponent>>
}>
