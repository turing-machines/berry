import type {State} from '../machine/history/state.ts'
import type {ComponentManager} from '../machine/components.ts'
import type {SecretVault} from '../adapters/secrets/vault.ts'
import {isObject, mergeConfiguration} from '../utils/object.ts'

export type CredentialImport = Readonly<{component: string; name: string; destination: string; value: string}>

// A one-time distribution migration into the existing custody owner. Only the
// non-secret completion marker enters State; removal never reimports an env key.
export async function importCredentials(state: State, manager: ComponentManager, custody: SecretVault, entries: readonly CredentialImport[]): Promise<void> {
  for (const entry of entries) {
    const marker = await state.get('machine.component-credential-imports', entry.name)
    if (marker.version) continue
    const record = await manager.read(entry.component), selection = record.selection
    const effective = selection && mergeConfiguration(selection.package.defaults, selection.configuration)
    if (!selection || !isObject(effective) || effective.secret !== undefined) {
      await state.set('machine.component-credential-imports', entry.name, 0, {component: entry.component, name: entry.name, preservedSelection: true})
      continue
    }
    if (!(await custody.list()).some(item => item.name === entry.name))
      await custody.set(entry.name, entry.value, [entry.destination], 'Imported at host setup')
    await manager.select(record.id, record.version, {package: selection.package.id, revision: selection.package.revision,
      enabled: selection.enabled, dependencies: selection.dependencies, configuration: {...(isObject(selection.configuration) ? selection.configuration : {}), secret: entry.name}})
    await state.set('machine.component-credential-imports', entry.name, 0, {component: entry.component, name: entry.name})
  }
}
