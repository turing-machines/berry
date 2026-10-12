import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ComponentManager} from '../machine/components.ts'
import {ComponentScope} from '../machine/component.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import {Secrets, type SecretsSnapshot} from '../machine/secrets.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {HostComponents} from '../composition/components.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {SecretVault} from './fixtures/secrets.ts'

const presentation = {name: 'Independent Compute', description: 'Controlled remote compute implementation.', publisher: 'Independent Vendor', version: '1.0', family: 'computer'}

test('package presentation can improve without replacing accepted behavior; typed dependencies allow a different vendor', async t => {
  const store = new MemoryStore(), machine = await compose(store, [], 1)
  t.after(() => machine.close())
  const provider = {id: 'vendor/compute', revision: 'exact-one', capabilities: ['remote_exec'], dependencies: [], contracts: ['computer']}
  const consumer = {id: 'consumer', revision: 'one', capabilities: [], dependencies: ['computer']}
  let manager = new ComponentManager(machine.state!, [provider, consumer])
  await manager.select('remote', 0, {package: provider.id, revision: provider.revision, enabled: true})
  await manager.select('consumer', 0, {package: consumer.id, revision: 'one', enabled: true, dependencies: {computer: 'remote'}})
  assert.equal((await manager.plan()).get('consumer')?.available, true)
  const original = await manager.read('remote')
  manager = new ComponentManager(machine.state!, [{...provider, presentation}, consumer])
  assert.equal((await manager.plan()).get('consumer')?.available, true)
  assert.deepEqual(await manager.read('remote'), original, 'Display changes never rewrite a retained selection')
  manager = new ComponentManager(machine.state!, [{...provider, contracts: []}, consumer])
  assert.equal((await manager.plan()).get('consumer')?.available, false, 'Executable declarations remain exact')
})

test('nested settings, complete update validation, CAS and removals share the installation owner', async t => {
  const store = new MemoryStore(), machine = await compose(store, [], 1)
  t.after(() => machine.close())
  const first = {id: 'vendor/device', revision: 'one', presentation, dependencies: [], capabilities: [],
    configuration: {type: 'object' as const, properties: {accounts: {type: 'array' as const, minItems: 1, items: {type: 'object' as const,
      properties: {name: {type: 'string' as const}, enabled: {type: 'boolean' as const}}, required: ['name', 'enabled'], additionalProperties: false}}}, required: ['accounts'], additionalProperties: false}}
  const second = {...first, revision: 'two', configuration: {...first.configuration, properties: {...first.configuration.properties, region: {type: 'string' as const, enum: ['east', 'west']}}, required: ['accounts', 'region']}}
  const manager = new ComponentManager(machine.state!, [first, second])
  const installed = await manager.select('work', 0, {package: first.id, revision: 'one', enabled: true, configuration: {accounts: [{name: 'work', enabled: true}]}})
  await assert.rejects(manager.select('work', installed.version, {package: first.id, revision: 'two', enabled: true, configuration: installed.selection!.configuration!}), /missing region/)
  assert.equal((await manager.read('work')).version, installed.version)
  const updated = await manager.select('work', installed.version, {package: first.id, revision: 'two', enabled: false, configuration: {accounts: [{name: 'work', enabled: false}], region: 'west'}})
  await assert.rejects(manager.select('work', installed.version, null), /version conflict/)
  const removed = await manager.select('work', updated.version, null)
  await manager.initialize([{id: 'work', selection: {package: first.id, revision: 'one', enabled: true, configuration: {accounts: [{name: 'default', enabled: true}]}}}])
  assert.deepEqual(await manager.read('work'), removed)
})

test('credential management returns only metadata and selected model custody never falls back to a different account', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-component-credentials-')), workspace = join(directory, 'workspace'), state = join(directory, 'state')
  await mkdir(workspace)
  const host = await new HostComponents({workspace, state, environment: {}}, undefined, {packages: [{package: 'berry/vault@1'}], capabilities: ['machine.state.read']}).open()
  const store = new MemoryStore(), machine = await compose(store, [], 1)
  t.after(async () => {await host.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  await host.bind(machine, [], {version: 'fixture', entries: () => []})
  const resources = host.channels(machine)
  const components = resources.find(resource => resource.name === 'components')!
  const admin = resources.find(resource => resource.name === 'secrets')!
  assert.equal(resources.filter(resource => resource.name === 'secrets').length, 1)
  const secret = 'component-management-fixture-value', signal = AbortSignal.timeout(10000)
  const before = await Array.fromAsync(store.read())
  const initial = await admin.read(signal) as SecretsSnapshot, local = initial.stores[0]!
  const response = await admin.send({action: 'create', store: local.id, identity: local.identity, revision: local.revision, name: 'router', value: secret, uses: ['model:openrouter'], hint: 'Controlled account'}, signal)
  assert.ok(!JSON.stringify(response).includes(secret))
  const snapshot = await admin.read(signal) as SecretsSnapshot
  assert.equal(snapshot.contract, 'secrets-v1')
  assert.deepEqual(snapshot.entries.map(({name, uses, hint}) => ({name, uses, hint})), [{name: 'router', uses: ['model:openrouter'], hint: 'Controlled account'}])
  assert.ok(!JSON.stringify(snapshot).includes(secret))
  assert.equal('credentials' in (await components.read(signal) as ComponentSnapshot), false, 'Component observations do not duplicate custody')
  for (const action of ['credential.set', 'credential.remove'])
    await assert.rejects(components.send({action, name: 'router', value: secret, uses: ['model:openrouter'], hint: ''}, signal), /Select/)
  const vault = new SecretVault(state + '.secrets')
  assert.equal((await vault.use('router', 'model:openrouter')).value, secret, 'Administration and components use the same stored value')
  await assert.rejects(admin.send({action: 'set', name: 'router', value: secret, uses: ['model:openrouter'], hint: '', extra: secret}, signal), error => {
    assert.ok(error instanceof Error && !error.message.includes(secret)); return true
  })
  assert.equal((await vault.use('router', 'model:openrouter')).value, secret, 'Invalid input leaves the saved credential intact')
  const component = new OpenRouterComponent({clock: new SystemClock(), environment: {}, secrets: vault}, {id: 'openrouter', version: 1,
    selection: {package: OpenRouterComponent.package, enabled: true, dependencies: {}, configuration: {secret: 'missing'}}})
  await assert.rejects(component.start(), /unavailable for destination/)
  await admin.send({action: 'remove', id: snapshot.entries[0]!.id, revision: snapshot.entries[0]!.revision}, signal)
  await assert.rejects(vault.use('router', 'model:openrouter'), /unavailable for destination/)
  assert.ok(!JSON.stringify(await Array.fromAsync(store.read())).includes(secret), 'Only the non-secret reference association enters State and History')
  assert.ok((await Array.fromAsync(store.read())).length >= before.length)
})

test('a managed machine opens without model credentials and installs its absent default after explicit provider configuration', async t => {
  const {buildAssembly, openAssembly} = await import('../composition/assembly.ts')
  const {stringify} = await import('yaml')
  const directory = await mkdtemp(join(tmpdir(), 'berry-no-provider-'))
  await writeFile(join(directory, 'package.yaml'), "kind: agent\nname: test/reply\nversion: \"1\"\ntitle: Test agent\ndescription: Controlled application fixture\nentry: reply\n")
  await writeFile(join(directory, 'reply.md'), '---\nname: reply\ndescription: Controlled optional-model default\nmodel: {provider: openrouter, id: openai/gpt-6-luna}\n---\nReply to the supplied input.\n')
  await writeFile(join(directory, 'assembly.yaml'), stringify({models: {preference: ['openrouter-gpt-6-luna-routed']},
    capabilities: [], packages: {'berry/openrouter': {version: '2'}, 'test/reply': {version: '1', source: './package.yaml'}}, entry: 'test/reply', permissions: ['openrouter-gpt-6-luna-routed'],
    limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(join(directory, 'assembly.yaml'))
  const store = new MemoryStore(), host = await new HostComponents(undefined, undefined, {packages: [], capabilities: []}).open()
  const noNetwork: typeof fetch = async () => {throw new Error('No inference is authorized in this witness')}
  const opened = await openAssembly(store, bytes, host, {}, noNetwork, host.code)
  let machine = opened.machine
  t.after(async () => {await host.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  assert.equal(machine.selections.length, 1)
  assert.equal(machine.selections[0]!.preparation, undefined)
  assert.equal(machine.executions.length, 0)
  assert.deepEqual(opened.machine.pendingInstallations.map(item => item.selection.id), ['test/reply'])
  assert.ok(host.channels(machine).some(resource => resource.name === 'components'))
  const originalId = machine.id
  await host.release(machine); await machine.close()
  machine = (await openAssembly(new MemoryStore(await Array.fromAsync(store.read())), bytes, host, {openrouter: 'controlled-not-dispatched'}, noNetwork, host.code)).machine
  assert.equal(machine.id, originalId)
  assert.equal(machine.selections.length, 1)
  assert.equal(machine.selections[0]!.id, 'test/reply')
  assert.equal(machine.executions.length, 0)
})

test('imported setup credentials use custody once and deletion cannot be undone by a persistent environment value', async t => {
  const {importCredentials} = await import('../composition/credential-import.ts')
  const directory = await mkdtemp(join(tmpdir(), 'berry-credential-import-'))
  const machine = await compose(new MemoryStore(), [], 1), vault = new SecretVault(join(directory, 'custody'))
  t.after(async () => {await machine.close(); await rm(directory, {recursive: true, force: true})})
  const custody = new Secrets(machine.state!, vault.storeIdentity)
  custody.admit('vault', 'Fixture vault', vault)
  const manager = new ComponentManager(machine.state!, [OpenRouterComponent.package])
  await manager.initialize([{id: 'openrouter', selection: {package: 'openrouter', revision: '2', enabled: true}}])
  const imported = {component: 'openrouter', name: 'imported.openrouter', destination: 'model:openrouter', value: 'controlled-setup-credential'}
  await importCredentials(machine.state!, manager, custody, [imported])
  const installed = await manager.read('openrouter')
  assert.deepEqual(installed.selection!.configuration, {secret: imported.name})
  assert.equal((await vault.use(imported.name, imported.destination)).value, imported.value)
  await vault.remove(imported.name)
  await manager.select('openrouter', installed.version, {package: 'openrouter', revision: '2', enabled: true, configuration: {}})
  await importCredentials(machine.state!, manager, custody, [imported])
  assert.deepEqual(await vault.list(), [])
  assert.deepEqual((await manager.read('openrouter')).selection!.configuration, {})
  assert.ok(!JSON.stringify(await machine.state!.get('machine.component-credential-imports', imported.name)).includes(imported.value))
})

test('sandbox is an independently selected dependency and host isolation cannot be bypassed by removing its selection', async t => {
  const {LocalComputerComponent} = await import('../components/computer/component.ts')
  const {DockerSandboxComponent} = await import('../components/sandbox/component.ts')
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const manager = new ComponentManager(machine.state!, [LocalComputerComponent.package, DockerSandboxComponent.package])
  await manager.select('computer', 0, {package: 'computer', revision: LocalComputerComponent.package.revision, enabled: true,
    dependencies: {'docker-process-sandbox-v1': 'docker-sandbox'}, configuration: {}})
  assert.equal((await manager.plan()).get('computer')?.available, false)
  const configuration = {image: 'sha256:' + 'a'.repeat(64)}
  await manager.select('docker-sandbox', 0, {package: 'docker-sandbox', revision: '1', enabled: true, configuration})
  assert.equal((await manager.plan()).get('computer')?.available, true)
  const sandbox = await manager.read('docker-sandbox')
  await manager.select('docker-sandbox', sandbox.version, null)
  assert.equal((await manager.plan()).get('computer')?.available, false)
  const computer = new LocalComputerComponent({clock: new SystemClock(), environment: {}, sandbox: configuration},
    {id: 'computer', version: 1, selection: {package: LocalComputerComponent.package, enabled: true, dependencies: {}, configuration: {}}})
  const scope = new ComponentScope([computer])
  t.after(() => scope.close())
  assert.throws(() => scope.get(computer), /unavailable/)
  await assert.rejects(scope.activate(computer), /must retain the sandbox/)
  assert.throws(() => scope.get(computer), /unavailable/, 'A refused activation cannot publish an unsandboxed process resource')
})

test('HTTP-only MCP activates without Computer while a process transport refuses the missing executor', async t => {
  const {MCPComponent} = await import('../components/mcp/component.ts')
  const directory = await mkdtemp(join(tmpdir(), 'berry-http-mcp-'))
  const machine = await compose(new MemoryStore(), [], 1), clock = new SystemClock()
  t.after(async () => {await machine.close(); await rm(directory, {recursive: true, force: true})})
  const host = {clock, environment: {}, secrets: new SecretVault(join(directory, 'custody')), access: new ComponentAccess(machine, clock, 'mcp')}
  const http = new MCPComponent(host, {id: 'remote-mcp', version: 1, selection: {package: MCPComponent.package, enabled: true, dependencies: {},
    configuration: {connect: {transports: ['http'], tools: []}}}}, new Map())
  const httpScope = new ComponentScope([http])
  await httpScope.open()
  assert.deepEqual(httpScope.get(http).bindings?.map(binding=>binding.id), ['remote-mcp.gateway','remote-mcp.manage'])
  await httpScope.close()
  const process = new MCPComponent(host, {id: 'process-mcp', version: 1, selection: {package: MCPComponent.package, enabled: true, dependencies: {},
    configuration: {connect: {transports: ['stdio'], tools: []}}}}, new Map())
  const processScope = new ComponentScope([process])
  await processScope.open()
  const binding = processScope.get(process).bindings?.[0]
  assert.ok(binding && 'tool' in binding)
  assert.equal(binding.id, 'process-mcp.gateway')
  const management=processScope.get(process).bindings?.find(binding=>binding.id==='process-mcp.manage')
  assert.ok(management && 'tool' in management)
  const call = {id: 'missing-executor-fixture', signal: AbortSignal.timeout(1000)}
  const inspected = await management.tool.execute({action: 'servers'}, call)
  assert.equal(inspected.isError, false, 'Configured connections remain inspectable without an executor')
  const refused = await management.tool.execute({action: 'connect', configuration: {id: 'local', transport: 'stdio', command: 'never-executed-fixture', tools: []}}, call)
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused.content), /MCP stdio requires Services from its Computer dependency/)
  await processScope.close()
})

test('the model provider family contributes its owner without imposing credentials or transport', async () => {
  const {ModelProviderComponent} = await import('../components/models/provider.ts')
  class LocalProvider extends ModelProviderComponent {
    describe() {return {models: [], preference: []}}
    connect() {return undefined}
  }
  const provider = new LocalProvider('local-models')
  assert.deepEqual((await provider.start()).providers, [provider])
  assert.deepEqual(provider.describe(), {models: [], preference: []})
  await provider.close()
})
