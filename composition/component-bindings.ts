import type {Binding} from '../machine/control/step.ts'
import type {Machine} from '../machine/machine.ts'
import type {ModelProvider} from '../machine/models/provider.ts'
import type {ModelOperationResource} from '../machine/models/resource.ts'
import type {ModelCatalog} from '../machine/models/catalog.ts'
import type {ConfiguredExecutions} from './communication.ts'
import type {HostConfiguration} from './machine-config.ts'
import type {AudioAttachments} from '../machine/audio-attachment.ts'
import type {Target} from '../machine/control/call.ts'

// The installed app's declaration, by its root, read only when the machine
// has not yet followed it.
export type Declared = Readonly<{distribution: string; packages: () => HostConfiguration['packages']}>

// A preflight and the real machine have different owners. Releasing one must
// never close the shared host components or another machine's bound resources.
export interface MachineComponents {
  bind(machine: Machine, grants: readonly string[], configured: ConfiguredExecutions, configuration?: HostConfiguration,
    restored?: () => void | Promise<void>, supplied?: (bindings: readonly Binding[]) => void, declared?: Declared): readonly Binding[] | Promise<readonly Binding[]>
  // Stateful component selection must use the actual restored machine, never
  // an empty speculative owner whose defaults could activate removed resources.
  managed?: true
  validate?(capabilities: readonly string[], entry: string | undefined): void
  activeProviders?(machine: Machine): readonly ModelProvider[]
  admittedModels?(machine: Machine): readonly ModelOperationResource[]
  audioAttachments?(machine: Machine): AudioAttachments | undefined
  observeModels?(machine: Machine, catalog: ModelCatalog): void
  unavailable?(machine: Machine): readonly string[]
  environment?(machine: Machine): ReadonlyMap<string, string>
  permissions?(machine: Machine): readonly string[] | Promise<readonly string[]>
  bindingsFor?(machine: Machine, bindings: readonly Binding[], expected: readonly Target[]): readonly Binding[]
  release?(machine: Machine): Promise<void>
}
