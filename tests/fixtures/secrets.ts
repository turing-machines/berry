import type {Environment} from '../../machine/secrets.ts'
import {SecretVault as Vault} from '../../components/secrets/vault.ts'
import type {SecretResolver, SecretUse} from '../../machine/secrets.ts'
import {SecretUnavailable} from '../../machine/secrets.ts'
import {resolveEnvironment} from '../../adapters/secrets/environment.ts'

// Controlled fixture convenience. Production consumers receive SecretResolver;
// test setup performs explicit reads before writes through the store's CAS API.
export class SecretVault extends Vault implements SecretResolver {
  constructor(directory: string) {super('vault', directory)}
  get version() {return this.storeIdentity}
  async list() {return (await this.inspect()).entries}
  async use(name: string, destination: string): Promise<SecretUse> {
    const entry = await this.read(name)
    if (!entry?.uses.includes(destination)) throw new SecretUnavailable(`Secret ${name} is unavailable for destination ${destination}`)
    return {value: entry.value, version: entry.version}
  }
  async set(name: string, value: string, uses: readonly string[], hint = ''): Promise<void> {
    const snapshot = await this.inspect()
    await this.write(snapshot.revision, {action: snapshot.entries.some(entry => entry.name === name) ? 'replace' : 'create', name, entry: {value, uses, hint}})
  }
  async remove(name: string): Promise<void> {await this.write((await this.inspect()).revision, {action: 'remove', name})}
  environment(base: Readonly<Record<string, string>>, added: Environment = [], destination = 'process') {return resolveEnvironment(this, base, added, destination)}
}
