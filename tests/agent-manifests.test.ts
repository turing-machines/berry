import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {compose} from '../composition/compose.ts'
import {buildFile} from '../composition/build.ts'
import {buildAssembly, openAssembly, startAssembly} from '../composition/assembly.ts'
import {AssemblyStatus} from '../composition/assembly-status.ts'
import {historicalAgents} from '../composition/native.ts'
import {Agents} from '../machine/agents.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {address} from '../machine/memory/value.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {packageBundle, packageContent, type AgentDeclarations} from '../machine/package.ts'
import type {CompositionLoader} from '../machine/installations.ts'
import type {Binding} from '../machine/control/step.ts'
import {buildComposition, readComposition} from '../native/build.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {FaultStore, TestClock} from './helpers.ts'
import {Host} from '../composition/host.ts'
import {Api} from '../clients/shared/api.ts'
import {Client} from '../clients/app/src/client.ts'

const limits = {calls: 16, steps: 32, concurrency: 2, timeout: 30000}
const clock = new TestClock()
const declarations: AgentDeclarations = {
  writer: {title: 'Writing Desk', description: 'Draft and revise your writing.', entry: 'flow'},
  planner: {title: 'Project Planner', description: 'Plan the next steps of a project.', entry: 'flow'},
}
const content = (entry = 'flow') => {
  const memory = new Memory(), root = memory.put({entry, result: 'Controlled result'})
  return exportBundle(memory, root)
}
const bundle = (agents?: AgentDeclarations, entry = 'flow') => packageBundle(content(entry), {name: 'test/desk', version: '1'}, agents)
// This interpreter deliberately has its own technical metadata. The machine's
// public contract must work without depending on a native routine's frontmatter.
const load: CompositionLoader = (read, root, permissions, resources) => {
  const {entry, result} = read(root) as {entry: string; result: string}
  const target = root + '/' + entry
  return {bindings: [...resources.filter(binding => permissions.includes(binding.id)), {id: target, version: root,
    definition: {name: entry, title: 'Technical Handler', description: 'Return a controlled execution result.'},
    step: () => ({state: null, consume: [], calls: [], result: {status: 'completed', content: result}})}],
    exports: [{name: entry, target, permissions}]}
}
load.describe = (read, root) => ({entry: (read(root) as {entry: string}).entry})

const historicalCapability: Binding = {id: 'echo', version: '1', tool: {definition: {name: 'echo', description: 'Controlled capability'},
  execute: async () => ({isError: false, content: 'Controlled capability'})}}
const historicalLoad: CompositionLoader = (...args) => {
  const bound = load(...args)
  return {...bound, bindings: bound.bindings.map(binding => 'step' in binding ? {...binding,
    definition: {name: binding.definition.name, title: 'Historical Agent', description: 'Historical agent description'}} : binding)}
}
historicalLoad.describe = load.describe!

test('finite public agents start through the shared client only when their accepted input permits an empty invocation', async t => {
  const explicit: CompositionLoader = (...args) => {
    const result = load(...args)
    return {...result, bindings: result.bindings.map(binding => 'step' in binding && binding.definition.name === 'required'
      ? {...binding, definition: {...binding.definition, input: {type: 'object' as const, properties: {message: {type: 'string' as const}}, required: ['message']}}}
      : 'step' in binding ? {...binding, port: {input: false, output: true, limits: {messages: 8, bytes: 4096, pending: 2}},
        step: () => ({state: null, consume: [], calls: [], updates: [{kind: 'message' as const, content: 'Finite output.'}],
          result: {status: 'completed' as const, content: 'Controlled result'}})} : binding)}
  }
  const current = new SystemClock(), machine = await compose(new MemoryStore(), [], 2, {load: explicit, clock: current})
  const finite = await machine.prepare(bundle({run: {title: 'Finite action', description: 'Return one result.', entry: 'flow'}}), [])
  const required = await machine.prepare(bundle({required: {title: 'Needs input', description: 'Requires explicit input.', entry: 'required'}}, 'required'), [])
  await machine.selectInstallation('finite', 0, finite); await machine.selectInstallation('required', 0, required)
  const token = 'finite-client-controlled-token-32-characters', host = new Host(machine, {token, limits}, current)
  const values = new Map<string, string>(), client = new Client(new Api({url: await host.listen(), token}, fetch, 'poll'), {
    read: async key => values.get(key) ?? null, write: async (key, value) => {values.set(key, value)}, keys: async () => [...values.keys()],
  }, randomUUID)
  t.after(async () => {await client.close(); await host.close(); await machine.close()})
  await client.connect()
  const agents = client.snapshot().agents!, action = agents.find(agent => agent.name === 'run')!, needsInput = agents.find(agent => agent.name === 'required')!
  assert.equal(action.conversation, false); assert.equal(action.acceptsEmptyInput, true)
  assert.equal(needsInput.acceptsEmptyInput, false)
  assert.equal(machine.executions.length, 0, 'Listing public actions does not start work')
  await client.launch(needsInput.id)
  assert.equal(machine.executions.length, 0, 'The generic empty-input action cannot invent required arguments')
  await client.launch(action.id)
  const instance = client.snapshot().instanceId!
  assert.ok(instance)
  assert.deepEqual(await machine.run(instance), {status: 'completed', content: 'Controlled result'})
  assert.equal(new Agents(machine, {limits}, current).instance(instance).conversation, false)
  await client.selectInstance(instance)
  assert.equal(client.snapshot().instanceId, instance)
  assert.equal(client.conversation, undefined, 'A finite action never creates a conversation or draft owner')
  assert.deepEqual(client.snapshot().execution?.outcome, {status: 'completed', content: 'Controlled result'})
  assert.ok((await machine.read(instance)).records.some(record => record.direction === 'output'), 'Finite output remains in its original Port')
  assert.equal(machine.executions.length, 1, 'Returning to the retained view does not repeat the finite action')
})

test('manifest agents sharing a callable retain separate names and exact metadata through updates and reopening', async t => {
  let machine = await compose(new MemoryStore(), [], 2, {load, clock})
  t.after(() => machine.close())
  let agents = new Agents(machine, {limits}, clock)
  const first = await machine.prepare(bundle(declarations), [])
  let selected = await machine.selectInstallation('desk', 0, first)
  const [planner, writer] = ['planner', 'writer'].map(name => agents.list().find(agent => agent.name === name)!)
  assert.equal(planner!.target, writer!.target, 'One callable may implement multiple explicit public agents')
  assert.notEqual(planner!.id, writer!.id)
  assert.equal(writer!.title, 'Writing Desk')
  assert.equal(writer!.description, declarations.writer!.description)
  assert.equal(machine.targets.find(target => target.id === writer!.target)!.definition.title, 'Technical Handler')
  const oldWriter = await agents.start(writer!.id, undefined, 'old-writer')
  const oldPlanner = await agents.start(planner!.id, undefined, 'old-planner')
  for (const id of [oldWriter, oldPlanner]) assert.deepEqual(await machine.run(id), {status: 'completed', content: 'Controlled result'})
  assert.deepEqual(machine.inspect(oldWriter).origin, {preparation: reference(first), agent: 'writer', selection: 'desk'})
  assert.deepEqual(machine.inspect(oldPlanner).origin, {preparation: reference(first), agent: 'planner', selection: 'desk'})
  assert.equal(agents.instance(oldWriter).name, 'writer')
  assert.equal(agents.instance(oldPlanner).title, 'Project Planner')

  const revised: AgentDeclarations = {...declarations, writer: {...declarations.writer!, title: 'Writing Studio', description: 'Write and publish clear documents.'}}
  const second = await machine.prepare(bundle(revised), [])
  assert.notEqual(first, second, 'Presentation changes have their own exact package and preparation identity')
  assert.equal(machine.installations.find(item => item.root === first)!.installation.composition.$ref,
    machine.installations.find(item => item.root === second)!.installation.composition.$ref, 'Metadata changes preserve compiled behavior')
  selected = await machine.selectInstallation('desk', selected.version, second)
  assert.equal(agents.list().find(agent => agent.name === 'writer')!.id, writer!.id)
  assert.equal(agents.list().find(agent => agent.name === 'writer')!.target, writer!.target)
  assert.equal(agents.list().find(agent => agent.name === 'writer')!.title, 'Writing Studio')
  const newWriter = await agents.start(writer!.id, undefined, 'new-writer')
  await machine.run(newWriter)
  assert.equal(agents.instance(oldWriter).title, 'Writing Desk', 'Historical work never borrows metadata from the current selection')
  assert.equal(agents.instance(oldWriter).description, declarations.writer!.description)
  assert.equal(agents.instance(newWriter).title, 'Writing Studio')
  assert.equal(await agents.start(writer!.id, undefined, 'old-writer'), oldWriter, 'A lost opening receipt retains its original provenance after an update')

  const renamed = await machine.prepare(bundle({writer: {...revised.writer!, entry: 'dispatch'}}, 'dispatch'), [])
  selected = await machine.selectInstallation('desk', selected.version, renamed)
  assert.equal(agents.list()[0]!.id, writer!.id, 'A routine rename does not rename the public agent')
  assert.notEqual(agents.list()[0]!.target, writer!.target)
  const renamedWriter = await agents.start(writer!.id, undefined, 'renamed-writer')
  await machine.run(renamedWriter)
  assert.equal(agents.instance(renamedWriter).name, 'writer')
  assert.equal(agents.instance(oldPlanner).title, 'Project Planner', 'Removing one declaration retains its earlier work')
  await machine.selectInstallation('desk', selected.version, null)
  assert.deepEqual(agents.list(), [])
  assert.equal(await agents.start(writer!.id, undefined, 'old-writer'), oldWriter)
  const snapshot = await machine.export()
  await machine.close()
  machine = await compose(new MemoryStore(), [], 2, {load, clock, bundle: snapshot})
  agents = new Agents(machine, {limits}, clock)
  assert.deepEqual(agents.list(), [])
  assert.equal((await agents.instances()).items.length, 4)
  assert.deepEqual([oldWriter, oldPlanner, newWriter, renamedWriter].map(id => agents.instance(id).title),
    ['Writing Desk', 'Project Planner', 'Writing Studio', 'Writing Studio'])
  assert.deepEqual(await machine.export(), snapshot, 'Reopening does not rewrite historical provenance or reselect removed agents')
})

test('callable libraries and configured technical entries never implicitly publish agents', async t => {
  const machine = await compose(new MemoryStore(), [], 1, {load, clock})
  t.after(() => machine.close())
  const packaged = await machine.prepare(bundle(), []), bare = await machine.prepare(content(), [])
  await machine.selectInstallation('library', 0, packaged)
  await machine.selectInstallation('technical-content', 0, bare)
  const entry = machine.installations.find(item => item.root === packaged)!.installation.exports[0]!
  const agents = new Agents(machine, {limits, entry}, clock)
  assert.deepEqual(agents.list(), [], 'Callable exports, technical entry metadata and host pointers grant no launcher membership')
  assert.equal(agents.entry, undefined)
  assert.throws(() => agents.startEntry(undefined, 'implicit'), /No default entry/)
  const execution = await machine.invoke(packaged, 'flow', undefined, {...limits, deadline: clock.now() + limits.timeout}, 'library-call')
  assert.deepEqual(await machine.run(execution), {status: 'completed', content: 'Controlled result'})
})

test('a retained opening without origin resumes with its exact export grants when preparations share a target', async t => {
  const capabilities: Binding[] = ['read', 'write'].map(id => ({id, version: '1', tool: {
    definition: {name: id, description: 'Controlled capability'}, execute: async () => ({isError: false, content: null}),
  }}))
  const shared: Binding = {id: 'foreign/shared-flow', version: '1',
    definition: {name: 'flow', title: 'Shared technical flow', description: 'Continue the same retained work.'},
    port: {input: true, output: true, limits: {messages: 8, bytes: 8192, pending: 4}},
    step: () => ({state: {retained: true}, consume: [], calls: [], result: {status: 'completed', content: 'Original result'}}),
    resume: ({state}) => state}
  const foreign: CompositionLoader = (_read, _root, permissions, resources) => ({
    bindings: [...resources.filter(binding => permissions.includes(binding.id)), shared],
    exports: [{name: 'flow', target: shared.id, permissions, conversation: true}],
  })
  let machine = await compose(new MemoryStore(), capabilities, 1, {load: foreign, clock})
  t.after(() => machine.close())
  const bytes = bundle(declarations)
  const broad = await machine.prepare(bytes, ['read', 'write'])
  const narrow = await machine.prepare(bytes, ['read'])
  assert.notEqual(broad, narrow)
  assert.equal(machine.installations[0]!.installation.exports[0]!.target, machine.installations[1]!.installation.exports[0]!.target)
  const opened = await machine.invoke(narrow, 'flow', undefined, {...limits, deadline: clock.now() + limits.timeout},
    `instance:${address('retained-opening-without-origin').slice(7)}`)
  assert.deepEqual(await machine.run(opened), {status: 'completed', content: 'Original result'})
  const initial = machine.inspect(opened)
  assert.equal(initial.origin, undefined)
  assert.deepEqual(initial.permissions, ['read'])
  const snapshot = await machine.export()
  await machine.close()
  machine = await compose(new MemoryStore(), capabilities, 1, {load: foreign, clock, bundle: snapshot})
  assert.deepEqual(machine.installations[0]!.installation.exports[0]!.permissions, ['read', 'write'], 'The broader preparation remains first in retained acceptance order')
  const agents = new Agents(machine, {limits}, clock)
  assert.equal(agents.instance(opened).available, true)
  assert.equal(agents.instance(opened).title, 'Shared technical flow', 'An opening without provenance retains its recorded technical metadata')
  const resumed = await agents.resume(opened)
  assert.deepEqual(machine.inspect(resumed).permissions, ['read'], 'Finding the same target in another preparation must not widen the original grants')
  assert.deepEqual(machine.inspect(resumed).target, initial.target, 'Continuation retains the exact accepted binding, not only its target ID')
  assert.equal(machine.inspect(resumed).previousExecutionId, opened)
  assert.deepEqual(await machine.value(machine.inspect(resumed).state!), {retained: true})
  await machine.cancel(resumed)
})

test('source manifests own public descriptors and reject legacy or noncallable agent declarations', async t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-agent-manifests-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const path = join(root, 'manifest.yaml')
  writeFileSync(join(root, 'worker.md'), '---\nname: flow\ntitle: Technical Handler\ndescription: Return the input.\nlanguage: javascript\n---\nexport default input => input')
  writeFileSync(join(root, 'skill.md'), '---\nname: guidance\ndescription: Reusable drafting guidance.\n---\nUse direct verbs.')
  const definition = {package: {name: 'test/desk', version: '1'}, agents: declarations, exports: ['guidance']}
  writeFileSync(path, stringify(definition))
  const captured = importBundle(await buildFile(path)), read = (ref: string) => captured.memory.get(ref)
  const packaged = packageContent(read, captured.root), compiled = readComposition(read, packaged.root)
  assert.deepEqual(packaged.package!.agents, declarations)
  assert.equal(compiled.definition.entry, null, 'The compiler does not need a competing public entry')
  assert.equal(compiled.routines.find(item => item.definition.name === 'flow')!.definition.title, 'Technical Handler')
  assert.deepEqual(compiled.exports.map(item => item.definition.name).sort(), ['flow', 'guidance'], 'One package can supply agents and reusable instructions')
  for (const invalid of [
    {entry: 'flow'},
    {agents: declarations},
    {...definition, agents: {}},
    {...definition, agents: {writer: {...declarations.writer!, title: ''}}},
    {...definition, agents: {writer: {...declarations.writer!, description: '   '}}},
    {...definition, agents: {'bad/id': declarations.writer}},
    {...definition, agents: {writer: {...declarations.writer!, name: 'duplicate-name'}}},
    {...definition, agents: {writer: {...declarations.writer!, entry: 'missing'}}},
    {...definition, agents: {writer: {...declarations.writer!, entry: 'guidance'}}},
  ]) {
    writeFileSync(path, stringify(invalid))
    await assert.rejects(buildFile(path), /manifest|agent|exports require local|Unresolved source reference/i, JSON.stringify(invalid))
  }
})

test('receiving machines validate public entries before accepting a package preparation', async t => {
  const machine = await compose(new MemoryStore(), [], 1, {load, clock})
  t.after(() => machine.close())
  const bytes = bundle({writer: {...declarations.writer!, entry: 'unpublished'}})
  await assert.rejects(machine.prepare(bytes, []), /Agent "writer" requires a prepared callable export: unpublished/)
  assert.deepEqual(machine.installations, [])
  assert.deepEqual(machine.selections, [])
})

test('historical native metadata retains the complete accepted definition bounds during packaging', () => {
  for (const description of ['', 'Complete historical description. '.repeat(160)]) {
    const title = 'T'.repeat(256)
    const bytes = buildComposition([{path: 'flow.md', content: `---\n${stringify({name: 'flow', title, description, language: 'javascript'})}---\nexport default () => null`}], 'flow')
    const original = importBundle(bytes)
    const agents = historicalAgents(ref => original.memory.get(ref), original.root)!
    const packaged = importBundle(packageBundle(bytes, {name: 'test/historical', version: '1'}, agents))
    const retained = packageContent(ref => packaged.memory.get(ref), packaged.root)
    assert.equal(retained.root, original.root)
    assert.equal(retained.package!.agents!.flow!.title, title)
    assert.equal(retained.package!.agents!.flow!.description, description, 'Migration neither summarizes nor truncates previously accepted metadata')
  }
})

test('assembly startup chooses an explicit public agent when several agents share one callable', async t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-agent-startup-')), runtime = new JavaScript()
  t.after(async () => {await runtime.close(); rmSync(root, {recursive: true, force: true})})
  writeFileSync(join(root, 'manifest.yaml'), stringify({package: {name: 'test/desk', version: '1'}, agents: declarations}))
  writeFileSync(join(root, 'worker.md'), '---\nname: flow\ndescription: Return a startup result.\nlanguage: javascript\n---\nexport default () => "started"')
  const path = join(root, 'machine.yaml')
  const definition = {packages: [{id: 'desk', package: './manifest.yaml'}], entry: 'desk', startup: true, permissions: [], limits}
  const network: typeof fetch = async () => {throw new Error('This controlled test requires no network')}
  writeFileSync(path, stringify(definition))
  await assert.rejects(openAssembly(new MemoryStore(), await buildAssembly(path), [], {}, network, runtime), /installation#agent/)
  writeFileSync(path, stringify({...definition, entry: 'desk#planner'}))
  const opened = await openAssembly(new MemoryStore(), await buildAssembly(path), [], {}, network, runtime)
  t.after(() => opened.machine.close())
  const executionId = (await startAssembly(opened.machine, opened.assembly, Date.now()))!
  assert.deepEqual(await opened.machine.run(executionId), {status: 'completed', content: 'started'})
  const agents = new Agents(opened.machine, {entry: opened.assembly.entry, executionId, limits}, new SystemClock())
  assert.equal(agents.list().find(agent => agent.name === 'planner')!.executionId, executionId)
  assert.equal(agents.list().find(agent => agent.name === 'writer')!.executionId, undefined, 'A shared target does not make both public agents current')
  assert.equal(agents.instance(executionId).title, 'Project Planner')
  assert.equal(agents.entry, agents.list().find(agent => agent.name === 'planner')!.id)
  writeFileSync(path, stringify({...definition, entry: 'desk#missing'}))
  await assert.rejects(openAssembly(new MemoryStore(), await buildAssembly(path), [], {}, network, runtime), /no launcher/)
})

test('Home keeps its accepted startup across code updates, removal and reopening without borrowing a shared callable', async t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-home-update-')), runtime = new JavaScript()
  const store = join(root, 'machine.sqlite')
  t.after(async () => {await runtime.close(); rmSync(root, {recursive: true, force: true})})
  const manifest = join(root, 'manifest.yaml'), path = join(root, 'machine.yaml'), source = join(root, 'worker.md')
  writeFileSync(manifest, stringify({package: {name: 'test/desk', version: '1'}, agents: declarations}))
  writeFileSync(source, '---\nname: flow\ndescription: Return a retained result.\nlanguage: javascript\n---\nexport default () => "original"')
  writeFileSync(path, stringify({packages: [{id: 'desk', package: './manifest.yaml'}], entry: 'desk#writer', startup: true, permissions: [], limits}))
  const network: typeof fetch = async () => {throw new Error('Home must not use the network')}
  const bytes = await buildAssembly(path)
  let opened = await openAssembly(store, bytes, [], {}, network, runtime)
  t.after(() => opened.machine.close())
  const initial = (await startAssembly(opened.machine, opened.assembly, Date.now()))!
  assert.deepEqual(await opened.machine.run(initial), {status: 'completed', content: 'original'})
  const original = opened.machine.inspect(initial)
  let agents = new Agents(opened.machine, {...(opened.assembly.entry ? {entry: opened.assembly.entry} : {}), entrySelection: opened.assembly.entrySelection!, startup: true, limits, executionId: initial}, new SystemClock())
  const publicId = agents.entry!
  assert.deepEqual(agents.home, {agentId: publicId, installation: 'desk', instanceId: initial})
  assert.equal(agents.list().find(agent => agent.name === 'planner')!.instanceId, undefined)
  assert.equal(await startAssembly(opened.machine, opened.assembly, Date.now() + limits.timeout), initial,
    'Even an ended startup is retained; reopening never replaces its conversation')
  writeFileSync(source, '---\nname: flow\ndescription: Return a revised result.\nlanguage: javascript\n---\nexport default () => "updated"')
  writeFileSync(manifest, stringify({package: {name: 'test/desk', version: '2'}, agents: declarations}))
  const updated = await opened.machine.prepare(await buildFile(manifest), [])
  const selected = await opened.machine.selectInstallation('desk', opened.machine.selections[0]!.version, updated)
  await opened.machine.close()
  opened = await openAssembly(store, bytes, [], {}, network, runtime)
  assert.notEqual(opened.assembly.entry!.target, original.target.id, 'The selected release really changes executable code')
  const resumed = await startAssembly(opened.machine, opened.assembly, Date.now())
  assert.equal(resumed, initial)
  agents = new Agents(opened.machine, {...(opened.assembly.entry ? {entry: opened.assembly.entry} : {}), entrySelection: opened.assembly.entrySelection!, startup: true, limits, executionId: resumed!}, new SystemClock())
  assert.equal(agents.home!.instanceId, initial)
  assert.equal(agents.entry, publicId)
  assert.deepEqual(opened.machine.inspect(initial), original, 'No accepted target, grants, outcome or provenance changed')
  assert.equal(opened.machine.executions.length, 1)
  assert.throws(() => new Agents(opened.machine, {entry: opened.assembly.entry, limits, entrySelection: {id: 'desk', agent: 'planner'}, executionId: initial}, new SystemClock()), /does not match/)
  await opened.machine.selectInstallation('desk', selected.version, null)
  await opened.machine.close()
  opened = await openAssembly(store, bytes, [], {}, network, runtime)
  assert.equal(opened.assembly.entry, undefined)
  const retained = await startAssembly(opened.machine, opened.assembly, Date.now())
  assert.equal(retained, initial, 'A removed selection keeps its Home history without reinstalling it')
  agents = new Agents(opened.machine, {...(opened.assembly.entry ? {entry: opened.assembly.entry} : {}), entrySelection: opened.assembly.entrySelection!, startup: true, limits, executionId: retained!}, new SystemClock())
  assert.equal(agents.entry, undefined)
  assert.deepEqual(agents.list(), [])
  assert.deepEqual(agents.home, {agentId: publicId, installation: 'desk', instanceId: initial})
  assert.deepEqual(opened.machine.inspect(initial), original)
})

test('pre-contract selections migrate once without changing accepted behavior, grants, documents or original history', async t => {
  // Captured with the pre-manifest implementation, not reconstructed using the
  // migration under test. The fixture owns an isolated machine and no real keys.
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/agent-manifest-history.json', import.meta.url), 'utf8')) as {
    preparation: string; selection: {id: string; root: string; preparation: string; version: number};
    execution: string; agentId: string; records: string[];
  }
  const store = new MemoryStore(fixture.records)
  let machine = await compose(store, [historicalCapability], 1, {load: historicalLoad, clock})
  t.after(() => machine.close())
  const original = machine.installations.find(item => item.root === fixture.preparation)!
  const selected = machine.selections.find(item => item.id === 'desk')!
  const migrated = machine.installations.find(item => item.root === selected.preparation)!
  assert.notEqual(selected.preparation, fixture.preparation)
  assert.equal(migrated.installation.composition.$ref, original.installation.composition.$ref)
  assert.deepEqual(migrated.installation.bindings, original.installation.bindings)
  assert.deepEqual(migrated.installation.permissions, ['echo'])
  assert.deepEqual(migrated.installation.exports, original.installation.exports)
  assert.deepEqual(migrated.agents, {flow: {title: 'Historical Agent', description: 'Historical agent description', entry: 'flow'}})
  assert.equal(migrated.package!.name, 'test/historical')
  assert.equal(machine.selections.find(item => item.id === 'removed')!.root, null)
  assert.deepEqual((await machine.state!.get('documents', 'saved')).value, {text: 'User-owned document'})
  const agents = new Agents(machine, {limits}, clock)
  assert.deepEqual(agents.list().map(agent => agent.id), [fixture.agentId])
  assert.equal(agents.instance(fixture.execution).title, 'Historical Agent')
  assert.deepEqual(machine.inspect(fixture.execution).outcome, {status: 'completed', content: 'Historical result'})
  assert.equal(machine.inspect(fixture.execution).origin, undefined, 'Migration does not invent provenance for already accepted work')
  const records = await Array.fromAsync(store.read())
  assert.deepEqual(records.slice(0, fixture.records.length), fixture.records, 'Every original commit remains byte-for-byte unchanged')
  await machine.close()
  const reopened = new MemoryStore(records)
  machine = await compose(reopened, [historicalCapability], 1, {load: historicalLoad, clock})
  assert.deepEqual(machine.selections.find(item => item.id === 'desk'), selected)
  assert.deepEqual(await Array.fromAsync(reopened.read()), records, 'The migration neither repeats nor changes its selected preparation on reopen')
})

test('an interrupted selection migration reconciles accepted commits without duplicating authority or replaying work', async t => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/agent-manifest-history.json', import.meta.url), 'utf8')) as {
    preparation: string; execution: string; agentId: string; records: string[];
  }
  const records = fixture.records.map(record => ({sequence: (JSON.parse(record) as {commit: {sequence: number}}).commit.sequence, record}))
  for (const offset of [0, 1]) for (const after of [false, true]) {
    const failing = new FaultStore()
    await failing.initialize(records)
    failing.failAt = records.at(-1)!.sequence + 1 + offset
    failing.after = after
    await assert.rejects(compose(failing, [historicalCapability], 1, {load: historicalLoad, clock}), /Injected/)
    const accepted = await Array.fromAsync(failing.read())
    assert.deepEqual(accepted.slice(0, fixture.records.length), fixture.records)
    const store = new MemoryStore(accepted), machine = await compose(store, [historicalCapability], 1, {load: historicalLoad, clock})
    t.after(() => machine.close())
    const agents = new Agents(machine, {limits}, clock)
    assert.deepEqual(agents.list().map(agent => agent.id), [fixture.agentId])
    assert.equal(machine.installations.length, 2, 'Original preparation and one metadata successor are the only accepted preparations')
    assert.equal(machine.executions.length, 1, 'Neither migration nor reconciliation replays the historical execution')
    assert.deepEqual(machine.inspect(fixture.execution).outcome, {status: 'completed', content: 'Historical result'})
    assert.deepEqual(machine.installations.map(item => item.installation.permissions), [['echo'], ['echo']])
    assert.deepEqual((await machine.state!.get('machine.migrations', 'agent-manifests')).value, {completed: true, unnamed: []})
  }
})

test('a retained unprepared default gains manifest metadata once and remains pending until its actual resource returns', async t => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/agent-manifest-pending-history.json', import.meta.url), 'utf8')) as {
    source: string; composition: string; assembly: string; records: string[];
  }
  const root = mkdtempSync(join(tmpdir(), 'berry-pending-agent-')), runtime = new JavaScript()
  t.after(async () => {await runtime.close(); rmSync(root, {recursive: true, force: true})})
  writeFileSync(join(root, 'manifest.yaml'), stringify({package: {name: 'test/replacement', version: '2'},
    agents: {replacement: {title: 'New Distribution Default', description: 'A changed default must not replace pending content.', entry: 'replacement'}}}))
  writeFileSync(join(root, 'replacement.md'), '---\nname: replacement\ndescription: Changed default implementation\nlanguage: javascript\n---\nexport default () => "Changed default"')
  writeFileSync(join(root, 'machine.yaml'), stringify({packages: [{id: 'desk', package: './manifest.yaml'}], entry: 'desk', startup: true, permissions: [], limits}))
  const changedDefaults = await buildAssembly(join(root, 'machine.yaml'))
  const components = {managed: true as const, bind: () => []}
  const network: typeof fetch = async () => {throw new Error('Pending configuration upgrade requires no network')}
  const fresh = new MemoryStore()
  await assert.rejects(openAssembly(fresh, Buffer.from(fixture.assembly, 'base64'), components, {}, network, runtime), /no launcher/,
    'A fresh machine must not infer a public agent from an old technical entry')
  await assert.rejects(openAssembly(new MemoryStore(await Array.fromAsync(fresh.read())), Buffer.from(fixture.assembly, 'base64'), components, {}, network, runtime), /no launcher/,
    'A failed fresh opening and a completed migration record without a source witness cannot authorize inference after restarting')
  let store = new MemoryStore(fixture.records)
  const pending = await openAssembly(store, changedDefaults, components, {}, network)
  t.after(() => pending.machine.close())
  assert.deepEqual(pending.machine.selections, [])
  assert.equal(pending.assembly.pending!.length, 1)
  assert.match(pending.assembly.pending![0]!.reason, /JavaScript runtime is unavailable/)
  assert.equal(pending.assembly.entry, undefined)
  const observation = await new AssemblyStatus(pending.machine, pending.assembly, clock).read(new AbortController().signal)
  assert.deepEqual(observation.pending[0]!.agents.map(({name, title, description}) => ({name, title, description})),
    [{name: 'flow', title: 'Pending Agent', description: 'Finish the retained setup.'}], 'Pending metadata comes from retained source, not new defaults')
  assert.deepEqual(new Agents(pending.machine, {limits}, clock).list(), [], 'A declaration is not an accepted executable preparation')
  const source = await pending.machine.state!.get('machine.configuration', 'source')
  assert.notEqual((source.value as {$ref: string}).$ref, fixture.source)
  const upgraded = importBundle(pending.assembly.installations[0]!.bundle)
  const packaged = packageContent(ref => upgraded.memory.get(ref), upgraded.root)
  assert.equal(packaged.root, fixture.composition, 'Source migration preserves the exact previously captured behavior')
  assert.deepEqual(packaged.package!.agents, {flow: {title: 'Pending Agent', description: 'Finish the retained setup.', entry: 'flow'}})
  assert.deepEqual((await pending.machine.state!.get('machine.migrations', 'agent-manifests')).value,
    {completed: true, unnamed: [reference(upgraded.root)]})
  assert.deepEqual((await pending.machine.state!.get('documents', 'saved')).value, {text: 'Pending machine document'})
  const records = await Array.fromAsync(store.read())
  assert.deepEqual(records.slice(0, fixture.records.length), fixture.records)
  await pending.machine.close()
  store = new MemoryStore(records)
  const restored = await openAssembly(store, changedDefaults, components, {}, network, runtime)
  t.after(() => restored.machine.close())
  assert.deepEqual(restored.assembly.pending, [])
  assert.deepEqual(await restored.machine.state!.get('machine.configuration', 'source'), source, 'Resource recovery does not repeat migration or change the pinned source')
  assert.equal(restored.machine.selections.length, 1)
  const agents = new Agents(restored.machine, {entry: restored.assembly.entry, limits}, new SystemClock())
  assert.deepEqual(agents.list().map(agent => [agent.name, agent.title]), [['flow', 'Pending Agent']])
  assert.equal(agents.list()[0]!.id, observation.pending[0]!.agents[0]!.id, 'Readiness cannot replace a public agent identity')
  const execution = (await startAssembly(restored.machine, restored.assembly, Date.now()))!
  assert.deepEqual(await restored.machine.run(execution), {status: 'completed', content: 'Original pending result'})
  assert.deepEqual((await restored.machine.state!.get('documents', 'saved')).value, {text: 'Pending machine document'})
  const namedBytes = await buildFile(join(root, 'manifest.yaml'))
  const namedPreparation = await restored.machine.prepare(namedBytes, [])
  const named = await restored.machine.selectInstallation('desk', restored.machine.selections[0]!.version, namedPreparation)
  assert.equal(agents.list()[0]!.title, 'New Distribution Default', 'An explicitly selected named release may adopt an exactly witnessed former unnamed package')
  assert.equal(agents.instance(execution).title, 'Pending Agent', 'Name adoption leaves previously opened work on its original package')
  const different = importBundle(namedBytes)
  const foreign = different.memory.put({...packageContent(ref => different.memory.get(ref), different.root).package!, name: 'test/unrelated'})
  const foreignPreparation = await restored.machine.prepare(exportBundle(different.memory, foreign), [])
  await assert.rejects(restored.machine.selectInstallation('desk', named.version, foreignPreparation), /retain its distribution name/,
    'Once a named release is selected, the old source witness cannot authorize another distribution-name change')
})

test('pending multi-agent declarations remain inspectable and an explicit removal survives reopening', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-configured-agents-'))
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  writeFileSync(join(directory, 'manifest.yaml'), stringify({package: {name: 'test/desk', version: '1'}, agents: declarations}))
  writeFileSync(join(directory, 'flow.md'), '---\nname: flow\ndescription: Configured agent witness\nlanguage: javascript\n---\nexport default () => "unused"')
  writeFileSync(join(directory, 'machine.yaml'), stringify({packages: [{id: 'desk', package: './manifest.yaml'}], entry: 'desk#writer', startup: true, permissions: [], limits}))
  const bytes = await buildAssembly(join(directory, 'machine.yaml')), components = {managed: true as const, bind: () => []}
  const network: typeof fetch = async () => {throw new Error('Inspecting configured agents requires no network')}
  const store = new MemoryStore(), opened = await openAssembly(store, bytes, components, {}, network)
  t.after(() => opened.machine.close())
  const status = new AssemblyStatus(opened.machine, opened.assembly, clock), signal = new AbortController().signal
  assert.deepEqual((await status.read(signal)).pending[0]!.agents.map(item => item.title), ['Project Planner', 'Writing Desk'])
  const home = new Agents(opened.machine, {entrySelection: opened.assembly.entrySelection!, startup: true, limits}, clock).home!
  assert.equal(home.instanceId, undefined)
  assert.equal(home.agentId, (await status.read(signal)).pending[0]!.agents.find(item => item.name === 'writer')!.id,
    'Pending Home names the configured public agent, not the first declaration in its bundle')
  assert.deepEqual(opened.machine.executions, [])
  await opened.machine.selectInstallation('desk', 0, null)
  assert.deepEqual(await status.read(signal), {pending: []}, 'Removal immediately updates the observed list')
  const records = await Array.fromAsync(store.read())
  await opened.machine.close()
  const restored = await openAssembly(new MemoryStore(records), bytes, components, {}, network)
  t.after(() => restored.machine.close())
  assert.deepEqual(await new AssemblyStatus(restored.machine, restored.assembly, clock).read(signal), {pending: []})
  assert.equal(restored.machine.selections[0]!.root, null)
  assert.deepEqual(restored.machine.executions, [])
})

test('selection migration preserves an exact pending source for a later managed opening', async t => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/agent-manifest-pending-history.json', import.meta.url), 'utf8')) as {
    source: string; composition: string; assembly: string; records: string[];
  }
  const store = new MemoryStore(fixture.records)
  const ordinary = await compose(store, [], 1, {load: () => ({bindings: [], exports: []})})
  t.after(() => ordinary.close())
  assert.deepEqual((await ordinary.state!.get('machine.migrations', 'agent-manifests')).value,
    {completed: true, unnamed: [], pendingSource: reference(fixture.source)})
  assert.deepEqual((await ordinary.state!.get('machine.configuration', 'source')).value, reference(fixture.source))
  const records = await Array.fromAsync(store.read())
  await ordinary.close()
  const runtime = new JavaScript()
  t.after(() => runtime.close())
  const restored = await openAssembly(new MemoryStore(records), Buffer.from(fixture.assembly, 'base64'),
    {managed: true, bind: () => []}, {}, async () => {throw new Error('No network')}, runtime)
  t.after(() => restored.machine.close())
  const agents = new Agents(restored.machine, {entry: restored.assembly.entry, limits}, new SystemClock())
  assert.deepEqual(agents.list().map(agent => agent.title), ['Pending Agent'])
  assert.equal(restored.machine.installations[0]!.installation.composition.$ref, fixture.composition)
  assert.deepEqual((await restored.machine.state!.get('machine.migrations', 'agent-manifests')).value,
    {completed: true, unnamed: [reference(restored.machine.selections[0]!.root!)]})
  const execution = (await startAssembly(restored.machine, restored.assembly, Date.now()))!
  assert.deepEqual(await restored.machine.run(execution), {status: 'completed', content: 'Original pending result'})
  assert.deepEqual((await restored.machine.state!.get('documents', 'saved')).value, {text: 'Pending machine document'})
})

test('retained source migration reconciles lost acknowledgements without losing selection completion or its exact witness', async t => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/agent-manifest-pending-history.json', import.meta.url), 'utf8')) as {
    source: string; composition: string; assembly: string; records: string[];
  }
  const original = new MemoryStore(fixture.records)
  const ordinary = await compose(original, [], 1, {load: () => ({bindings: [], exports: []})})
  const retained = await Array.fromAsync(original.read())
  await ordinary.close()
  const records = retained.map(record => ({sequence: (JSON.parse(record) as {commit: {sequence: number}}).commit.sequence, record}))
  const components = {managed: true as const, bind: () => []}
  const network: typeof fetch = async () => {throw new Error('No network')}
  for (const offset of [0, 1]) for (const after of [false, true]) {
    const failing = new FaultStore()
    await failing.initialize(records)
    failing.failAt = records.at(-1)!.sequence + 1 + offset
    failing.after = after
    await assert.rejects(openAssembly(failing, Buffer.from(fixture.assembly, 'base64'), components, {}, network), /Injected/)
    const accepted = await Array.fromAsync(failing.read())
    assert.deepEqual(accepted.slice(0, retained.length), retained)
    const store = new MemoryStore(accepted)
    const reopened = await openAssembly(store, Buffer.from(fixture.assembly, 'base64'), components, {}, network)
    t.after(() => reopened.machine.close())
    assert.deepEqual(reopened.machine.selections, [], 'Missing execution resources still defer preparation')
    assert.equal(reopened.assembly.pending!.length, 1)
    const captured = importBundle(reopened.assembly.installations[0]!.bundle)
    assert.equal(packageContent(ref => captured.memory.get(ref), captured.root).root, fixture.composition)
    assert.deepEqual((await reopened.machine.state!.get('machine.migrations', 'agent-manifests')).value,
      {completed: true, unnamed: [reference(captured.root)]})
    assert.deepEqual((await reopened.machine.state!.get('documents', 'saved')).value, {text: 'Pending machine document'})
  }
})
