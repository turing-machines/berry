import type {Component} from '../machine/component.ts'
import type {ComponentPackage, ComponentRecord} from '../machine/components.ts'
import type {ComponentContribution} from './contracts.ts'
import type {Workspace} from '../adapters/workspace/workspace.ts'
import type {SecretVault} from '../adapters/secrets/vault.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {SandboxConfiguration} from './sandbox/contract.ts'
import type {ModelProvider} from '../machine/models/provider.ts'
import type {BindingContext} from './contracts.ts'

// Bootstrap facilities and host constraints are not installation preferences.
// They are explicit constructor dependencies and cannot be changed through UI.
export type ComponentHost = Readonly<{
  workspace?: Workspace
  secrets?: SecretVault
  clock: Clock
  environment: Readonly<Record<string, string>>
  state?: string
  sandbox?: SandboxConfiguration
  dockerEnvironment?: Readonly<Record<string, string>>
  browserEndpoint?: string
  permissions?: readonly string[]
  access?: BindingContext
}>

export interface ComponentType {
  readonly package: ComponentPackage
  readonly providers?: readonly ModelProvider[]
  new(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>): Component<ComponentContribution>
}
