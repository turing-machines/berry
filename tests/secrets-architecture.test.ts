import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, rm, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SecretVault} from '../components/secrets/vault.ts'
import {Secrets, type SecretStore, type SecretsSnapshot} from '../machine/secrets.ts'
import {SecretAdministration} from '../composition/secret-resource.ts'
import {importCredentials, credentialCandidates} from '../composition/credential-import.ts'
import {ComponentManager} from '../machine/components.ts'
import {Component, ComponentScope} from '../machine/component.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {HostComponents} from '../composition/components.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {readComponentPackage} from '../components/package.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import {secretNamespace} from '../composition/secret-migrations.ts'
import {address} from '../machine/memory/value.ts'
import {BerryVaultComponent} from '../components/secrets/component.ts'

async function fixture(t: {after(fn: () => Promise<void>): void}) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-secret-contract-'))
  const history = new MemoryStore(), machine = await compose(history, [], 1)
  const store = new SecretVault(join(directory, 'vault')), secrets = new Secrets(machine.state!, store.identity)
  secrets.admit('vault', 'Fixture Vault', store)
  t.after(async () => {await machine.close(); await rm(directory, {recursive: true, force: true})})
  return {directory, history, machine, store, secrets, admin: new SecretAdministration(secrets, new SystemClock())}
}
const signal = () => AbortSignal.timeout(10000)

test('a declarative package cannot claim a storage family without an implementation profile', () => {
  const memory = new Memory(), root = memory.put({implementation: 'component-v1', dependencies: [], capabilities: {}, services: {}, contracts: ['secret-store-v1']})
  assert.throws(() => readComponentPackage(packageBundle(exportBundle(memory, root), {name: 'independent/unsupported-store', version: '1'}), []), /do not provide custody/)
})

test('secret revisions fence stale edits, revocations, deletion and recreation without exposing a plaintext digest', async t => {
  const {store, secrets, admin, history} = await fixture(t)
  const name = 'shared', reference = {store: 'vault', identity: store.identity, item: name}
  await secrets.create(name, reference, (await store.inspect()).revision, {value: 'controlled-first', uses: ['process', 'model:router'], hint: ''})
  const stale = await secrets.snapshot(), revision = stale.entries[0]!.revision
  await secrets.change(name, revision, {value: 'controlled-rotated', uses: ['model:router'], hint: ''})
  await assert.rejects(admin.send({action: 'replace', name, revision, value: 'controlled-stale', uses: ['process'], hint: ''}, signal()), /version conflict/)
  await assert.rejects(admin.send({action: 'remove', name, revision}, signal()), /version conflict/)
  const resolver = secrets.resolver(['process', 'model:router'])
  await assert.rejects(resolver.use(name, 'process'), /unavailable/)
  assert.equal(await resolver.use(name, 'model:router'), 'controlled-rotated')
  const rotated = await secrets.snapshot()
  assert.notEqual(rotated.entries[0]!.revision, revision)
  await secrets.change(name, rotated.entries[0]!.revision, null)
  await secrets.create(name, reference, (await store.inspect()).revision, {value: 'controlled-first', uses: ['process'], hint: ''})
  await assert.rejects(admin.send({action: 'remove', name, revision}, signal()), /version conflict/)
  await assert.rejects(secrets.create(name, reference, (await store.inspect()).revision, {value: 'controlled-collision', uses: ['process'], hint: ''}), /already exists/)
  assert.ok(!JSON.stringify(await secrets.snapshot()).includes('controlled-'))
  assert.ok(!JSON.stringify(await Array.fromAsync(history.read())).includes('controlled-'))
})

test('references retain exact stores; read-only independent vendors and narrowed consumers share the same contract', async t => {
  const {secrets, store, machine} = await fixture(t)
  const remote: SecretStore = {identity: 'account-one', inspect: async () => ({revision: 'remote-one', entries: [{name: 'shared', uses: ['model:router'], hint: 'Remote'}]}),
    read: async name => name === 'shared' ? {value: 'controlled-remote', uses: ['model:router'], hint: 'Remote'} : null}
  secrets.admit('remote', 'Independent Vault', remote)
  await secrets.bind('remoteKey', {store: 'remote', identity: remote.identity, item: 'shared'})
  await secrets.create('localKey', {store: 'vault', identity: store.identity, item: 'shared'}, (await store.inspect()).revision, {value: 'controlled-local', uses: ['model:router'], hint: ''})
  const consumer = secrets.resolver(['model:router'], new Set(['remoteKey']))
  assert.deepEqual(Object.keys(consumer).sort(), ['use', 'version'])
  assert.equal(await consumer.use('remoteKey', 'model:router'), 'controlled-remote')
  await assert.rejects(consumer.use('localKey', 'model:router'), /scope/)
  await assert.rejects(consumer.use('remoteKey', 'process'), /scope/)
  const scoped = secrets.scoped([{name: 'remoteKey', destination: 'model:router'}, {name: 'localKey', destination: 'process'}])
  await assert.rejects(scoped.use('localKey', 'model:router'), /scope/, 'Selected pairs do not become a cross product')
  const manager = new ComponentManager(machine.state!, [{...OpenRouterComponent.package, id: 'router', defaults: {secret: 'remoteKey'}}])
  const inherited = await manager.select('router', 0, {package: 'router', revision: '2', enabled: true})
  assert.equal(await secrets.consumer(inherited).use('remoteKey', 'model:router'), 'controlled-remote')
  await assert.rejects(secrets.change('remoteKey', 'remote-one', null), /read-only/)
  secrets.withdraw('remote')
  secrets.admit('remote', 'Changed account', {...remote, identity: 'account-two'})
  await assert.rejects(consumer.use('remoteKey', 'model:router'), /not redirected/)
  await assert.rejects(secrets.bind('remoteKey', {store: 'remote', identity: 'account-two', item: 'shared'}), /another store/)
})

test('environment import refuses an unrelated stored name and never records the supplied value', async t => {
  const {machine, store, secrets, history} = await fixture(t)
  const manager = new ComponentManager(machine.state!, [OpenRouterComponent.package])
  await manager.select('openrouter', 0, {package: 'openrouter', revision: '2', enabled: true})
  await store.write((await store.inspect()).revision, {action: 'create', name: 'imported.openrouter', entry: {value: 'controlled-existing', uses: ['model:openrouter'], hint: ''}})
  await importCredentials(machine.state!, manager, secrets, [{component: 'openrouter', name: 'imported.openrouter', destination: 'model:openrouter', value: 'controlled-env'}])
  assert.equal((await manager.read('openrouter')).selection!.configuration, undefined)
  assert.equal((await store.read('imported.openrouter'))!.value, 'controlled-existing')
  assert.equal((await secrets.snapshot()).imports[0]!.status, 'conflict')
  assert.ok(!JSON.stringify(await Array.fromAsync(history.read())).includes('controlled-env'))
})

test('interrupted imports reconcile provenance once and cannot recreate a removed value', async t => {
  const {machine, store, secrets} = await fixture(t)
  const manager = new ComponentManager(machine.state!, [OpenRouterComponent.package])
  const installed = await manager.select('openrouter', 0, {package: 'openrouter', revision: '2', enabled: true})
  const reference = {store: 'vault', identity: store.identity, item: 'imported.openrouter'}
  const entry = {component: 'openrouter', name: reference.item, destination: 'model:openrouter', value: 'controlled-new-environment'}
  await machine.state!.set('machine.component-credential-imports', entry.name, 0, {status: 'pending', reference, origin: 'fixture-origin', selectedVersion: installed.version})
  await secrets.create(entry.name, reference, (await store.inspect()).revision, {value: 'controlled-original-import', uses: [entry.destination], hint: '', origin: 'fixture-origin'})
  await importCredentials(machine.state!, manager, secrets, [entry])
  assert.deepEqual((await manager.read('openrouter')).selection!.configuration, {secret: entry.name})
  assert.equal(await secrets.resolver([entry.destination]).use(entry.name, entry.destination), 'controlled-original-import')
  await secrets.change(entry.name, (await store.inspect()).revision, null)
  await importCredentials(machine.state!, manager, secrets, [entry])
  assert.equal((await secrets.snapshot()).entries.length, 0)
})

test('different approved environment candidates remain an explicit conflict with no credential dispatch', async t => {
  const {machine, secrets, store} = await fixture(t)
  const manager = new ComponentManager(machine.state!, [{...OpenRouterComponent.package,
    credentials: [{path: ['secret'], destination: 'model:{id}', environment: ['FIRST_KEY', 'SECOND_KEY']}]}])
  await manager.select('openrouter', 0, {package: 'openrouter', revision: '2', enabled: true})
  await importCredentials(machine.state!, manager, secrets, await credentialCandidates(manager, {FIRST_KEY: 'controlled-one', SECOND_KEY: 'controlled-two'}))
  assert.equal((await store.inspect()).entries.length, 0)
  assert.equal((await manager.read('openrouter')).selection!.configuration, undefined)
  assert.equal((await secrets.snapshot()).imports[0]!.status, 'conflict')
})

test('corrupted custody and an unfinished import leave authenticated management resources available', async t => {
  const {directory, store} = await fixture(t)
  const workspace = join(directory, 'workspace'), state = join(directory, 'machine')
  await mkdir(workspace)
  const local = new SecretVault(state + '.secrets')
  await local.write((await local.inspect()).revision, {action: 'create', name: 'fixture', entry: {value: 'controlled-corruption', uses: ['process'], hint: ''}})
  const bytes = await readFile(join(local.directory, 'vault')); bytes[bytes.length - 1]! ^= 1
  await writeFile(join(local.directory, 'vault'), bytes)
  const host = await new HostComponents({workspace, state, environment: {}, credentials: [{component: 'openrouter', name: 'imported.openrouter', destination: 'model:openrouter', value: 'controlled-env'}]},
    undefined, {packages: [{package: 'berry/openrouter@2'}, {package: 'berry/vault@1'}], capabilities: ['word-count']}).open()
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(async () => {await host.close(); await machine.close()})
  await host.bind(machine, [], {version: store.identity, entries: () => []})
  const resources = host.resources(machine)
  assert.ok(resources.some(resource => resource.name === 'components'))
  const snapshot = await resources.find(resource => resource.name === 'secrets')!.read(signal()) as SecretsSnapshot
  assert.equal(snapshot.stores[0]!.available, false)
  assert.equal(snapshot.imports[0]!.status, 'unavailable')
})

test('an independent storage component activates through the same scope and extending bootstrap preserves reverse cleanup', async () => {
  const events: string[] = []
  class Independent extends Component<ComponentContribution> {
    readonly values = new Map([['item', 'controlled-independent']])
    start(): ComponentContribution {events.push(this.id); return {secrets: {identity: 'independent-account', inspect: async () => ({revision: 'one', entries: [...this.values.keys()].map(name => ({name, uses: ['process'], hint: ''}))}),
      read: async name => this.values.has(name) ? {value: this.values.get(name)!, uses: ['process'], hint: ''} : null}}}
    override async close() {events.push('close:' + this.id)}
  }
  const storage = new Independent('external'), scope = new ComponentScope([storage])
  assert.equal((await scope.activate(storage)).secrets!.identity, 'independent-account')
  const dependent = new Independent('consumer', [storage])
  scope.add([dependent]); await scope.activate(dependent); await scope.close()
  assert.deepEqual(events, ['external', 'consumer', 'close:consumer', 'close:external'])
})

test('platform protection migrates the existing master key before removing plaintext and refuses weaker reopening', async t => {
  const {directory} = await fixture(t)
  const path = join(directory, 'protected'), plain = new SecretVault(path)
  await plain.write((await plain.inspect()).revision, {action: 'create', name: 'key', entry: {value: 'controlled-protected', uses: ['process'], hint: ''}})
  const rawKey = await readFile(join(path, 'key'))
  const sealed = new Map<string, Uint8Array>()
  const protection = {id: 'controlled-platform', async seal(key: Uint8Array) {const token = Buffer.from('sealed-' + sealed.size); sealed.set(token.toString(), Uint8Array.from(key)); return token},
    async open(value: Uint8Array) {const key = sealed.get(Buffer.from(value).toString()); if (!key) throw new Error('Unavailable platform identity'); return key}}
  const protectedVault = new SecretVault(path, protection)
  assert.equal((await protectedVault.read('key'))!.value, 'controlled-protected')
  await assert.rejects(readFile(join(path, 'key')), {code: 'ENOENT'})
  assert.equal((await readFile(join(path, 'key.sealed'))).includes(rawKey), false)
  await assert.rejects(new SecretVault(path).read('key'), /authenticated/)
  const reopened = new SecretVault(path, protection)
  assert.equal((await reopened.read('key'))!.value, 'controlled-protected')
  protectedVault.close()
  await assert.rejects(protectedVault.read('key'), /closed/)
})

test('missing ciphertext with a retained key is refused instead of creating an empty replacement', async t => {
  const {store, directory} = await fixture(t)
  await store.write((await store.inspect()).revision, {action: 'create', name: 'key', entry: {value: 'controlled-preserved', uses: ['process'], hint: ''}})
  const link = join(directory, 'redirected'); await symlink(store.directory, link, 'junction')
  await assert.rejects(new SecretVault(link).read('key'), /private regular directory/)
  await rm(join(store.directory, 'vault'))
  await assert.rejects(store.inspect(), /ciphertext is missing/)
  await assert.rejects(store.write('absent', {action: 'create', name: 'other', entry: {value: 'controlled-new', uses: ['process'], hint: ''}}), /ciphertext is missing/)
})

test('namespace migration preserves accepted empty custody and never resurrects a removed storage installation', async t => {
  const {directory, machine} = await fixture(t)
  const location = join(directory, 'state'), manager = new ComponentManager(machine.state!, [BerryVaultComponent.package])
  await manager.select('vault', 0, null)
  const namespace = await secretNamespace(machine.state!, manager, machine.id, location, true)
  assert.equal(namespace, address({implementation: 'sealed-secrets-v1', directory: location + '.secrets'}))
  const store = new SecretVault(location + '.secrets')
  await store.write('absent', {action: 'create', name: 'retained', entry: {value: 'controlled-retained', uses: ['process'], hint: ''}})
  assert.equal(await secretNamespace(machine.state!, manager, machine.id, location, true), namespace)
  assert.equal((await manager.read('vault')).selection, null)
  const second = await fixture(t), removed = new ComponentManager(second.machine.state!, [BerryVaultComponent.package])
  await removed.select('vault', 0, null)
  await secretNamespace(second.machine.state!, removed, second.machine.id, location, true)
  assert.equal((await removed.read('vault')).selection, null, 'First-time migration with retained ciphertext respects the tombstone')
  assert.equal((await store.read('retained'))!.value, 'controlled-retained')
  const empty = await fixture(t), emptyManager = new ComponentManager(empty.machine.state!, [BerryVaultComponent.package])
  await secretNamespace(empty.machine.state!, emptyManager, empty.machine.id, join(empty.directory, 'state'), true)
  assert.equal((await emptyManager.read('vault')).selection?.package.id, 'vault', 'An existing host retains its previous empty custody capability')
})

test('host construction admits an independent storage vendor, resolves a configured consumer and preserves refs after removal', async t => {
  const {directory, machine} = await fixture(t)
  const workspace = join(directory, 'workspace'); await mkdir(workspace)
  let reads = 0, closes = 0
  class RemoteStore extends Component<ComponentContribution> {
    static readonly package = {id: 'external-store', revision: 'one', dependencies: [], capabilities: [], contracts: ['secret-store-v1']}
    constructor(_host: unknown, record: {id: string}) {super(record.id)}
    start(): ComponentContribution {return {secrets: {identity: 'external-account', inspect: async () => ({revision: 'one', entries: [{name: 'token', uses: ['model:openrouter'], hint: 'External'}]}),
      read: async () => {reads++; return {value: 'controlled-external-model-key', uses: ['model:openrouter'], hint: 'External'}}}}}
    override async close() {closes++}
  }
  const host = await new HostComponents({workspace, state: join(directory, 'host'), environment: {}}, undefined,
    {packages: [{package: 'external-store@one'}, {package: 'berry/openrouter@2'}], capabilities: ['word-count']}, [], [], [RemoteStore]).open()
  t.after(() => host.close())
  await host.bind(machine, [], {version: 'fixture', entries: () => []})
  let resources = host.resources(machine)
  const admin = resources.find(resource => resource.name === 'secrets')!
  await admin.send({action: 'bind', name: 'selected', revision: 'one', store: 'external-store', identity: 'external-account', item: 'token'}, signal())
  const manager = new ComponentManager(machine.state!, [RemoteStore.package, OpenRouterComponent.package])
  const model = await manager.read('openrouter')
  await manager.select('openrouter', model.version, {package: 'openrouter', revision: '2', enabled: true, configuration: {secret: 'selected'}})
  await host.release(machine); await host.bind(machine, [], {version: 'fixture', entries: () => []})
  assert.equal(reads, 1)
  const original = await manager.read('external-store')
  await manager.select('external-store', original.version, null)
  await host.release(machine); await host.bind(machine, [], {version: 'fixture', entries: () => []})
  resources = host.resources(machine)
  const snapshot = await resources.find(resource => resource.name === 'secrets')!.read(signal()) as SecretsSnapshot
  assert.equal(snapshot.entries.find(entry => entry.name === 'selected')!.available, false)
  assert.equal(reads, 1, 'Removal never reads a replacement store')
  assert.equal(closes, 2)
})
