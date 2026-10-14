import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm, access} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash, randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {ComponentModule} from '../components/module.ts'
import {readComponentPackage} from '../components/package.ts'
import {HostComponents} from '../composition/components.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {buildDirectory} from '../adapters/workspace/directory.ts'
import {importBundle, exportBundle} from '../machine/memory/bundle.ts'
import {reference} from '../machine/memory/memory.ts'
import {packageBundle} from '../machine/package.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import {ComponentManager} from '../machine/components.ts'

test('an optional trusted module is imported after foundational read access and retains its files through component cleanup', {timeout: 15000}, async t => {
  const key = 'berry_lazy_module_' + randomUUID().replaceAll('-', '_')
  const globals = globalThis as unknown as Record<string, unknown>
  const imported = Promise.withResolvers<string>(), release = Promise.withResolvers<void>(), readable = Promise.withResolvers<void>()
  let published = false, publishedBeforeImport = false
  const events: string[] = []
  globals[key] = {loaded: (url: string) => {publishedBeforeImport = published; imported.resolve(url)}, waiting: release.promise, events}
  const source = `import {Component} from './berry-sdk.mjs';
import {access} from 'node:fs/promises';
globalThis[${JSON.stringify(key)}].loaded(import.meta.url);
await globalThis[${JSON.stringify(key)}].waiting;
export default class Optional extends Component {
  constructor(host, record) {super(record.id)}
  start() {return {bindings: []}}
  async close() {await access(new URL('./entry.mjs', import.meta.url)); globalThis[${JSON.stringify(key)}].events.push('component closed')}
}`
  const program = buildDirectory({type: 'directory', children: [{name: 'entry.mjs', value: {type: 'file', executable: false, blob: Buffer.from(source).toString('base64')}}]})
  const {memory, root} = importBundle(program)
  const moduleRoot = memory.put({implementation: 'host-module-v1', program: reference(root), entry: 'entry.mjs', dependencies: [], capabilities: [],
    presentation: {name: 'Optional module', description: 'Controlled asynchronous import', publisher: 'Independent Vendor', version: '1', family: 'test'}})
  const bytes = packageBundle(exportBundle(memory, moduleRoot), {name: 'independent/optional', version: '1'})
  const {descriptor} = readComponentPackage(bytes, [])
  const machine = await compose(new MemoryStore(), [], 1)
  const host = await new HostComponents(undefined, undefined, {packages: [], capabilities: []}).open()
  let opening: Promise<readonly Binding[]> | undefined
  t.after(async () => {release.resolve(); await opening?.catch(() => {}); await host.close(); await machine.close(); delete globals[key]})
  await machine.admit(bytes)
  const manager = await new ComponentManager(machine.state!, []).open()
  await manager.publish(descriptor)
  await manager.select('optional', 0, {package: descriptor.id, revision: descriptor.revision, enabled: true, trusted: true})
  opening = host.bind(machine, [], {version: 'controlled', entries: () => []}, undefined, () => {published = true; readable.resolve()})
  await Promise.race([readable.promise, imported.promise.then(() => {assert.equal(published, true, 'Optional code must not precede foundational access')})])
  assert.ok(host.channels(machine).some(channel => channel.name === 'ui'))
  const artifact = fileURLToPath(new URL('../', await imported.promise))
  assert.equal(publishedBeforeImport, true)
  await access(artifact)
  release.resolve(); await opening
  await host.release(machine)
  assert.deepEqual(events, ['component closed'])
  await assert.rejects(access(artifact), {code: 'ENOENT'})
})

test('closing during a host module import rejects late publication and releases the exact materialized directory', {timeout: 15000}, async t => {
  const key = 'berry_module_' + randomUUID().replaceAll('-', '_')
  let loaded!: (url: string) => void, resume!: () => void
  const imported = new Promise<string>(resolve => {loaded = resolve}), waiting = new Promise<void>(resolve => {resume = resolve})
  const globals = globalThis as unknown as Record<string, unknown>
  globals[key] = {loaded, waiting}
  t.after(() => {delete globals[key]})
  const source = `import {Component} from './berry-sdk.mjs';
globalThis[${JSON.stringify(key)}].loaded(import.meta.url);
await globalThis[${JSON.stringify(key)}].waiting;
export default class Independent extends Component {start() {return {}}}`
  const program = buildDirectory({type: 'directory', children: [{name: 'entry.mjs', value: {type: 'file', executable: false, blob: Buffer.from(source).toString('base64')}}]})
  const {memory, root} = importBundle(program)
  const moduleRoot = memory.put({implementation: 'host-module-v1', program: reference(root), entry: 'entry.mjs', dependencies: [], capabilities: [],
    presentation: {name: 'Closing witness', description: 'Controlled import ownership', publisher: 'Independent Vendor', version: '1', family: 'test'}})
  const bytes = packageBundle(exportBundle(memory, moduleRoot), {name: 'independent/closing', version: '1'})
  const {descriptor} = readComponentPackage(bytes, []), content = importBundle(bytes)
  const module = new ComponentModule({export: async root => exportBundle(content.memory, root), admit: async () => {throw new Error('No admission')}, value: async root => content.memory.get(root)},
    {id: 'closing', version: 1, selection: {package: descriptor, enabled: true, trusted: true, dependencies: {}}})
  const opening = module.open(AbortSignal.timeout(10000))
  t.after(async () => {resume(); await opening.catch(() => {}); await module.close()})
  const artifact = fileURLToPath(new URL('../', await imported))
  await access(artifact)
  const closing = module.close()
  resume()
  await assert.rejects(opening, /abort/i)
  await closing
  await assert.rejects(access(artifact), {code: 'ENOENT'})
  await assert.rejects(module.open(AbortSignal.timeout(10000)), /closing/)
  await module.close()
})

test('independent host-code packages require exact trust, instantiate their real Component class and preserve old outcomes after update/removal', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-module-contract-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const source = (text: string) => `import {Component} from './berry-sdk.mjs';
export default class IndependentComponent extends Component {
  constructor(host, record) {super(record.id); this.settings = record.selection.configuration;}
  start() {return {bindings: [{id: 'independent.read', version: '${text}', tool: {definition: {name: 'independent.read', description: 'Read independently implemented data'},
    execute: async () => ({isError: false, content: {implementation: '${text}', label: this.settings.label}})}}]};}
}`
  const release = async (text: string) => {
    const program = buildDirectory({type: 'directory', children: [{name: 'entry.mjs', value: {type: 'file', executable: false, blob: Buffer.from(source(text)).toString('base64')}}]})
    const {memory, root} = importBundle(program)
    const module = memory.put({implementation: 'host-module-v1', program: reference(root), entry: 'entry.mjs', capabilities: ['independent.read'], dependencies: [],
      presentation: {name: 'Independent Reader', description: 'A separately authored host component.', publisher: 'Independent Vendor', version: text, family: 'data'},
      configuration: {type: 'object', properties: {label: {type: 'string'}}, required: ['label'], additionalProperties: false}})
    const bytes = packageBundle(exportBundle(memory, module), {name: 'independent/reader', version: text}), file = join(directory, text + '.bundle')
    await writeFile(file, bytes)
    return {source: file, integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}
  }
  let store = new MemoryStore(), host = await new HostComponents({workspace, state: join(directory, 'state'), environment: {}}, undefined, {packages: [], capabilities: ['machine.state.read']}).open()
  let machine = await compose(store, [], 1)
  await host.bind(machine, [], {version: 'fixture', entries: () => []})
  const admin = () => host.channels(machine).find(resource => resource.name === 'components')!
  const signal = () => AbortSignal.timeout(15000)
  const probe: Binding = {id: 'module-probe', version: '1', definition: {name: 'module-probe', description: 'Controlled component consumer'},
    step: ({calls, results}) => calls.length ? {state: null, consume: results.map(result => result.id), calls: [], result: results[0]!.outcome}
      : {state: null, consume: [], calls: [{target: 'independent.read'}]}}
  const reopen = async () => {
    const records = await Array.fromAsync(store.read())
    await host.close(); await machine.close()
    store = new MemoryStore(records)
    host = await new HostComponents({workspace, state: join(directory, 'state'), environment: {}}, undefined, {packages: [], capabilities: ['machine.state.read']}).open()
    machine = await compose(store, async current => [probe, ...await host.bind(current, [], {version: 'fixture', entries: () => []})], 1)
  }
  t.after(async () => {await host.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  const acquired = await admin().send({action: 'acquire', ...await release('one')}, signal()) as {package: {id: string; revision: string}}
  assert.ok(!machine.targets.some(target => target.id === 'independent.read'))
  const request = {package: acquired.package.id, revision: acquired.package.revision, enabled: true, configuration: {label: 'Personal'}}
  await assert.rejects(admin().send({id: 'reader', version: 0, selection: request}, signal()), /Explicitly trust/)
  assert.ok(!(await admin().read(signal()) as ComponentSnapshot).selections.some(record => record.id === 'reader'))
  await admin().send({id: 'reader', version: 0, selection: {...request, trusted: true}}, signal())
  await reopen()
  const snapshot = await admin().read(signal()) as ComponentSnapshot
  assert.equal(snapshot.activation.bindings.find(record => record.id === 'reader')?.status, 'ready', JSON.stringify(snapshot.activation))
  assert.ok(machine.targets.some(target => target.id === 'independent.read'), 'The downloaded implementation is published without editing the host distribution')
  const execution = await machine.start('module-probe', undefined, ['independent.read'], {calls: 1, steps: 4, concurrency: 1, deadline: Date.now() + 10000})
  const outcome = await machine.run(execution)
  assert.deepEqual(outcome, {status: 'completed', content: {implementation: 'one', label: 'Personal'}})
  const changed = await admin().send({action: 'acquire', ...await release('two')}, signal()) as {package: {id: string; revision: string}}
  const held = snapshot.selections.find(record => record.id === 'reader')!
  await assert.rejects(admin().send({id: 'reader', version: held.version, selection: {...request, revision: changed.package.revision}}, signal()), /Explicitly trust/)
  await admin().send({id: 'reader', version: held.version, selection: {...request, revision: changed.package.revision, trusted: true}}, signal())
  await reopen()
  assert.deepEqual(await machine.outcome(machine.inspect(execution).outcome!), outcome)
  const updatedExecution = await machine.start('module-probe', undefined, ['independent.read'], {calls: 1, steps: 4, concurrency: 1, deadline: Date.now() + 10000})
  assert.deepEqual(await machine.run(updatedExecution), {status: 'completed', content: {implementation: 'two', label: 'Personal'}})
  let current = (await admin().read(signal()) as ComponentSnapshot).selections.find(record => record.id === 'reader')!
  await admin().send({id: 'reader', version: current.version, selection: {...request, revision: changed.package.revision, enabled: false, trusted: true}}, signal())
  await reopen()
  assert.ok(!machine.targets.some(target => target.id === 'independent.read'))
  current = (await admin().read(signal()) as ComponentSnapshot).selections.find(record => record.id === 'reader')!
  await admin().send({id: 'reader', version: current.version, selection: {...request, trusted: true}}, signal())
  await reopen()
  const reverted = await machine.start('module-probe', undefined, ['independent.read'], {calls: 1, steps: 4, concurrency: 1, deadline: Date.now() + 10000})
  assert.deepEqual(await machine.run(reverted), outcome)
  assert.equal(machine.inspect(updatedExecution).outcome?.status, 'completed')
  current = (await admin().read(signal()) as ComponentSnapshot).selections.find(record => record.id === 'reader')!
  await admin().send({id: 'reader', version: current.version, selection: null}, signal())
  await reopen()
  assert.ok(!machine.targets.some(target => target.id === 'independent.read'))
  assert.deepEqual(await machine.outcome(machine.inspect(execution).outcome!), outcome)
})
