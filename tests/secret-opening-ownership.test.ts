import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {compose} from '../composition/compose.ts'
import {HostComponents} from '../composition/components.ts'
import {importCredentials} from '../composition/credential-import.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ComponentManager} from '../machine/components.ts'
import {Secrets, type SecretsSnapshot} from '../machine/secrets.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {BerryVaultComponent} from '../components/secrets/component.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'

async function fixture(t: {after(fn: () => Promise<void>): void}, packages: string[]) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-secret-opening-'))
  const workspace = join(directory, 'workspace'), state = join(directory, 'machine')
  await mkdir(workspace)
  const machine = await compose(new MemoryStore(), [], 1)
  const store = new SecretVault('vault', state + '.secrets')
  const host = await new HostComponents({workspace, state, environment: {}}, undefined,
    {packages: packages.map(pkg => ({package: pkg})), capabilities: ['machine.state.read']}).open()
  t.after(async () => {await host.close(); store.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  const bind = () => host.bind(machine, [], {version: 'fixture', entries: () => []})
  const administration = () => host.channels(machine).find(channel => channel.name === 'secrets')!
  return {machine, store, host, bind, administration}
}
const signal = () => AbortSignal.timeout(10000)

test('opening a selected store observes its items without authorizing machine references', async t => {
  const f = await fixture(t, ['berry/vault@1'])
  await f.store.write('absent', {action: 'create', name: 'retained', entry: {value: 'controlled-original', uses: ['process'], hint: ''}})
  const ciphertext = await readFile(join(f.store.directory, 'vault'))
  await f.bind()
  const observed = await f.administration().read(signal()) as SecretsSnapshot
  assert.equal(observed.stores[0]!.entries[0]!.name, 'retained')
  assert.deepEqual(observed.entries, [], 'Custody inventory is not a machine reference grant')
  await f.administration().send({action: 'bind', name: 'chosen', store: 'vault', identity: f.store.storeIdentity,
    item: 'retained', revision: observed.stores[0]!.revision}, signal())
  const selected = (await f.administration().read(signal()) as SecretsSnapshot).entries
  await f.host.release(f.machine); await f.bind()
  assert.deepEqual((await f.administration().read(signal()) as SecretsSnapshot).entries, selected)
  assert.deepEqual(await readFile(join(f.store.directory, 'vault')), ciphertext)
})

test('existing ciphertext cannot select an undeclared storage component during host opening', async t => {
  const f = await fixture(t, [])
  await f.store.write('absent', {action: 'create', name: 'retained', entry: {value: 'controlled-original', uses: ['process'], hint: ''}})
  await f.bind()
  const manager = new ComponentManager(f.machine.state!, [BerryVaultComponent.package])
  assert.equal((await manager.read('vault')).selection, null)
  assert.deepEqual((await f.administration().read(signal()) as SecretsSnapshot).stores, [])
  assert.equal((await f.store.read('retained'))!.value, 'controlled-original')
})

test('host opening preserves an explicitly imported name, exact reference and namespace', async t => {
  const f = await fixture(t, [])
  const manager = new ComponentManager(f.machine.state!, [BerryVaultComponent.package, OpenRouterComponent.package])
  await manager.initialize([BerryVaultComponent.package, OpenRouterComponent.package].map(pkg => ({id: pkg.id,
    selection: {package: pkg.id, revision: pkg.revision, enabled: true}})))
  await f.machine.state!.set('machine.secrets', 'namespace', 0, 'accepted-namespace')
  const secrets = new Secrets(f.machine.state!, 'accepted-namespace')
  secrets.admit('vault', 'Fixture Vault', f.store)
  await importCredentials(f.machine.state!, manager, secrets, [{component: 'openrouter', name: 'imported.openrouter',
    destination: 'model:openrouter', value: 'controlled-original'}])
  const entries = (await secrets.snapshot()).entries, reference = await secrets.reference('imported.openrouter')
  const selection = await manager.read('openrouter')
  await f.bind()
  assert.deepEqual((await f.administration().read(signal()) as SecretsSnapshot).entries, entries)
  assert.deepEqual(await secrets.reference('imported.openrouter'), reference)
  assert.equal((await f.machine.state!.get('machine.secrets', 'namespace')).value, 'accepted-namespace')
  assert.deepEqual(await manager.read('openrouter'), selection)
})
