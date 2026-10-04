import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import type {SecretResolver} from '../machine/secrets.ts'
import type {ComponentInstance} from '../machine/component.ts'

// Supported host profiles are trusted implementations. Package data selects a
// profile and its public configuration; it never imports executable host code.
export type ComponentProfile = Readonly<{
  id: string
  validate(definition: Json): void
  credentials?(definition: Json, connections: Readonly<Record<string, Json>>): readonly Readonly<{name: string; destination: string}>[]
  bind(name: string, definition: Json, connections: Readonly<Record<string, Json>>, secrets: SecretResolver,
    ready: () => Promise<void>, configuration?: Json): ComponentInstance<Binding>
}>
