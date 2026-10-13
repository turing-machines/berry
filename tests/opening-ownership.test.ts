import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {compose} from '../composition/compose.ts'
import {openAssembly} from '../composition/assembly.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Agents} from '../machine/agents.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import type {CompositionLoader} from '../machine/installations.ts'
import type {Binding} from '../machine/control/step.ts'
import {TestClock} from './helpers.ts'
import {retainDelegatedBindings} from '../composition/delegated-bindings.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {compositionLoader} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {buildComposition} from '../native/build.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {targetOf} from '../machine/control/step.ts'

test('restoring a delegated configuration does not reconstruct it once per accepted Tool', async t => {
  const runtime = new JavaScript(), names = Array.from({length: 16}, (_, index) => 'delegate_' + index)
  let constructions = 0
  const create = (grants: readonly string[]) => {
    constructions++
    const configuration = {implementation: 'bounded-delegation', grants: [...grants]}
    return {configurations: [configuration], bindings: names.map(id => ({id, version: address(configuration), tool: {
      definition: {name: id, description: 'Controlled delegation'}, execute: async () => ({isError: false, content: null}),
    }}))}
  }
  const old = create(['read.old']), memory = new Memory()
  const machine = await compose(new MemoryStore(), old.bindings, 1,
    {load: compositionLoader(new ModelCatalog([]), names, runtime)})
  t.after(async () => {await machine.close(); await runtime.close()})
  await machine.admit(exportBundle(memory, memory.put(old.configurations[0]!)))
  await machine.prepare(buildComposition([{path: 'entry.md', content: '---\nname: entry\ndescription: Controlled code\nlanguage: javascript\ntools: [' + names.join(', ') + ']\n---\nexport default () => null'}], 'entry', [], names), names)
  constructions = 0
  const retained = await retainDelegatedBindings(machine, ['read.old', 'read.new'], create)
  assert.equal(retained.size, names.length)
  assert.ok(constructions <= 3, 'One current and two candidates for the captured configuration, independent of its Tool count')
  for (const binding of old.bindings) assert.deepEqual(targetOf(retained.get(address(targetOf(binding)))!), targetOf(binding))
  const revoked = await retainDelegatedBindings(machine, ['read.new'], create)
  assert.equal(revoked.size, 0, 'A captured configuration never restores revoked grants')
})

test('opening retained technical code cannot manufacture an agent or replace the accepted selection', async t => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/agent-manifest-history.packed.json', import.meta.url), 'utf8')) as {
    preparation: string; selection: {id: string; root: string; preparation: string; version: number}; execution: string; records: string[];
  }
  const capability: Binding = {id: 'echo', version: '1', tool: {definition: {name: 'echo', description: 'Controlled capability'},
    execute: async () => {throw new Error('Opening cannot execute a capability')}}}
  const load: CompositionLoader = (read, root, permissions, resources) => {
    const {entry, result} = read(root) as {entry: string; result: string}, target = root + '/' + entry
    return {bindings: [...resources.filter(binding => permissions.includes(binding.id)), {id: target, version: root,
      definition: {name: entry, title: 'Historical Agent', description: 'Historical agent description'},
      step: () => ({state: null, consume: [], calls: [], result: {status: 'completed', content: result}})}],
      exports: [{name: entry, target, permissions}]}
  }
  load.describe = (read, root) => ({entry: (read(root) as {entry: string}).entry})
  const store = new MemoryStore(fixture.records), clock = new TestClock()
  const machine = await compose(store, [capability], 1, {load, clock})
  t.after(() => machine.close())
  assert.deepEqual(machine.selections.find(item => item.id === 'desk'), fixture.selection)
  assert.deepEqual(new Agents(machine, {limits: {calls: 16, steps: 32, concurrency: 2, timeout: 30000}}, clock).list(), [])
  assert.equal(machine.installations.length, 1)
  assert.equal(machine.installations[0]!.root, fixture.preparation)
  assert.deepEqual(await machine.outcome(machine.inspect(fixture.execution).outcome!), {status: 'completed', content: 'Historical result'})
  assert.deepEqual((await machine.state!.get('documents', 'saved')).value, {text: 'User-owned document'})
  assert.deepEqual(await Array.fromAsync(store.read()), fixture.records, 'Opening accepted code is observational, not a metadata migration')
})

test('an old retained assembly cannot gain agent declarations while opening or change its pinned source', async t => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/agent-manifest-pending-history.packed.json', import.meta.url), 'utf8')) as {
    source: string; assembly: string; records: string[];
  }
  const store = new MemoryStore(fixture.records), runtime = new JavaScript()
  t.after(() => runtime.close())
  const network: typeof fetch = async () => {throw new Error('Opening must not perform external work')}
  await assert.rejects(openAssembly(store, Buffer.from(fixture.assembly, 'base64'),
    {managed: true, bind: () => []}, {}, network, runtime), /no launcher|public package content/)
  const records = await Array.fromAsync(store.read())
  assert.deepEqual(records.slice(0, fixture.records.length), fixture.records)
  const history = await History.open(new MemoryStore(records), () => {throw new Error('Existing identity required')})
  t.after(() => history.close())
  const state = new State(history)
  assert.deepEqual((await state.get('machine.configuration', 'source')).value, {$ref: fixture.source})
  assert.deepEqual((await state.get('documents', 'saved')).value, {text: 'Pending machine document'})
  assert.equal((await state.get('machine.migrations', 'agent-manifests')).version, 0)
})

test('past permission selections cannot supply missing delegated constructor inputs', async t => {
  const runtime = new JavaScript(), grants = ['read.old']
  const create = (grants: readonly string[]) => {
    const configuration = {implementation: 'controlled-delegation', grants: [...grants]}
    const binding: Binding = {id: 'delegate', version: address(configuration), tool: {
      definition: {name: 'delegate', description: 'Controlled delegation'}, execute: async () => ({isError: false, content: null}),
    }}
    return {configurations: [configuration] as Json[], bindings: [binding]}
  }
  const machine = await compose(new MemoryStore(), create(grants).bindings, 1,
    {load: compositionLoader(new ModelCatalog([]), ['delegate'], runtime)})
  t.after(async () => {await machine.close(); await runtime.close()})
  const authority = new MachinePermissions(machine.state!)
  const original = await authority.initialize(grants)
  await machine.prepare(buildComposition([{path: 'entry.md', content: '---\nname: entry\ndescription: Controlled code\nlanguage: javascript\ntools: [delegate]\n---\nexport default () => null'}], 'entry', [], ['delegate']), ['delegate'])
  await authority.select(original.version, [...grants, 'read.new'])
  const retained = await retainDelegatedBindings(machine, ['read.old', 'read.new'], create)
  assert.equal(retained.size, 0, 'Permission history is not retained implementation configuration')
  await assert.rejects(machine.value(create(grants).bindings[0]!.version), /Unknown value/)
})
