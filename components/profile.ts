import type {Services} from '../machine/services.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import type {SecretResolver} from '../machine/secrets.ts'
import type {ComponentInstance} from '../machine/component.ts'
import type {Resource} from '../machine/resource.ts'
import type {ModelOperationResource} from '../machine/models/resource.ts'
import type {BindingContext} from './contracts.ts'

// value is the single declared callable. Additional resources are observations,
// never implicit model exports. Admission captures the value once.
export type ProfileCapability = ComponentInstance<Binding | ModelOperationResource> & Readonly<{resources?: readonly Resource[]; open?(): Promise<void>}>

// Supported host profiles are trusted implementations. Package data selects a
// profile and its public configuration; it never imports executable host code.
export type ComponentProfile = Readonly<{
  id: string
  validate(definition: Json): void
  credentials?(definition: Json, connections: Readonly<Record<string, Json>>): readonly Readonly<{name: string; destination: string}>[]
  bind(scope: Readonly<{component: string; id: string; identity: string}>, definition: Json, connections: Readonly<Record<string, Json>>, secrets: SecretResolver,
    ready: () => Promise<void>, access: BindingContext, configuration?: Json, service?: () => Promise<{services: Services; id: string}>): ProfileCapability | Promise<ProfileCapability>
}>
