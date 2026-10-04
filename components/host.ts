import type {Component} from '../machine/component.ts'
import type {ComponentPackage, ComponentRecord} from '../machine/components.ts'
import type {ComponentContribution} from './contracts.ts'
import type {Workspace} from '../adapters/workspace/workspace.ts'
import type {SecretResolver, SecretKeyProtection} from '../machine/secrets.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {SandboxConfiguration} from './sandbox/contract.ts'
import type {ModelProvider} from '../machine/models/provider.ts'
import type {BindingContext} from './contracts.ts'

// Foundational host facilities plus a consumer-only, installation-scoped resolver.
// Storage implementations are selected and activated through ComponentScope.
export type ComponentHost = Readonly<{
  workspace?: Workspace
  secrets?: SecretResolver
  keyProtection?: SecretKeyProtection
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
