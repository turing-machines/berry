import type {State} from '../machine/history/state.ts'
import type {ComponentManager} from '../machine/components.ts'
import {Secrets, credentialImports, credentialName, type SecretReference} from '../machine/secrets.ts'
import {isObject, mergeConfiguration} from '../utils/object.ts'
import {randomUUID} from 'node:crypto'

export type CredentialImport = Readonly<{component: string; name: string; destination: string} & ({value: string} | {conflict: true})>

// A non-secret intent precedes custody dispatch. Reopening reconciles that exact
// intent, never imports the ambient value again after an uncertain first write.
export async function importCredentials(state: State, manager: ComponentManager, custody: Secrets, entries: readonly CredentialImport[]): Promise<void> {
  const previous = new Map<string, string>()
  let after = ''
  for (;;) {
    const keys = state.keys(credentialImports, '', after, 256)
    for (const key of keys) {
      const {value} = await state.get(credentialImports, key)
      if (isObject(value) && typeof value.component === 'string') previous.set(value.component, key)
    }
    if (keys.length < 256) break
    after = keys.at(-1)!
  }
  for (const candidate of entries) {
    // Import belongs to the component's setup, not its proposed display name.
    // A naming change must never resurrect an already consumed environment key.
    const entry = {...candidate, name: previous.get(candidate.component) ?? candidate.name}
    previous.set(entry.component, entry.name)
    let marker = await state.get(credentialImports, entry.name)
    if (marker.version && (!isObject(marker.value) || marker.value.status === undefined || ['complete', 'preserved'].includes(String(marker.value.status)))) continue
    const record = await manager.read(entry.component), selection = record.selection
    const effective = selection && mergeConfiguration(selection.package.defaults, selection.configuration)
    const finish = async (status: string, reason = '') => {
      marker = await state.set(credentialImports, entry.name, marker.version, {component: entry.component, name: entry.name, status, reason})
    }
    try {
      if (marker.version && isObject(marker.value) && marker.value.status !== 'pending') {
        if (isObject(effective) && typeof effective.secret === 'string' && await custody.inspect(effective.secret)) await finish('preserved')
        continue
      }
      if (!selection || !isObject(effective) || effective.secret !== undefined && effective.secret !== entry.name) {await finish('preserved'); continue}
      if (!marker.version && effective.secret !== undefined) {await finish('preserved'); continue}
      let reference: SecretReference, origin: string, selectedVersion: number
      if (marker.version) {
        const pending = marker.value as {reference: SecretReference; origin: string; selectedVersion: number}
        reference = pending.reference; origin = pending.origin; selectedVersion = pending.selectedVersion
        const stored = await custody.inspect(entry.name)
        if (!stored || stored.origin !== origin) {await finish('conflict', 'The interrupted import could not be matched to its original credential. Configure a saved reference explicitly.'); continue}
      } else {
        if ('conflict' in entry) {await finish('conflict', 'The approved environment sources contain different credentials. Select a saved reference explicitly.'); continue}
        const snapshot = await custody.snapshot(), store = snapshot.stores.find(item => item.id === 'vault')
        if (!store?.available || !store.writable) {await finish('unavailable', 'Initial credential import requires the selected writable Berry Vault. Open Secrets to configure storage.'); continue}
        if (await custody.reference(entry.name) || snapshot.entries.some(item => item.name === entry.name) || store.entries.some(item => item.name === entry.name)) {await finish('conflict', 'A credential already uses the import name. Select it explicitly or create a different name.'); continue}
        reference = {store: store.id, identity: store.identity, item: entry.name}; origin = randomUUID(); selectedVersion = record.version
        marker = await state.set(credentialImports, entry.name, 0, {component: entry.component, name: entry.name, status: 'pending', reference, origin, selectedVersion})
        await custody.create(entry.name, reference, store.revision, {value: entry.value, uses: [entry.destination], hint: 'Imported at host setup', origin})
      }
      if (effective.secret === entry.name) {await finish('complete'); continue}
      if (record.version !== selectedVersion) {await finish('conflict', 'Component settings changed during import. Select the saved credential explicitly.'); continue}
      await manager.select(record.id, record.version, {package: selection.package.id, revision: selection.package.revision,
        enabled: selection.enabled, dependencies: selection.dependencies, ...(selection.trusted === undefined ? {} : {trusted: selection.trusted}),
        configuration: {...(isObject(selection.configuration) ? selection.configuration : {}), secret: entry.name}})
      await finish('complete')
    } catch {
      // Do not echo vendor errors or ambient values. A failed/uncertain import
      // never prevents authenticated settings from opening and never retries IO.
      try {await finish('unavailable', 'Credential setup could not be confirmed. Inspect Secrets and component settings; the environment value will not be imported again automatically.')} catch {}
    }
  }
}

// Component metadata owns field meaning; the host supplies only approved source
// variables. Automatic setup never invents array accounts or component settings.
export async function credentialCandidates(manager: ComponentManager, environment: Readonly<Record<string, string>>): Promise<readonly CredentialImport[]> {
  const result: CredentialImport[] = []
  for (const record of await manager.list()) for (const field of record.selection?.package.credentials ?? []) {
    if (record.selection?.package.release || field.path.length !== 1 || field.path[0] !== 'secret') continue
    const candidates = (field.environment ?? []).flatMap(name => environment[name] ? [environment[name]!] : [])
    const name = credentialName(field.environment, record.id, record.selection!.package.id)
    if (candidates[0] && name) result.push({component: record.id, name, destination: field.destination.replaceAll('{id}', record.id),
      ...(new Set(candidates).size > 1 ? {conflict: true as const} : {value: candidates[0]})})
  }
  return result
}
