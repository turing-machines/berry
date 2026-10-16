import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, rm, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SecretVault} from '../components/secrets/vault.ts'
import {Secrets, SecretStore, type SecretsSnapshot} from '../machine/secrets.ts'
import {Resource} from '../machine/resource.ts'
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
import {address} from '../machine/memory/value.ts'
import {BerryVaultComponent} from '../components/secrets/component.ts'

async function fixture(t: {after(fn: () => Promise<void>): void}) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-secret-contract-'))
  const history = new MemoryStore(), machine = await compose(history, [], 1)
  const store = new SecretVault('vault', join(directory, 'vault')), secrets = new Secrets(machine.state!, store.storeIdentity)
  secrets.admit('vault', 'Fixture Vault', store)
  t.after(async () => {await machine.close(); await rm(directory, {recursive: true, force: true})})
  return {directory, history, machine, store, secrets, admin: new SecretAdministration(secrets, new SystemClock())}
}
const signal = () => AbortSignal.timeout(10000)

test('managed custody admits only declared pairs and preserves grants with stale value and store fencing', async t => {
  const {machine, secrets, store, history} = await fixture(t)
  const manager = new ComponentManager(machine.state!, [OpenRouterComponent.package])
  const destination = 'cloud:cloud', name = 'BERRY_CLOUD'
  const custody = secrets.manage('Berry Account', [{name, destination}])
  const selected = () => store.inspect().then(value => ({store: 'vault', identity: store.storeIdentity, revision: value.revision}))
  assert.equal(await custody.read(name, destination), null)
  await assert.rejects(custody.create('another', destination, await selected(), 'controlled-value'), /outside/)
  await assert.rejects(custody.create(name, 'cloud:another', await selected(), 'controlled-value'), /outside/)
  const ordinary = secrets.managed(await manager.select('router', 0, {package: 'openrouter', revision: '2', enabled: true}))
  await assert.rejects(ordinary.create('OPENROUTER_API_KEY', 'model:router', await selected(), 'controlled-value'), /outside/)
  await custody.create(name, destination, await selected(), 'controlled-first')
  const original = (await custody.read(name, destination))!
  assert.deepEqual((await secrets.inspect(name))!.uses, [destination])
  await secrets.change(name, original.revision, {value: 'controlled-first', uses: [destination, 'process'], hint: 'Human hint', origin: 'fixture'})
  await assert.rejects(custody.replace(name, destination, original, 'controlled-stale'), /changed/)
  const observed = (await custody.read(name, destination))!
  await custody.replace(name, destination, observed, 'controlled-rotated')
  const rotated = (await custody.read(name, destination))!
  assert.notEqual(rotated.version, original.version)
  assert.deepEqual((await store.read(name))!.uses, [destination, 'process'])
  assert.equal((await store.read(name))!.hint, 'Human hint')
  assert.equal((await store.read(name))!.origin, 'fixture')
  await secrets.change(name, rotated.revision, {value: 'controlled-rotated', uses: ['process'], hint: ''})
  await assert.rejects(custody.read(name, destination), /unavailable/)
  await assert.rejects(custody.replace(name, destination, rotated, 'controlled-denied'), /unavailable/)
  await secrets.change(name, (await store.inspect()).revision, null)
  assert.equal(await custody.read(name, destination), null)
  await assert.rejects(custody.replace(name, destination, rotated, 'controlled-recreated'), /changed/)
  secrets.withdraw('vault')
  await assert.rejects(custody.read(name, destination), /not redirected/)
  assert.ok(!JSON.stringify(await Array.fromAsync(history.read())).includes('controlled-'))
  assert.ok(!(await readFile(join(store.directory, 'vault'), 'utf8')).includes('controlled-'))
})

test('a declarative package cannot claim a storage family without an implementation profile', () => {
  const memory = new Memory(), root = memory.put({implementation: 'component-v1', dependencies: [], capabilities: {}, services: {}, contracts: ['secret-store-v1']})
  assert.throws(() => readComponentPackage(packageBundle(exportBundle(memory, root), {name: 'independent/unsupported-store', version: '1'}), []), /do not provide custody/)
})

test('store resources separate installation scope from retained custody and release without deleting data', async t => {
  const {store, secrets} = await fixture(t)
  assert.ok(store instanceof Resource)
  assert.equal(store instanceof Component, false)
  assert.deepEqual(store.interfaces, [{name: 'berry.secret-store', version: 1}])
  assert.ok(Object.isFrozen(store.interfaces) && Object.isFrozen(store.interfaces[0]))
  const original = address({implementation: 'sealed-secrets-v1', directory: store.directory})
  assert.equal(store.storeIdentity, original, 'Existing references retain their exact custody namespace')
  const reference = {store: 'vault', identity: original, item: 'retained'}
  await secrets.create('retained', reference, (await store.inspect()).revision, {value: 'controlled-retained', uses: ['process'], hint: ''})
  const ciphertext = await readFile(join(store.directory, 'vault'))
  const reopened = new SecretVault('vault', store.directory), another = new SecretVault('other-installation', store.directory)
  assert.equal(reopened.identity, store.identity)
  assert.notEqual(another.identity, store.identity)
  assert.equal(another.storeIdentity, store.storeIdentity)
  assert.throws(() => secrets.admit('wrong-installation', 'Wrong', another), /Invalid/)
  secrets.withdraw('vault'); store.close()
  await assert.rejects(store.read('retained'), /closed/)
  await assert.rejects(secrets.resolver(['process']).use('retained', 'process'), /not redirected/)
  secrets.admit('vault', 'Reopened vault', reopened)
  assert.equal((await secrets.resolver(['process']).use('retained', 'process')).value, 'controlled-retained')
  assert.deepEqual(await secrets.reference('retained'), reference)
  assert.deepEqual(await readFile(join(store.directory, 'vault')), ciphertext)
  reopened.close(); another.close()
})

test('custody scope is stable across writes while value revisions track credential and key changes', async t => {
  const {store, secrets} = await fixture(t)
  const scope = store.identity, namespace = store.storeIdentity
  const reference = {store: 'vault', identity: namespace, item: 'key'}
  await secrets.create('key', reference, (await store.inspect()).revision, {value: 'controlled-original', uses: ['process'], hint: ''})
  const original = (await store.read('key'))!.version
  await store.write((await store.inspect()).revision, {action: 'create', name: 'unrelated', entry: {value: 'controlled-other', uses: ['process'], hint: ''}})
  assert.equal((await store.read('key'))!.version, original)
  await secrets.change('key', (await store.inspect()).revision, {value: 'controlled-rotated', uses: ['process'], hint: ''})
  assert.notEqual((await store.read('key'))!.version, original)
  assert.equal(store.identity, scope)
  assert.equal(store.storeIdentity, namespace)

  // A reused locator cannot attest custody continuity. A new vault key changes
  // the private value version even when its namespace and plaintext match.
  store.close()
  await rm(store.directory, {recursive: true})
  const replacement = new SecretVault('vault', store.directory)
  t.after(async () => replacement.close())
  await replacement.write('absent', {action: 'create', name: 'key', entry: {value: 'controlled-original', uses: ['process'], hint: ''}})
  assert.equal(replacement.identity, scope)
  assert.equal(replacement.storeIdentity, namespace)
  assert.notEqual((await replacement.read('key'))!.version, original)
  assert.deepEqual(await secrets.reference('key'), reference)
})

test('secret revisions fence stale edits, revocations, deletion and recreation without exposing a plaintext digest', async t => {
  const {store, secrets, admin, history} = await fixture(t)
  const name = 'shared', reference = {store: 'vault', identity: store.storeIdentity, item: name}
  await secrets.create(name, reference, (await store.inspect()).revision, {value: 'controlled-first', uses: ['process', 'model:router'], hint: ''})
  const stale = await secrets.snapshot(), revision = stale.entries[0]!.revision
  await secrets.change(name, revision, {value: 'controlled-rotated', uses: ['model:router'], hint: ''})
  await assert.rejects(admin.send({action: 'replace', id: name, revision, value: 'controlled-stale', uses: ['process'], hint: ''}, signal()), /version conflict/)
  await assert.rejects(admin.send({action: 'remove', id: name, revision}, signal()), /version conflict/)
  const resolver = secrets.resolver(['process', 'model:router'])
  await assert.rejects(resolver.use(name, 'process'), /unavailable/)
  assert.equal((await resolver.use(name, 'model:router')).value, 'controlled-rotated')
  const rotated = await secrets.snapshot()
  assert.notEqual(rotated.entries[0]!.revision, revision)
  await secrets.change(name, rotated.entries[0]!.revision, null)
  await secrets.create(name, reference, (await store.inspect()).revision, {value: 'controlled-first', uses: ['process'], hint: ''})
  await assert.rejects(admin.send({action: 'remove', id: name, revision}, signal()), /version conflict/)
  await assert.rejects(secrets.create(name, reference, (await store.inspect()).revision, {value: 'controlled-collision', uses: ['process'], hint: ''}), /already exists/)
  assert.ok(!JSON.stringify(await secrets.snapshot()).includes('controlled-'))
  assert.ok(!JSON.stringify(await Array.fromAsync(history.read())).includes('controlled-'))
})

test('references retain exact stores; read-only independent vendors and narrowed consumers share the same contract', async t => {
  const {secrets, store, machine} = await fixture(t)
  class IndependentStore extends SecretStore {
    constructor(identity: string) {super('remote', 'account', identity)}
    async inspect() {return {revision: 'remote-one', entries: [{name: 'shared', uses: ['model:router'], hint: 'Remote'}]}}
    async read(name: string) {return name === 'shared' ? {value: 'controlled-remote', version: 'remote-value-one', uses: ['model:router'], hint: 'Remote'} : null}
  }
  const remote = new IndependentStore('account-one')
  secrets.admit('remote', 'Independent Vault', remote)
  await secrets.bind('remoteKey', {store: 'remote', identity: remote.storeIdentity, item: 'shared'})
  await secrets.create('localKey', {store: 'vault', identity: store.storeIdentity, item: 'shared'}, (await store.inspect()).revision, {value: 'controlled-local', uses: ['model:router'], hint: ''})
  const consumer = secrets.resolver(['model:router'], new Set(['remoteKey']))
  assert.deepEqual(Object.keys(consumer).sort(), ['use', 'version'])
  assert.equal((await consumer.use('remoteKey', 'model:router')).value, 'controlled-remote')
  await assert.rejects(consumer.use('localKey', 'model:router'), /scope/)
  await assert.rejects(consumer.use('remoteKey', 'process'), /scope/)
  const scoped = secrets.scoped([{name: 'remoteKey', destination: 'model:router'}, {name: 'localKey', destination: 'process'}])
  await assert.rejects(scoped.use('localKey', 'model:router'), /scope/, 'Selected pairs do not become a cross product')
  const manager = new ComponentManager(machine.state!, [{...OpenRouterComponent.package, id: 'router', defaults: {secret: 'remoteKey'}}])
  const inherited = await manager.select('router', 0, {package: 'router', revision: '2', enabled: true})
  assert.equal((await secrets.consumer(inherited).use('remoteKey', 'model:router')).value, 'controlled-remote')
  await assert.rejects(secrets.change('remoteKey', 'remote-one', null), /read-only/)
  secrets.withdraw('remote')
  secrets.admit('remote', 'Changed account', new IndependentStore('account-two'))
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
  const reference = {store: 'vault', identity: store.storeIdentity, item: 'imported.openrouter'}
  const entry = {component: 'openrouter', name: reference.item, destination: 'model:openrouter', value: 'controlled-new-environment'}
  await machine.state!.set('machine.component-credential-imports', entry.name, 0, {status: 'pending', reference, origin: 'fixture-origin', selectedVersion: installed.version})
  await secrets.create(entry.name, reference, (await store.inspect()).revision, {value: 'controlled-original-import', uses: [entry.destination], hint: '', origin: 'fixture-origin'})
  await importCredentials(machine.state!, manager, secrets, [entry])
  assert.deepEqual((await manager.read('openrouter')).selection!.configuration, {secret: entry.name})
  assert.equal((await secrets.resolver([entry.destination]).use(entry.name, entry.destination)).value, 'controlled-original-import')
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

test('initial credential names follow package environment declarations and distinguish named installations', async t => {
  const {machine, secrets} = await fixture(t)
  const manager = new ComponentManager(machine.state!, [OpenRouterComponent.package])
  await manager.select('openrouter', 0, {package: 'openrouter', revision: '2', enabled: true})
  await manager.select('work-router', 0, {package: 'openrouter', revision: '2', enabled: true})
  const candidates = await credentialCandidates(manager, {OPENROUTER_API_KEY: 'controlled-setup'})
  assert.deepEqual(candidates.map(entry => entry.name), ['OPENROUTER_API_KEY', 'OPENROUTER_API_KEY_WORK_ROUTER'])
  await importCredentials(machine.state!, manager, secrets, candidates)
  assert.deepEqual((await secrets.snapshot()).entries.map(entry => ({id: entry.id, name: entry.name})),
    candidates.map(entry => ({id: entry.name, name: entry.name})))
  assert.equal((await secrets.consumer(await manager.read('work-router')).use('OPENROUTER_API_KEY_WORK_ROUTER', 'model:work-router')).value, 'controlled-setup')
})

test('explicit renaming preserves custody, exact component selections and existing consumer references', async t => {
  const {machine, secrets, store, admin, history} = await fixture(t)
  const manager = new ComponentManager(machine.state!, [OpenRouterComponent.package])
  await manager.select('openrouter', 0, {package: 'openrouter', revision: '2', enabled: true})
  const original = {component: 'openrouter', name: 'imported.openrouter', destination: 'model:openrouter', value: 'controlled-original'}
  await importCredentials(machine.state!, manager, secrets, [original])
  const selected = await manager.read('openrouter'), resolver = secrets.consumer(selected), reference = await secrets.reference(original.name)
  const ciphertext = await readFile(join(store.directory, 'vault')), revision = (await store.inspect()).revision
  await secrets.rename(original.name, 'OPENROUTER_API_KEY')
  const [entry] = (await secrets.snapshot()).entries
  assert.equal(entry!.name, 'OPENROUTER_API_KEY')
  assert.equal(entry!.id, original.name)
  assert.deepEqual(await secrets.reference(entry!.id), reference)
  assert.equal(await secrets.reference(entry!.name), null, 'The new display name is not an alternative resolution path')
  assert.deepEqual(await manager.read('openrouter'), selected)
  assert.deepEqual(await readFile(join(store.directory, 'vault')), ciphertext)
  assert.equal((await store.inspect()).revision, revision)
  assert.equal((await resolver.use(entry!.id, original.destination)).value, original.value)
  await assert.rejects(admin.send({action: 'remove', name: entry!.name, revision: entry!.revision}, signal()), /immutable reference ID/)
  await admin.send({action: 'replace', id: entry!.id, revision: entry!.revision, value: 'controlled-rotation', uses: entry!.uses, hint: 'Updated'}, signal())
  assert.equal((await resolver.use(entry!.id, original.destination)).value, 'controlled-rotation')
  assert.equal((await secrets.snapshot()).entries[0]!.name, 'OPENROUTER_API_KEY')
  const current = (await secrets.snapshot()).entries[0]!
  await admin.send({action: 'remove', id: current.id, revision: current.revision}, signal())
  await manager.select('openrouter', selected.version, {package: 'openrouter', revision: '2', enabled: true, configuration: {}})
  await importCredentials(machine.state!, manager, secrets, await credentialCandidates(manager, {OPENROUTER_API_KEY: 'controlled-new-environment'}))
  assert.deepEqual((await secrets.snapshot()).entries, [])
  assert.equal((await store.inspect()).entries.length, 0, 'A renamed or removed import cannot consume the environment again')
  assert.ok(!JSON.stringify(await Array.fromAsync(history.read())).includes('controlled-'))
})

test('renaming refuses collisions and does not rewrite custom names or create duplicate aliases', async t => {
  const {secrets, store} = await fixture(t)
  for (const name of ['OPENROUTER_API_KEY', 'imported.custom', 'WORK_TOKEN'])
    await secrets.create(name, {store: 'vault', identity: store.storeIdentity, item: name}, (await store.inspect()).revision,
      {value: 'controlled-name-test', uses: ['process'], hint: ''})
  assert.ok((await secrets.snapshot()).entries.some(entry => entry.name === 'imported.custom'), 'User-authored names are not guessed from a prefix')
  await assert.rejects(secrets.rename('WORK_TOKEN', 'OPENROUTER_API_KEY'), /already reserved/)
  await secrets.rename('WORK_TOKEN', 'WORK_API_TOKEN')
  await assert.rejects(secrets.create('WORK_API_TOKEN', {store: 'vault', identity: store.storeIdentity, item: 'WORK_API_TOKEN'}, (await store.inspect()).revision,
    {value: 'controlled-collision', uses: ['process'], hint: ''}), /already reserved/)
  assert.equal((await store.inspect()).entries.length, 3)
  assert.deepEqual((await secrets.snapshot()).entries.map(entry => entry.name).sort(), ['OPENROUTER_API_KEY', 'WORK_API_TOKEN', 'imported.custom'].sort())
})

test('a pending original import reconciles its exact value after the naming convention changes', async t => {
  const {machine, secrets, store} = await fixture(t)
  const manager = new ComponentManager(machine.state!, [OpenRouterComponent.package])
  const selected = await manager.select('openrouter', 0, {package: 'openrouter', revision: '2', enabled: true})
  const name = 'imported.openrouter', reference = {store: 'vault', identity: store.storeIdentity, item: name}
  await machine.state!.set('machine.component-credential-imports', name, 0, {component: 'openrouter', name,
    status: 'pending', origin: 'original-intent', selectedVersion: selected.version, reference})
  await secrets.create(name, reference, (await store.inspect()).revision, {value: 'controlled-original', uses: ['model:openrouter'], hint: 'Imported at host setup', origin: 'original-intent'})
  await importCredentials(machine.state!, manager, secrets, await credentialCandidates(manager, {OPENROUTER_API_KEY: 'controlled-changed-env'}))
  assert.equal((await secrets.snapshot()).entries.length, 1)
  assert.equal((await secrets.snapshot()).entries[0]!.name, name)
  assert.equal((await secrets.consumer(await manager.read('openrouter')).use(name, 'model:openrouter')).value, 'controlled-original')
})

test('corrupted custody and an unfinished import leave authenticated management resources available', async t => {
  const {directory, store} = await fixture(t)
  const workspace = join(directory, 'workspace'), state = join(directory, 'machine')
  await mkdir(workspace)
  const local = new SecretVault('vault', state + '.secrets')
  await local.write((await local.inspect()).revision, {action: 'create', name: 'fixture', entry: {value: 'controlled-corruption', uses: ['process'], hint: ''}})
  const bytes = await readFile(join(local.directory, 'vault')); bytes[bytes.length - 1]! ^= 1
  await writeFile(join(local.directory, 'vault'), bytes)
  const host = await new HostComponents({workspace, state, environment: {}, credentials: [{component: 'openrouter', name: 'imported.openrouter', destination: 'model:openrouter', value: 'controlled-env'}]},
    undefined, {packages: [{package: 'berry/openrouter@2'}, {package: 'berry/vault@1'}], capabilities: ['machine.state.read']}).open()
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(async () => {await host.close(); await machine.close()})
  await host.bind(machine, [], {version: store.storeIdentity, entries: () => []})
  const resources = host.channels(machine)
  assert.ok(resources.some(resource => resource.name === 'components'))
  const snapshot = await resources.find(resource => resource.name === 'secrets')!.read(signal()) as SecretsSnapshot
  assert.equal(snapshot.stores[0]!.available, false)
  assert.equal(snapshot.imports[0]!.status, 'unavailable')
})

test('an independent storage component activates through the same scope and extending bootstrap preserves reverse cleanup', async () => {
  const events: string[] = []
  class IndependentStore extends SecretStore {
    readonly values = new Map([['item', 'controlled-independent']])
    constructor(component: string) {super(component, 'store', 'independent-account')}
    async inspect() {return {revision: 'one', entries: [...this.values.keys()].map(name => ({name, uses: ['process'], hint: ''}))}}
    async read(name: string) {return this.values.has(name) ? {value: this.values.get(name)!, version: 'controlled-value-one', uses: ['process'], hint: ''} : null}
  }
  class Independent extends Component<ComponentContribution> {
    start(): ComponentContribution {events.push(this.id); const resource = new IndependentStore(this.id); return {secrets: resource, resources: [resource]}}
    override async close() {events.push('close:' + this.id)}
  }
  const storage = new Independent('external'), scope = new ComponentScope([storage])
  const contribution = await scope.activate(storage)
  assert.ok(contribution.secrets instanceof Resource)
  assert.equal(contribution.secrets!.storeIdentity, 'independent-account')
  assert.equal(contribution.secrets, contribution.resources![0])
  const dependent = new Independent('consumer', [storage])
  scope.add([dependent]); await scope.activate(dependent); await scope.close()
  assert.deepEqual(events, ['external', 'consumer', 'close:consumer', 'close:external'])
})

test('platform protection migrates the existing master key before removing plaintext and refuses weaker reopening', async t => {
  const {directory} = await fixture(t)
  const path = join(directory, 'protected'), plain = new SecretVault('vault', path)
  await plain.write((await plain.inspect()).revision, {action: 'create', name: 'key', entry: {value: 'controlled-protected', uses: ['process'], hint: ''}})
  const rawKey = await readFile(join(path, 'key'))
  const sealed = new Map<string, Uint8Array>()
  const protection = {id: 'controlled-platform', async seal(key: Uint8Array) {const token = Buffer.from('sealed-' + sealed.size); sealed.set(token.toString(), Uint8Array.from(key)); return token},
    async open(value: Uint8Array) {const key = sealed.get(Buffer.from(value).toString()); if (!key) throw new Error('Unavailable platform identity'); return key}}
  const protectedVault = new SecretVault('vault', path, protection)
  assert.equal((await protectedVault.read('key'))!.value, 'controlled-protected')
  await assert.rejects(readFile(join(path, 'key')), {code: 'ENOENT'})
  assert.equal((await readFile(join(path, 'key.sealed'))).includes(rawKey), false)
  await assert.rejects(new SecretVault('vault', path).read('key'), /authenticated/)
  const reopened = new SecretVault('vault', path, protection)
  assert.equal((await reopened.read('key'))!.value, 'controlled-protected')
  protectedVault.close()
  await assert.rejects(protectedVault.read('key'), /closed/)
})

// An account observation re-read custody three times per second-tick, each time
// unsealing the key through the desktop shell; during component activation every
// such step waited behind module loading and sign-in stayed on screen for seconds.
test('a vault authenticates each file version once and observes its own writes and removal at once', async t => {
  const {directory} = await fixture(t)
  let opened = 0
  const protection = {id: 'controlled-platform', async seal(key: Uint8Array) {return Uint8Array.from(key)},
    async open(value: Uint8Array) {opened++; return Uint8Array.from(value)}}
  const vault = new SecretVault('vault', join(directory, 'counted'), protection)
  await vault.write((await vault.inspect()).revision, {action: 'create', name: 'key', entry: {value: 'controlled-first', uses: ['process'], hint: ''}})
  assert.equal((await vault.read('key'))!.value, 'controlled-first')
  const authenticated = opened
  for (let i = 0; i < 5; i++) {await vault.inspect(); assert.equal((await vault.read('key'))!.value, 'controlled-first')}
  assert.equal(opened, authenticated, 'An unchanged file is not authenticated again')
  await vault.write((await vault.inspect()).revision, {action: 'replace', name: 'key', entry: {value: 'controlled-second', uses: ['process'], hint: ''}})
  assert.equal((await vault.read('key'))!.value, 'controlled-second')
  await vault.write((await vault.inspect()).revision, {action: 'remove', name: 'key'})
  assert.equal(await vault.read('key'), null)
  await rm(join(vault.directory, 'vault'))
  await assert.rejects(vault.inspect(), /ciphertext is missing/)
})

test('missing ciphertext with a retained key is refused instead of creating an empty replacement', async t => {
  const {store, directory} = await fixture(t)
  await store.write((await store.inspect()).revision, {action: 'create', name: 'key', entry: {value: 'controlled-preserved', uses: ['process'], hint: ''}})
  const link = join(directory, 'redirected'); await symlink(store.directory, link, 'junction')
  await assert.rejects(new SecretVault('vault', link).read('key'), /private regular directory/)
  await rm(join(store.directory, 'vault'))
  await assert.rejects(store.inspect(), /ciphertext is missing/)
  await assert.rejects(store.write('absent', {action: 'create', name: 'other', entry: {value: 'controlled-new', uses: ['process'], hint: ''}}), /ciphertext is missing/)
})

test('namespace initialization retains its original identity without selecting or resurrecting storage', async t => {
  const {directory, machine} = await fixture(t)
  const location = join(directory, 'state'), manager = new ComponentManager(machine.state!, [BerryVaultComponent.package])
  await manager.select('vault', 0, null)
  await machine.state!.set('machine.secrets', 'namespace', 0, 'accepted-custody')
  const namespace = (await Secrets.open(machine.state!, location)).version
  assert.equal(namespace, 'accepted-custody')
  const store = new SecretVault('vault', location + '.secrets')
  t.after(async () => store.close())
  await store.write('absent', {action: 'create', name: 'retained', entry: {value: 'controlled-retained', uses: ['process'], hint: ''}})
  assert.equal((await Secrets.open(machine.state!, 'another-location')).version, namespace)
  assert.equal((await manager.read('vault')).selection, null)
  const second = await fixture(t), removed = new ComponentManager(second.machine.state!, [BerryVaultComponent.package])
  await removed.select('vault', 0, null)
  const fresh = await Secrets.open(second.machine.state!, location)
  assert.equal(fresh.version, address({implementation: 'machine-secrets-v1', namespace: location}))
  assert.equal((await removed.read('vault')).selection, null, 'Namespace initialization respects removal')
  assert.equal((await store.read('retained'))!.value, 'controlled-retained')
  const empty = await fixture(t), emptyManager = new ComponentManager(empty.machine.state!, [BerryVaultComponent.package])
  await Secrets.open(empty.machine.state!, join(empty.directory, 'state'))
  assert.equal((await emptyManager.read('vault')).version, 0, 'Namespace initialization cannot select a storage installation')
})

test('host construction admits an independent storage vendor, resolves a configured consumer and preserves refs after removal', async t => {
  const {directory, machine} = await fixture(t)
  const workspace = join(directory, 'workspace'); await mkdir(workspace)
  let reads = 0, closes = 0
  class RemoteAccount extends SecretStore {
    constructor(component: string) {super(component, 'account', 'external-account')}
    async inspect() {return {revision: 'one', entries: [{name: 'token', uses: ['model:openrouter'], hint: 'External'}]}}
    async read() {reads++; return {value: 'controlled-external-model-key', version: 'controlled-value-one', uses: ['model:openrouter'], hint: 'External'}}
  }
  class RemoteStore extends Component<ComponentContribution> {
    static readonly package = {id: 'external-store', revision: 'one', dependencies: [], capabilities: [], contracts: ['secret-store-v1']}
    constructor(_host: unknown, record: {id: string}) {super(record.id)}
    start(): ComponentContribution {const resource = new RemoteAccount(this.id); return {secrets: resource, resources: [resource]}}
    override async close() {closes++}
  }
  const host = await new HostComponents({workspace, state: join(directory, 'host'), environment: {}}, undefined,
    {packages: [{package: 'external-store@one'}, {package: 'berry/openrouter@2'}], capabilities: ['machine.state.read']}, [], [], [RemoteStore]).open()
  t.after(() => host.close())
  await host.bind(machine, [], {version: 'fixture', entries: () => []})
  let resources = host.channels(machine)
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
  resources = host.channels(machine)
  const snapshot = await resources.find(resource => resource.name === 'secrets')!.read(signal()) as SecretsSnapshot
  assert.equal(snapshot.entries.find(entry => entry.name === 'selected')!.available, false)
  assert.equal(reads, 1, 'Removal never reads a replacement store')
  assert.equal(closes, 2)
})

test('consumer custody permissions cannot be widened by editing their input declaration', async t => {
  const {secrets, store} = await fixture(t)
  await secrets.create('selected', {store: 'vault', identity: store.storeIdentity, item: 'item'}, (await store.inspect()).revision,
    {value: 'controlled-original', uses: ['model:original', 'model:other'], hint: ''})
  const uses = ['model:original']
  const consumer = secrets.consumer({id: 'provider', version: 1, selection: {
    package: {id: 'provider', revision: '1', dependencies: [], capabilities: [], secretUses: uses}, enabled: true, dependencies: {},
  }})
  uses.push('model:other')
  await assert.rejects(consumer.use('selected', 'model:other'), /outside/)
  assert.equal((await consumer.use('selected', 'model:original')).value, 'controlled-original')
})

test('managed credential replacement retains its submitted expected revision while reading custody', async t => {
  const {secrets, store} = await fixture(t)
  const custody = secrets.manage('Fixture', [{name: 'selected', destination: 'model:original'}])
  await custody.create('selected', 'model:original', {store: 'vault', identity: store.storeIdentity, revision: (await store.inspect()).revision}, 'controlled-original')
  const observed = {...(await custody.read('selected', 'model:original'))!}
  const pending = custody.replace('selected', 'model:original', observed, 'controlled-replacement')
  observed.revision = 'changed-after-submission'
  await pending
  assert.equal((await custody.read('selected', 'model:original'))?.value, 'controlled-replacement')
})
