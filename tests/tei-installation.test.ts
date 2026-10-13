import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {teiConfiguration, teiInfo, teiResponse} from './fixtures/embeddings.ts'
import {TEIComponent} from '../components/tei/component.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {buildComposition} from '../native/build.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import {modelBindingVersion} from '../machine/models/resource.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {SecretVault} from './fixtures/secrets.ts'

test('configured TEI supplies two native consumers; update and removal retain original History without owning the server', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-tei-installation-')), declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, stringify({packages: {"berry/tei": {version: "1", config: teiConfiguration}}, entry: null,
    permissions: ['tei-embedding'], limits: {calls: 6, steps: 12, concurrency: 2, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  let storage = new MemoryStore(), posts = 0
  const send: typeof fetch = async (url, options) => {
    if (String(url).endsWith('/info')) return Response.json(teiInfo)
    assert.equal(new Headers(options?.headers).get('authorization'), null)
    posts++; return Response.json(teiResponse)
  }
  const open = async () => {
    const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
    return {host, ...await openAssembly(storage, bytes, host, {}, send, host.code)}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close(); await rm(directory, {recursive: true, force: true})})
  const reopen = async () => {
    const records = await Array.fromAsync(storage.read()); await owner.host.close(); await owner.machine.close()
    storage = new MemoryStore(records); owner = await open()
  }
  const admin = () => owner.host.channels(owner.machine).find(channel => channel.name === 'components')!
  const resource = owner.assembly.catalog.resolve({provider: 'tei', id: teiConfiguration.model.id}, {operation: 'embedding'}).resource
  const original = modelBindingVersion(resource), space = resource.descriptor.embedding.space, executions: string[] = [], roots: string[] = []
  assert.deepEqual(owner.machine.state!.keys('machine.services'), [])
  assert.equal(owner.machine.targets.filter(target => target.id === resource.id).length, 1)
  for (const purpose of ['document', 'query']) {
    const source = `---\nname: ${purpose}\ndescription: Controlled ${purpose} consumer\nlanguage: javascript\ntools: [tei-embedding]\n---\nexport default (input, tools) => tools["tei-embedding"]({...input, purpose: "${purpose}"})`
    const bundle = buildComposition([{path: purpose + '.md', content: source}], purpose, [], [resource.id])
    const root = await owner.machine.prepare(bundle, [resource.id])
    const execution = await owner.machine.invoke(root, purpose, {space, texts: ['first', 'second']}, {calls: 6, steps: 12, concurrency: 2, deadline: Date.now() + 10000})
    const result = await owner.machine.run(execution)
    assert.equal(result.status, 'completed', JSON.stringify(result))
    assert.match(JSON.stringify(result), /vectors/); roots.push(root); executions.push(execution)
  }
  assert.equal(posts, 2)
  assert.equal((await owner.assembly.usage.read() as {completed: number; unpriced: number}).completed, 2)
  const outcomes = await Promise.all(executions.map(id => owner.machine.outcome(owner.machine.inspect(id).outcome!)))
  let record = (await admin().read(AbortSignal.timeout(10000)) as ComponentSnapshot).selections.find(record => record.id === 'tei')!
  const selected = record.selection!
  await admin().send({id: record.id, version: record.version, selection: {package: selected.package.id, revision: selected.package.revision,
    enabled: true, configuration: {...teiConfiguration, model: {...teiConfiguration.model, query_prefix: 'new query: '}}}}, AbortSignal.timeout(10000))
  await reopen()
  assert.notEqual(owner.machine.targets.find(target => target.id === resource.id)!.version, original)
  assert.ok(roots.every(root => owner.machine.installations.find(item => item.root === root)?.available === false))
  assert.deepEqual(await Promise.all(executions.map(id => owner.machine.outcome(owner.machine.inspect(id).outcome!))), outcomes)
  const bound = owner.assembly.catalog.bindings.find(binding => binding.id === resource.id)!; assert.ok('tool' in bound)
  assert.equal((await bound.tool.execute({space, purpose: 'query', texts: ['first', 'second']}, {id: 'old-index', signal: AbortSignal.timeout(10000)})).isError, true)
  assert.equal(posts, 2)
  record = (await admin().read(AbortSignal.timeout(10000)) as ComponentSnapshot).selections.find(record => record.id === 'tei')!
  await admin().send({id: record.id, version: record.version, selection: null}, AbortSignal.timeout(10000)); await reopen()
  assert.equal(owner.assembly.catalog.resources().length, 0)
  assert.deepEqual(await Promise.all(executions.map(id => owner.machine.outcome(owner.machine.inspect(id).outcome!))), outcomes)
  assert.deepEqual(owner.machine.state!.keys('machine.services'), [])
})

test('two TEI installations borrow one endpoint with independent custody and close fences', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-tei-custody-')), vault = new SecretVault(directory)
  t.after(() => rm(directory, {recursive: true, force: true}))
  await vault.set('FIRST', 'first-controlled-key', ['model:first']); await vault.set('SECOND', 'second-controlled-key', ['model:second'])
  const clock = new SystemClock(), headers: (string | null)[] = []
  const send: typeof fetch = async (url, options) => {
    headers.push(new Headers(options?.headers).get('authorization'))
    return Response.json(String(url).endsWith('/info') ? teiInfo : teiResponse)
  }
  const components = ['first', 'second'].map(id => new TEIComponent({clock, environment: {}, secrets: vault}, {id, version: 1,
    selection: {package: TEIComponent.package, enabled: true, dependencies: {}, configuration: {...teiConfiguration, secret: id.toUpperCase()}}}))
  t.after(async () => {for (const component of components) await component.close()})
  const resources: ReturnType<TEIComponent['connect']>[] = []
  for (const component of components) {await component.start(); resources.push(component.connect(component.describe().models[0]!, undefined, send, clock))}
  assert.equal(resources[0]!.descriptor.embedding.space, resources[1]!.descriptor.embedding.space)
  assert.notEqual(modelBindingVersion(resources[0]!), modelBindingVersion(resources[1]!))
  const invoke = async (index: number, id: string) => {
    const binding = new ModelCatalog([resources[index]!]).bindings[0]!; assert.ok('tool' in binding)
    return binding.tool.execute({space: resources[index]!.descriptor.embedding.space, purpose: 'query', texts: ['first', 'second']}, {id, signal: AbortSignal.timeout(10000)})
  }
  assert.equal((await invoke(0, 'first')).isError, false)
  await components[0]!.close()
  assert.equal((await invoke(0, 'closed')).isError, true)
  assert.equal((await invoke(1, 'second')).isError, false)
  await vault.set('SECOND', 'changed-key', ['model:second'])
  assert.equal((await invoke(1, 'rotated')).isError, true)
  assert.deepEqual(headers, ['Bearer first-controlled-key', 'Bearer first-controlled-key', 'Bearer second-controlled-key', 'Bearer second-controlled-key'])
})
