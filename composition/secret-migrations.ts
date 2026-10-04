import {existsSync} from 'node:fs'
import {address} from '../machine/memory/value.ts'
import type {ComponentManager} from '../machine/components.ts'
import type {State} from '../machine/history/state.ts'
import type {Secrets} from '../machine/secrets.ts'

// Retain the prior namespace identity for accepted bindings. This is a bounded
// data migration, not a second implementation or a fallback credential source.
export async function secretNamespace(state: State, manager: ComponentManager, machineId: string, location?: string, previouslyConfigured = false): Promise<string> {
  const held = await state.get('machine.secrets', 'namespace')
  if (typeof held.value === 'string') return held.value
  const legacy = location && existsSync(location + '.secrets/vault')
  // Earlier hosts included the custody namespace in accepted bindings even when
  // no key had ever been saved and therefore no vault file existed yet.
  const version = location && (legacy || previouslyConfigured) ? address({implementation: 'sealed-secrets-v1', directory: location + '.secrets'}) : address({implementation: 'machine-secrets-v1', namespace: location ?? machineId})
  if (location && (legacy || previouslyConfigured) && !(await manager.read('vault')).version)
    await manager.select('vault', 0, {package: 'vault', revision: '1', enabled: true})
  await state.set('machine.secrets', 'namespace', held.version, version)
  return version
}

export async function migrateSecretReferences(state: State, secrets: Secrets): Promise<void> {
  const done = await state.get('machine.secrets', 'references-imported')
  if (done.version) return
  const local = (await secrets.snapshot()).stores.find(store => store.id === 'vault')
  if (!local?.available) return
  for (const entry of local.entries) await secrets.bind(entry.name, {store: local.id, identity: local.identity, item: entry.name})
  await state.set('machine.secrets', 'references-imported', 0, true)
}
