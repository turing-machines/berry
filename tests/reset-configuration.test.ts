import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Reset, retainMachineSetup} from '../composition/reset.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, openAssembly} from '../composition/assembly.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {address} from '../machine/memory/value.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import {buildComposition} from '../native/build.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {Agents} from '../machine/agents.ts'

const initialLimits = {calls: 16, steps: 32, concurrency: 2, timeout: 30000}
const reviewedLimits = {calls: 24, steps: 72, concurrency: 3, timeout: 60000}
const signal = () => AbortSignal.timeout(10000)
const bundle = (name: string, result: string, publicAgent: boolean) => packageBundle(buildComposition([{path: 'entry.md', content: `---
name: entry
description: Controlled reset configuration witness.
language: javascript
---
export default () => ${JSON.stringify(result)}`}], 'entry', [], []), {name: `test/${name.toLowerCase()}`, version: '1'},
publicAgent ? {home: {title: name, description: 'Explicit public declaration.', entry: 'entry'}} : undefined)

function assembly(limits = initialLimits, changed = false) {
  const memory = new Memory()
  const packages = [
    ['home', bundle('Home', changed ? 'New distribution implementation' : 'Original implementation', true)],
    ['technical', bundle('technical', 'Not an agent declaration', false)],
  ] as const
  const selected = packages.map(([id, bytes]) => {
    const content = importBundle(bytes)
    memory.prepare(Array.from(content.memory.closure(content.root), ref => content.memory.get(ref))).publish()
    return {id, package: content.root, content: reference(content.root)}
  })
  return exportBundle(memory, memory.put({implementation: 'assembly-v1', capabilities: [], packages: selected,
    entry: 'home', startup: true, permissions: changed ? ['rtc.open_audio'] : [], limits}))
}

test('actual reset retains reviewed assembly limits and migration boundary while erasing behavioral activity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-reset-configuration-')), file = join(directory, 'machine.sqlite')
  let host: HostComponents | undefined, opened: Awaited<ReturnType<typeof openAssembly>> | undefined
  const close = async () => {await host?.close(); await opened?.machine.close(); host = undefined; opened = undefined}
  t.after(async () => {await close(); await rm(directory, {recursive: true, force: true})})
  const open = async (bytes: Uint8Array) => {
    host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
    opened = await openAssembly(file, bytes, host, {}, async () => {throw new Error('Reset qualification needs no network')}, host.code)
    return opened
  }
  const before = await open(assembly()), machine = before.machine, id = machine.id, generation = machine.generation
  const selectedHome = machine.selections.find(item => item.id === 'home')!
  const {timeout, ...allowance} = initialLimits
  const execution = await machine.invoke(selectedHome.preparation!, 'entry', undefined, {...allowance, deadline: Date.now() + timeout})
  assert.deepEqual(await machine.run(execution), {status: 'completed', content: 'Original implementation'})
  const privatePreparation = await machine.prepare(bundle('private-installed', 'Private installed code removed by reset', true), [])
  await machine.selectInstallation('private-installed', 0, privatePreparation)
  await machine.state!.set('private-data', 'erase', 0, 'Private application data removed by reset')
  const configuration = host!.channels(machine).find(channel => channel.name === 'configuration')!
  const view = await configuration.read(signal()) as any
  await configuration.send({action: 'limits', version: view.limits.version, limits: reviewedLimits}, signal())
  const source = await machine.state!.get('machine.configuration', 'source'), sourceRoot = (source.value as {$ref: string}).$ref
  const sourceBytes = await machine.export(sourceRoot)
  const migration = await machine.state!.get('machine.migrations', 'agent-manifests')
  assert.deepEqual(migration.value, {completed: true, unnamed: []})
  const ceiling = (await new MachinePermissions(machine.state!).read()).permissions
  await close()
  await mkdir(join(directory, 'workspace')); await writeFile(join(directory, 'workspace', 'erase.txt'), 'Private workspace data')
  const reset = new Reset(directory, retainMachineSetup)
  reset.request(id, generation); await reset.complete()
  assert.equal(reset.pending, false)

  // Inspect the erased generation before assembly is allowed to reconstruct any
  // defaults. Source references retain content, never preparations or grants.
  const retained = await History.open(new FileStore(file), () => {throw new Error('Identity must survive reset')})
  try {
    assert.equal(retained.machineId, id); assert.ok(retained.generation > generation)
    const state = new State(retained)
    assert.deepEqual((await state.get('machine.configuration', 'source')).value, source.value)
    assert.deepEqual(await retained.export(sourceRoot), sourceBytes)
    assert.deepEqual((await state.get('machine.migrations', 'agent-manifests')).value, migration.value)
    assert.deepEqual(state.keys('selected.installations'), []); assert.deepEqual(state.keys('installations'), [])
    assert.deepEqual((await new MachinePermissions(state).read()).permissions, ceiling)
    assert.equal((await state.get('private-data', 'erase')).value, null)
    await assert.rejects(retained.value(privatePreparation), /Unknown value/)
    await assert.rejects(retained.value(address('Private application data removed by reset')), /Unknown value/)
  } finally {await retained.close()}

  const after = await open(assembly({calls: 8192, steps: 24576, concurrency: 6, timeout: 86400000}, true))
  assert.equal(after.machine.id, id); assert.ok(after.machine.generation > generation)
  assert.deepEqual(after.assembly.limits, reviewedLimits)
  assert.deepEqual((await after.machine.state!.get('machine.configuration', 'source')).value, source.value)
  assert.deepEqual((await after.machine.state!.get('machine.migrations', 'agent-manifests')).value, migration.value)
  const limits = (await host!.channels(after.machine).find(channel => channel.name === 'configuration')!.read(signal()) as any).limits
  assert.deepEqual(limits.selected, reviewedLimits); assert.deepEqual(limits.applied, reviewedLimits); assert.equal(limits.reopenRequired, false)
  assert.deepEqual((await new MachinePermissions(after.machine.state!).read()).permissions, ceiling)
  assert.equal(after.machine.selections.find(item => item.id === 'home')!.root, selectedHome.root)
  assert.equal(after.machine.selections.some(item => item.id === 'private-installed'), false)
  const agents = new Agents(after.machine, {limits: after.assembly.limits}, new SystemClock()).list()
  assert.deepEqual(agents.map(agent => agent.title), ['Home'], 'Reset cannot reinterpret a technical entry as a public agent')
  assert.ok(agents[0]!.available)
  assert.deepEqual(after.machine.executions, [], 'Opening does not replay erased work')
})
