import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import type {SecretVault} from '../adapters/secrets/vault.ts'
import type {ComponentInstance} from '../machine/component.ts'

// Supported host profiles are trusted implementations. Package data selects a
// profile and its public configuration; it never imports executable host code.
export type ComponentProfile = Readonly<{
  id: string
  validate(definition: Json): void
  bind(name: string, definition: Json, connections: Readonly<Record<string, Json>>, secrets: SecretVault,
    ready: () => Promise<void>, configuration?: Json): ComponentInstance<Binding>
}>
