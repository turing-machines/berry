import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import {Reset, retainMachineSetup} from '../composition/reset.ts'
import { History } from '../machine/history/history.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { Machine } from '../machine/machine.ts'
import {Agents} from '../machine/agents.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Host } from '../composition/host.ts'
import { ask, configuration, token } from './fixtures/server-bindings.ts'
import { Api } from '../clients/shared/api.ts'
import { Client } from '../clients/app/src/client.ts'
import { address } from '../machine/memory/value.ts'
import {hostAgentId, hostAgentMachine} from './fixtures/host-agent.ts'
import {State} from '../machine/history/state.ts'
import {retainCloudAccount} from '../composition/cloud-account.ts'
import {BerryVaultComponent} from '../components/secrets/component.ts'
import {ComponentManager} from '../machine/components.ts'
import {Secrets} from '../machine/secrets.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {SerperComponent} from '../components/web/search-component.ts'
import {credentialCandidates, importCredentials} from '../composition/credential-import.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {seedResetConversation} from '../evals/fixtures/reset-workload.ts'

test('live Reset of 100 conversation messages retains shared setup without a copied program snapshot or rereading discarded History', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-live-')), file = join(directory, 'machine.sqlite')
  let fresh: History | undefined
  t.after(async () => {await fresh?.close(); rmSync(directory, {recursive: true, force: true})})
  mkdirSync(join(directory, 'workspace'))
  const history = await History.open(new FileStore(file), () => 'live-reset'), state = new State(history)
  const configured = {text: 'Original shared program content\n'.repeat(10000)}
  const source = {programs: Array.from({length: 24}, () => configured)}
  const root = await history.retain(source)
  await state.set('machine.configuration', 'source', 0, {$ref: root})
  const machine = new Machine(await Control.open(history, new Bindings([]), new SystemClock(), 2), undefined, state)
  const conversation = await seedResetConversation(machine)
  const reset = new Reset(directory)
  reset.request(machine.id, machine.generation)
  await machine.close(() => reset.capture(machine))
  const intent = readFileSync(join(directory, 'reset-pending.json'), 'utf8')
  assert.ok(Buffer.byteLength(intent) < 4096)
  assert.ok(!intent.includes('Original shared program content'), 'The intent names original content; it never copies it')
  const read = t.mock.method(FileStore.prototype, 'read', () => {throw new Error('Live Reset cannot decode discarded History')})
  await reset.complete()
  read.mock.restore()
  fresh = await History.open(new FileStore(file), () => assert.fail('Identity must survive'))
  assert.equal(fresh.machineId, machine.id)
  assert.deepEqual(await fresh.value(root), source)
  assert.equal(readFileSync(file).includes(Buffer.from('Original user message')), false)
  assert.ok(conversation.startsWith(machine.id + '/execution/'))
  const restored = new State(fresh)
  assert.deepEqual((await restored.get('machine.configuration', 'source')).value, {$ref: root})
})

test('reset keeps configured connections, exact custody, import receipts and narrowed permissions without ambient keys', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-setup-')), file = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const history = await History.open(new FileStore(file), () => 'setup-reset'), state = new State(history)
  t.after(() => history.close())
  const packages = [BerryVaultComponent.package, OpenRouterComponent.package, SerperComponent.package]
  const defaults = packages.map(pkg => ({id: pkg.id, selection: {package: pkg.id, revision: pkg.revision, enabled: true}}))
  const manager = new ComponentManager(state, packages)
  await manager.initialize(defaults)
  const secrets = await Secrets.open(state, file), namespace = secrets.version
  const store = new SecretVault('vault', file + '.secrets')
  secrets.admit('vault', 'Fixture Vault', store)
  await importCredentials(state, manager, secrets, await credentialCandidates(manager,
    {OPENROUTER_API_KEY: 'controlled-router', SERPER_API_KEY: 'controlled-search'}))
  await secrets.rename('OPENROUTER_API_KEY', 'My_model_connection')
  await manager.select('removed-provider', 0, null)
  await new MachinePermissions(state).initialize(['model:openrouter', "serper.search"])
  const selected = await manager.list(), original = await secrets.consumer(await manager.read('openrouter')).use('OPENROUTER_API_KEY', 'model:openrouter')
  const references = (await secrets.snapshot()).entries
  await state.set('user-private', 'erase', 0, 'discarded-conversation')
  mkdirSync(join(directory, 'workspace')); writeFileSync(join(directory, 'workspace', 'erase'), 'discarded-workspace')
  const ciphertext = readFileSync(join(store.directory, 'vault'))
  await history.close(); store.close()
  const reset = new Reset(directory, retainMachineSetup); reset.request('setup-reset', 0); await reset.complete()
  const reopened = await History.open(new FileStore(file), () => {throw new Error('Must retain identity')})
  t.after(() => reopened.close())
  const restored = new State(reopened), next = new ComponentManager(restored, packages)
  await next.initialize([...defaults, {id: 'removed-provider', selection: {package: 'openrouter', revision: '2', enabled: true}}])
  assert.deepEqual((await next.list()).map(({id, selection}) => ({id, selection})), selected.map(({id, selection}) => ({id, selection})))
  const custody = await Secrets.open(restored, file)
  assert.equal(custody.version, namespace)
  const reopenedStore = new SecretVault('vault', file + '.secrets')
  custody.admit('vault', 'Fixture Vault', reopenedStore)
  await importCredentials(restored, next, custody, await credentialCandidates(next, {}))
  assert.deepEqual(await custody.consumer(await next.read('openrouter')).use('OPENROUTER_API_KEY', 'model:openrouter'), original)
  assert.equal((await custody.consumer(await next.read('serper')).use('SERPER_API_KEY', 'search:serper')).value, 'controlled-search')
  assert.deepEqual((await custody.snapshot()).entries, references)
  assert.deepEqual(readFileSync(join(reopenedStore.directory, 'vault')), ciphertext)
  assert.deepEqual((await new MachinePermissions(restored).initialize(['broader-default'])).permissions, ['model:openrouter', "serper.search"])
  assert.equal((await restored.get('user-private', 'erase')).value, null)
  assert.deepEqual(readdirSync(join(directory, 'workspace')), [])
  // A consumed import stays consumed even after a reset and a subsequent delete.
  await custody.change('OPENROUTER_API_KEY', (await reopenedStore.inspect()).revision, null)
  await importCredentials(restored, next, custody, await credentialCandidates(next, {OPENROUTER_API_KEY: 'do-not-resurrect'}))
  assert.equal(await reopenedStore.read('OPENROUTER_API_KEY'), null)
  await reopened.close(); reopenedStore.close()
})

test('reset refuses an unsettled credential import before erasing history or workspace', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-pending-import-')), file = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const history = await History.open(new FileStore(file), () => 'pending-import'), state = new State(history)
  await state.set('machine.component-credential-imports', 'KEY', 0, {status: 'pending', selectedVersion: 1})
  await history.close()
  mkdirSync(join(directory, 'workspace')); writeFileSync(join(directory, 'workspace', 'keep'), 'retained')
  const reset = new Reset(directory, retainMachineSetup); reset.request('pending-import', 0)
  await assert.rejects(reset.complete(), /interrupted credential import/)
  assert.equal(readFileSync(join(directory, 'workspace', 'keep'), 'utf8'), 'retained')
  const reopened = await History.open(new FileStore(file), () => '')
  assert.equal(reopened.generation, 0)
  await reopened.close()
})

test('reset resumes interrupted account retention without signing out, redirecting custody or keeping machine data', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-account-')), file = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const history = await History.open(new FileStore(file), () => 'account-reset'), state = new State(history)
  const config = {id: 'dev-cloud', origin: 'http://127.0.0.1:8788', secret: 'ACCOUNT', namespace: 'machine.cloud-account:dev', predecessor: null}
  const previous = {...config, id: 'saved-cloud', origin: 'https://example.test', secret: 'SAVED_ACCOUNT', namespace: 'machine.cloud-account:saved'}
  await state.set('machine.cloud-account', 'configuration', 0, config)
  await state.set('machine.cloud-account', 'server:' + address(previous.origin).slice(7), 0, previous)
  const identity = {id: 'same-connection', accountId: 'same-account', machineId: 'same-cloud-machine', enrollmentId: 'same-enrollment'}
  await state.set(config.namespace, 'identity', 0, identity)
  await state.set(previous.namespace, 'identity', 0, {...identity, id: 'other-server-connection'})
  await state.set('machine.secret-references', config.secret, 0, {store: 'personal-vault', identity: 'original-store', item: 'original-item', name: 'Account'})
  const vault = {package: BerryVaultComponent.package, enabled: true, dependencies: {}, configuration: {}}
  await state.set('machine.components', 'personal-vault', 0, vault)
  for (let i = 0; i < 35; i++) await state.set(config.namespace, 'record-' + i, 0, {value: i})
  await state.set('user-private', 'erase', 0, 'discard-this-machine-data')
  // Credential bytes remain in their original custody; the intent contains only State.
  writeFileSync(join(directory, 'custody'), 'private-session-and-key')
  await history.close()
  const reset = new Reset(directory, async state => ({entries: await retainCloudAccount(state)}))
  reset.request('account-reset', 0)
  const publish = FileStore.prototype.reset
  const fault = t.mock.method(FileStore.prototype, 'reset', async function (this: FileStore, ...args: Parameters<FileStore['reset']>) {
    await publish.apply(this, args)
    throw new Error('Interrupted after atomic configuration publication')
  })
  await assert.rejects(reset.complete(), /Interrupted after/)
  fault.mock.restore()
  assert.equal(reset.pending, true)
  assert.ok(!readFileSync(join(directory, 'reset-pending.json'), 'utf8').includes('private-session-and-key'))
  await new Reset(directory, async () => {throw new Error('Do not recapture from an erased generation')}).complete()
  const reopened = await History.open(new FileStore(file), () => {throw new Error('Must retain machine identity')})
  t.after(() => reopened.close())
  const restored = new State(reopened)
  assert.deepEqual((await restored.get('machine.cloud-account', 'configuration')).value, config)
  assert.deepEqual((await restored.get(config.namespace, 'identity')).value, identity)
  assert.deepEqual((await restored.get(previous.namespace, 'identity')).value, {...identity, id: 'other-server-connection'})
  assert.deepEqual((await new Secrets(restored, 'fixture').snapshot()).entries.map(entry => entry.id), ['ACCOUNT'],
    'A saved server without a credential must not create a null secret-reference record')
  assert.deepEqual((await restored.get('machine.components', 'personal-vault')).value, vault)
  const defaultPackage = {id: 'default-component', revision: '1', dependencies: [], capabilities: []}
  const manager = new ComponentManager(restored, [BerryVaultComponent.package, defaultPackage])
  await manager.initialize([{id: 'default-component', selection: {package: 'default-component', revision: '1', enabled: true}},
    {id: 'personal-vault', selection: {package: 'vault', revision: '1', enabled: false}}])
  assert.equal((await manager.read('default-component')).selection?.enabled, true, 'Retained custody must not suppress fresh default components')
  assert.deepEqual((await manager.read('personal-vault')).selection, vault, 'Default initialization cannot replace retained custody')
  assert.deepEqual((await restored.get(config.namespace, 'record-34')).value, {value: 34})
  assert.equal((await restored.get('user-private', 'erase')).value, null)
  await assert.rejects(reopened.value(address('discard-this-machine-data')), /Unknown value/)
  assert.equal(readFileSync(join(directory, 'custody'), 'utf8'), 'private-session-and-key')
  assert.equal(reset.pending, false)
  await reopened.close()
})

test('reset refuses unsupported account custody before erasure and preserves a completed migration', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-custody-')), file = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const history = await History.open(new FileStore(file), () => 'custody-reset'), state = new State(history)
  const config = {id: 'cloud', origin: 'https://example.test', secret: 'ACCOUNT', namespace: 'component:account', predecessor: {id: 'old-cloud', version: 1}}
  await state.set('machine.cloud-account', 'configuration', 0, config)
  await state.set('machine.secret-references', 'ACCOUNT', 0, {store: 'remote', identity: 'retained-identity', item: 'account'})
  const selection = await state.set('machine.components', 'remote', 0, {package: {id: 'custom-store'}})
  await state.set('component:account', 'identity', 0, {id: 'retained-connection'})
  await history.close()
  const reset = new Reset(directory, async state => ({entries: await retainCloudAccount(state)})); reset.request('custody-reset', 0)
  await assert.rejects(reset.complete(), /reset retention is not supported/)
  const original = await History.open(new FileStore(file), () => '')
  assert.equal(original.generation, 0)
  await new State(original).set('machine.components', 'remote', selection.version, null)
  await original.close()
  await reset.complete()
  const reopened = await History.open(new FileStore(file), () => '')
  assert.deepEqual((await new State(reopened).get('machine.cloud-account', 'configuration')).value, {...config, predecessor: null})
  assert.deepEqual((await new State(reopened).get('component:account', 'identity')).value, {id: 'retained-connection'})
  assert.equal((await new State(reopened).get('machine.components', 'remote')).value, null, 'Unavailable original custody cannot become a default')
  await reopened.close()
})

test('reset validates its machine before cleanup and releases the discarded database pages', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-pages-')), path = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const history = await History.open(new FileStore(path), () => 'page-owner')
  // Distinct bytes must allocate physical pages even with structural sharing.
  await history.commit(history.revision, [{type: 'fixture'}], [randomBytes(1024 * 1024).toString('base64')])
  const revision = history.revision
  await history.close()
  assert.ok(statSync(path).size > 1000000)
  let cleaned = false
  await assert.rejects(History.erase(new FileStore(path), {machineId: 'another-machine', generation: 0}, () => {cleaned = true}), /does not match/)
  assert.equal(cleaned, false)
  const reset = new Reset(directory)
  reset.request('page-owner', 0)
  await reset.complete()
  assert.ok(statSync(path).size < 65536, 'Reset must release discarded SQLite pages')
  const reopened = await History.open(new FileStore(path), () => {throw new Error('Identity must survive')})
  assert.equal(reopened.generation, revision)
  assert.equal(reopened.machineId, 'page-owner')
  await reopened.close()
})

test('reset retires unreachable process evidence without blocking a fresh generation or inventing termination', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-owners-')), state = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const history = await History.open(new FileStore(state), () => 'owner-reset')
  await history.commit(history.revision, [{type: 'fixture'}], ['keep until ownership settles'])
  await history.close()
  const owners = state + '.processes', owner = join(owners, 'a'.repeat(64))
  mkdirSync(owner, {recursive: true, mode: 0o700})
  const identity = {token: 'b'.repeat(64), version: 'original', context: {cwd: directory, deadline: 1000}}
  const journal = {token: identity.token, version: identity.version, finished: false, offset: 0, pages: [],
    observation: {stdout: '', stderr: '', cursor: 0, more: false, state: 'running', exitCode: null, signal: null, timedOut: false, truncated: false}}
  writeFileSync(join(owner, 'owner.json'), JSON.stringify(identity))
  writeFileSync(join(owner, 'journal.json'), JSON.stringify(journal))
  const reset = new Reset(directory)
  reset.request('owner-reset', 0)
  await reset.complete()
  assert.equal(reset.pending, false)
  const retired = join(directory, 'reset-discard', '0', 'processes', 'a'.repeat(64))
  assert.deepEqual(JSON.parse(readFileSync(join(retired, 'owner.json'), 'utf8')), identity)
  assert.deepEqual(JSON.parse(readFileSync(join(retired, 'journal.json'), 'utf8')), journal)
  assert.match(readFileSync(join(directory, 'reset-discard', '0', 'process-cleanup.json'), 'utf8'), /unconfirmed/)
  assert.equal(readdirSync(directory).includes('machine.sqlite.processes'), false)
  const fresh = await History.open(new FileStore(state), () => assert.fail('Keep machine identity'))
  assert.equal(fresh.machineId, 'owner-reset'); assert.equal(fresh.generation, 2)
  assert.equal(fresh.has(address('keep until ownership settles')), false)
  await fresh.close()
})

test('prepared reset refuses an advanced original head before cleanup', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-head-')), file = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const history = await History.open(new FileStore(file), () => 'head-reset')
  t.after(() => history.close())
  const prepared = history.revision
  await history.commit(history.revision, [{type: 'fixture'}], ['new activity'])
  await history.close()
  mkdirSync(join(directory, 'workspace')); writeFileSync(join(directory, 'workspace', 'keep'), 'untouched')
  writeFileSync(join(directory, 'reset-pending.json'), JSON.stringify({machineId: 'head-reset', generation: 0,
    retained: {revision: prepared, entries: [], roots: []}}))
  await assert.rejects(new Reset(directory).complete(), /History changed after reset preparation/)
  assert.equal(readFileSync(join(directory, 'workspace', 'keep'), 'utf8'), 'untouched')
  assert.ok(new Reset(directory).pending)
})

test('reset retains identity, deletes values and files, and never reuses execution or revision identities', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const state = join(directory, 'machine.sqlite'), workspace = join(directory, 'workspace')
  mkdirSync(workspace)
  writeFileSync(join(workspace, 'private.txt'), 'erase workspace')
  writeFileSync(join(directory, 'host.json'), 'keep configuration')
  const secret = 'unique-private-history-marker-4272'
  const clock = new SystemClock()
  const first = new Machine((await Control.open((await History.open(new FileStore(state), () => 'reset-test')), new Bindings([ask]), clock, 2)))
  const id = await first.start('ask', {}, [], { ...configuration.limits, deadline: clock.now() + 60000 })
  await first.send(id, { id: 'private', content: secret })
  const revision = first.revision
  const reset = new Reset(directory)
  reset.request(first.id, first.generation)
  await assert.rejects(() => reset.complete(), /locked/, 'A live writer prevents destructive workspace cleanup')
  assert.equal(readFileSync(join(workspace, 'private.txt'), 'utf8'), 'erase workspace')
  await first.close()
  // A new owner finishes the durable request before booting any work.
  await new Reset(directory).complete()
  assert.deepEqual(readdirSync(workspace), [])
  assert.equal(readFileSync(join(directory, 'host.json'), 'utf8'), 'keep configuration')
  assert.equal(reset.pending, false)
  const history = await History.open(new FileStore(state), () => { throw new Error('Identity must survive') })
  assert.equal(history.machineId, 'reset-test')
  assert.equal(history.generation, revision)
  await assert.rejects(async () => (await history.value(address(secret))), /Unknown value/)
  await assert.rejects(async () => await history.reset(0), /generation changed/)
  const second = new Machine((await Control.open(history, new Bindings([ask]), clock, 2)))
  const next = await second.start('ask', {}, [], { ...configuration.limits, deadline: clock.now() + 60000 })
  assert.notEqual(next, id)
  assert.throws(() => second.inspect(id))
  assert.equal((await second.inspect(next, second.revision)).id, next)
  await assert.rejects(async () => (await second.inspect(next, revision)), /Invalid history revision/)
  await second.close()
  const db = new DatabaseSync(state)
  try {
    assert.equal(db.prepare('SELECT MIN(sequence) AS value FROM commits').get()!['value'], revision)
    assert.equal(db.prepare('PRAGMA integrity_check').get()!['integrity_check'], 'ok')
  } finally { db.close() }
  assert.equal(readFileSync(state).includes(Buffer.from(secret)), false)
  // Crash after the reset commit but before removing its marker must not erase
  // anything from the already-published generation on the next boot.
  writeFileSync(join(workspace, 'new.txt'), 'new generation')
  reset.request('reset-test', 0)
  await reset.complete()
  assert.equal(readFileSync(join(workspace, 'new.txt'), 'utf8'), 'new generation')
})

test('reset refuses a replaced workspace root and keeps the pending intent', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-link-'))
  const outside = mkdtempSync(join(tmpdir(), 'berry-reset-outside-'))
  t.after(() => { rmSync(directory, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) })
  await (await History.open(new FileStore(join(directory, 'machine.sqlite')), () => 'link-test')).close()
  writeFileSync(join(outside, 'keep.txt'), 'outside')
  symlinkSync(outside, join(directory, 'workspace'), 'junction')
  const reset = new Reset(directory)
  reset.request('link-test', 0)
  await assert.rejects(() => reset.complete(), /owned directory/)
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'outside')
  assert.equal(reset.pending, true)
})

test('client reconciles a lost reset acknowledgement, clears its draft, and rejects a stale generation', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-reset-http-'))
  const state = join(directory, 'machine.sqlite'), reset = new Reset(directory), clock = new SystemClock()
  const values = new Map<string, string>()
  const chat = { ...ask, resume: () => null, step: () => ({ state: null, consume: [], calls: [], wait: true as const }) }
  let server: Host, url: string, generation = 0, posts = 0
  const start = async (port = 0) => {
    const history = await History.open(new FileStore(state), () => 'http-reset'), bindings = new Bindings([chat])
    const control = await Control.open(history, bindings, clock, 2)
    const entry = {...configuration.entry, conversation: true as const}
    const machine = await hostAgentMachine({history, control, bindings}, entry)
    generation = machine.generation
    const executionId = await new Agents(machine, {entry, limits: {...configuration.limits, timeout: 60000}}, clock).start(hostAgentId('ask'), {}, 'reset-startup')
    server = new Host(machine, {...configuration, entry, executionId}, clock, [], () => reset.request(machine.id, machine.generation))
    url = await server.listen(port)
  }
  await start()
  const oldServer = server!, address = url!
  let restarting = true
  const restarted = oldServer.closed.then(async () => { if (restarting) { await reset.complete(); await start(Number(new URL(address).port)) } })
  const request: typeof fetch = async (input, init) => {
    const response = await fetch(input, init)
    if (String(input).endsWith('/reset')) { posts++; await response.text(); throw new Error('Injected lost acknowledgement') }
    return response
  }
  const api = new Api({url: address, token}, request)
  const before = await api.info(AbortSignal.timeout(5000)), initial = (await api.sessions(AbortSignal.timeout(5000)))[0]!
  const client = new Client(api,
    { read: async key => values.get(key) ?? null, write: async (key, value) => { values.set(key, value) },
      keys: async () => [...values.keys()], remove: async key => { values.delete(key) } }, () => 'input', 'main',
    {kind: 'thread', id: initial.id, machineId: before.machineId, generation: before.generation})
  t.after(async () => { restarting = false; client.close(); await restarted; await server!.close(); rmSync(directory, { recursive: true, force: true }) })
  await client.connect()
  const previous = client.snapshot().executionId
  await client.conversation!.edit({ text: 'private draft', parts: [{ mediaType: 'image/png', raw: 'YWJj' }] })
  await client.reset()
  assert.equal(posts, 1)
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.snapshot().machineId, 'http-reset')
  assert.notEqual(client.snapshot().executionId, previous)
  assert.ok(generation > 0)
  assert.deepEqual(client.conversation!.snapshot().draft, { text: '', parts: [] })
  assert.deepEqual(client.conversation!.snapshot().messages, [])
  assert.equal([...values.values()].some(value => value.includes('private draft') || value.includes('YWJj')), false)
  const stale = await fetch(address + '/reset', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ generation: 0 }) })
  assert.equal(stale.status, 409)
  await stale.text()
  assert.equal(reset.pending, false)
  await client.conversation!.edit({ text: 'new draft', parts: [] })
  await client.connect()
  assert.equal(client.conversation!.snapshot().draft.text, 'new draft')

  // The desktop still observes its backend after initial readiness. A terminal
  // reset failure must end waiting immediately, without a second destructive
  // request or clearing the draft before a new generation is confirmed.
  const failedClient = new Client(new Api({url: address, token}, async (input, init) => {
    if (String(input).endsWith('/reset')) {
      posts++
      queueMicrotask(() => failedClient.observeHost({status: 'Failed', phase: 'reset-processes', error: 'Original process cleanup was refused'}))
      return new Response(JSON.stringify({resetting: true}), {status: 202})
    }
    return fetch(input, init)
  }), {read: async key => values.get(key) ?? null, write: async (key, value) => {values.set(key, value)}}, () => 'input')
  t.after(() => failedClient.close())
  await failedClient.connect()
  const started = Date.now()
  await failedClient.reset()
  assert.ok(Date.now() - started < 3000, 'Known host failure must not wait for the 60-second reconciliation timeout')
  assert.match(failedClient.snapshot().error!, /Original process cleanup was refused/)
  assert.equal(failedClient.snapshot().resetting, false)
  assert.equal(posts, 2, 'Exactly one submission per explicit reset')
  assert.ok([...values.values()].some(value => value.includes('new draft')), 'Unconfirmed reset preserves the draft')
})
