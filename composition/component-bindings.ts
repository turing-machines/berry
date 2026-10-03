import type {Binding} from '../machine/control/step.ts'
import type {Machine} from '../machine/machine.ts'
import type {ModelProvider} from './model-provider.ts'
import type {Resource} from '../server/resource.ts'
import type {ConfiguredExecutions} from './communication.ts'
import type {ComponentInstance} from './component.ts'

export type BindingContext = Readonly<{machine: Machine; grants: readonly string[]; configured: ConfiguredExecutions}>
export type BoundComponent = Readonly<{bindings: readonly Binding[]; resources?: readonly Resource[];
  scope?(id: string, connections: readonly string[]): Binding}>
export type ComponentContribution = Readonly<{
  bindings?: readonly Binding[]
  // Host-wide surfaces are borrowed by attached machines. The component's close
  // owns their cleanup; closing one machine does not dispose a shared surface.
  resources?: readonly Resource[]
  providers?: readonly ModelProvider[]
  scope?(id: string, connections: readonly string[]): Binding
  bind?(context: BindingContext): ComponentInstance<BoundComponent> | Promise<ComponentInstance<BoundComponent>>
}>

// A preflight and the real machine have different owners. Releasing one must
// never close the shared host components or another machine's bound resources.
export type MachineBindingFactory = ((machine: Machine, grants: readonly string[], configured: ConfiguredExecutions) => readonly Binding[] | Promise<readonly Binding[]>) & {
  providers?: readonly ModelProvider[]
  release?(machine: Machine): Promise<void>
}
