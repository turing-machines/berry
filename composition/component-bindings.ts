import type {Binding} from '../machine/control/step.ts'
import type {Machine} from '../machine/machine.ts'
import type {ModelProvider} from '../machine/models/provider.ts'
import type {ConfiguredExecutions} from './communication.ts'
import type {HostConfiguration} from './distribution.ts'

// A preflight and the real machine have different owners. Releasing one must
// never close the shared host components or another machine's bound resources.
export interface MachineComponents {
  bind(machine: Machine, grants: readonly string[], configured: ConfiguredExecutions, configuration?: HostConfiguration): readonly Binding[] | Promise<readonly Binding[]>
  providers?: readonly ModelProvider[]
  // Stateful component selection must use the actual restored machine, never
  // an empty speculative owner whose defaults could activate removed resources.
  managed?: true
  validate?(capabilities: readonly string[], entry: string | undefined): void
  activeProviders?(machine: Machine): readonly ModelProvider[]
  unavailable?(machine: Machine): readonly string[]
  environment?(machine: Machine): ReadonlyMap<string, string>
  permissions?(machine: Machine): readonly string[]
  release?(machine: Machine): Promise<void>
}
