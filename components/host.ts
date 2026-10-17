import type {Services} from '../machine/services.ts'
import type {Component} from '../machine/component.ts'
import type {ComponentPackage, ComponentRecord} from '../machine/components.ts'
import type {ComponentContribution, ComponentContributions} from './contracts.ts'
import type {Workspace} from '../adapters/workspace/workspace.ts'
import type {SecretResolver, SecretKeyProtection, ManagedCredentials} from '../machine/secrets.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {SandboxConfiguration} from './sandbox/contract.ts'
import type {SandboxEndpoint} from '../adapters/sandbox/connection.ts'
import type {BindingContext} from './contracts.ts'
import type {AccountModels} from './models/account.ts'

// Foundational host facilities and an installation-scoped secret resolver.
// Explicit managed credential fields may also receive narrowly scoped mutation.
// Storage implementations are selected and activated through ComponentScope.
export type ComponentHost = Readonly<{
  // Account custody supplies only the enrolled machine credential. Human
  // sessions and provider keys never enter installed capability components.
  accountConnection?(): Promise<Readonly<{identity: string; origin: string; accountId: string; enrollmentId: string;
    credential(signal: AbortSignal): Promise<string>}> | undefined>
  // Cloud models the account opens, as saved at opening. Model components
  // route a supplier model through it only when they hold no key of their own.
  accountModels?(): AccountModels | undefined
  // What a component supplies is fixed for one opening. It asks for the next
  // one when account resources it could not reach become available.
  reopenRequired?(): void
  workspace?: Workspace
  secrets?: SecretResolver
  credentials?: ManagedCredentials
  keyProtection?: SecretKeyProtection
  clock: Clock
  environment: Readonly<Record<string, string>>
  state?: string
  sandbox?: SandboxConfiguration
  // A hosted machine's isolated execution. When present, no component of this
  // machine launches a native program in the host's own process tree.
  sandboxEndpoint?: SandboxEndpoint
  dockerEnvironment?: Readonly<Record<string, string>>
  browserEndpoint?: string
  permissions?: readonly string[]
  access?: BindingContext
  // Service drivers are assembled after component activation. Connections open
  // with the host lifecycle, after this owner becomes available.
  services?: () => Services
}>

export interface ComponentType {
  readonly package: ComponentPackage
  readonly contributes?: ComponentContributions
  new(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>): Component<ComponentContribution>
}

// Metadata is available before implementation code. Loading resolves one exact
// trusted source; ComponentScope continues to own activation and cleanup.
export type ComponentSource = Readonly<{
  package: ComponentPackage
  contributes?: ComponentContributions
  load(): Promise<ComponentType>
}>
