import type {Value} from '../../runtime/memory/value.ts'
import {SecretVault} from '../../adapters/secrets/vault.ts'

// Controlled fixture convenience. Production consumers receive SecretResolver;
// test setup performs explicit reads before writes through the store's CAS API.
export async function secretVault(directory: string) {
  const store = await SecretVault.load('vault', directory)
  return Object.assign(store, {
    version: store.storeIdentity,
    async list() {return (await store.inspect()).entries},
    async use(name: string, destination: string, _source: Value | null) {
      const entry = await store.read(name)
      if (!entry?.uses.includes(destination)) throw new Error(`Secret ${name} is unavailable for destination ${destination}`)
      return {value: entry.value, version: entry.version}
    },
    async set(name: string, value: string, uses: readonly string[], hint = ''): Promise<void> {
      const snapshot = await store.inspect()
      await store.write(snapshot.revision, {action: snapshot.entries.some(entry => entry.name === name) ? 'replace' : 'create', name, entry: {value, uses, hint}})
    },
    async remove(name: string): Promise<void> {await store.write((await store.inspect()).revision, {action: 'remove', name})},
  })
}
