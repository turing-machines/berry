import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Reset} from '../composition/reset.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, openAssembly, buildAssembly} from '../composition/assembly.ts'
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

test('reset preserves every Tool captured by the actual Assistant and its dynamic reader', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-reset-assistant-')), file = join(directory, 'machine.sqlite')
  const bytes = await buildAssembly('assemblies/assistant/machine.yaml')
  let host: HostComponents | undefined, opened: Awaited<ReturnType<typeof openAssembly>> | undefined
  const close = async (finalize?: () => Promise<void>) => {await host?.close(); await opened?.machine.close(finalize); host = undefined; opened = undefined}
  t.after(async () => {await close(); await rm(directory, {recursive: true, force: true})})
  const open = async () => {
    await mkdir(join(directory, 'workspace'), {recursive: true})
    host = await new HostComponents({workspace: join(directory, 'workspace'), state: file, environment: {},
      credentialEnvironment: {OPENROUTER_API_KEY: 'controlled-unused-reset-key'}}, undefined, assemblyConfiguration(bytes)).open()
    opened = await openAssembly(file, bytes, host, {}, async () => {throw Error('No provider dispatch is needed')}, host.code)
    return opened.machine
  }
  const machine = await open(), before = machine.installations.filter(item => item.available)
  assert.ok(before.some(item => item.package?.agents?.home || Object.keys(item.agents).includes('assistant')))
  const original = new Map(machine.targets.map(target => [target.id, target]))
  const reset = new Reset(directory)
  reset.request(machine.id, machine.generation)
  await close(() => reset.capture(machine)); await reset.complete()
  const after = await open(), current = new Map(after.targets.map(target => [target.id, target]))
  const changed = before.flatMap(item => item.installation.bindings.filter(target => target.kind === 'tool'
    && address(current.get(target.id) ?? null) !== address(original.get(target.id) ?? null)).map(target => target.id))
  const unavailable = after.installations.filter(item => before.some(previous => previous.root === item.root) && !item.available)
  assert.deepEqual(unavailable.map(item => ({reason: item.reason, changed})), [])
})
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
  return exportBundle(memory, memory.put({implementation: 'assembly-v1', capabilities: ["machine.instance.state.read"], packages: selected,
    entry: 'home', startup: true, permissions: changed ? ["machine.instance.state.read", 'rtc.open_audio'] : ["machine.instance.state.read"], limits}))
}

test('actual reset rebuilds the selected machine configuration, including agents and removals, while erasing activity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-reset-configuration-')), file = join(directory, 'machine.sqlite')
  let host: HostComponents | undefined, opened: Awaited<ReturnType<typeof openAssembly>> | undefined
  const close = async (finalize?: () => Promise<void>) => {await host?.close(); await opened?.machine.close(finalize); host = undefined; opened = undefined}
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
  const privatePreparation = await machine.prepare(bundle('private-installed', 'Selected installed code survives reset', true), [])
  await machine.selectInstallation('private-installed', 0, privatePreparation)
  const connected = packageBundle(buildComposition([{path: 'entry.md', content: `---
name: entry
description: Read through an explicit machine connection.
language: javascript
tools: [read]
---
export default async (input, tools) => tools.read({key: "project"})`}], 'entry', [], ['read']), {name: 'test/connected', version: '1'},
  {connected: {title: 'Connected', description: 'Retained connections witness.', entry: 'entry'}})
  const connectedPreparation = await machine.prepare(connected, ["machine.instance.state.read"], {read: "machine.instance.state.read"})
  await machine.selectInstallation('connected', 0, connectedPreparation)
  const captured = machine.installations.find(item => item.root === connectedPreparation)!.installation.bindings
    .filter(target => target.kind === 'step')
  assert.ok(captured.length, 'The witness must include retained implementation inputs')
  const captures = await Promise.all(captured.map(async target => ({root: target.version, value: await machine.value(target.version)})))
  const unusedPreparation = await machine.prepare(bundle('unused', 'Unselected preparation removed by reset', true), [])
  const technical = machine.selections.find(item => item.id === 'technical')!
  await machine.selectInstallation('technical', technical.version, null)
  const selections = machine.selections.map(({version: _version, ...selection}) => selection)
  await machine.state!.set('private-data', 'erase', 0, 'Private application data removed by reset')
  const configuration = host!.channels(machine).find(channel => channel.name === 'configuration')!
  const view = await configuration.read(signal()) as any
  await configuration.send({action: 'limits', version: view.limits.version, limits: reviewedLimits}, signal())
  const source = await machine.state!.get('machine.configuration', 'source'), sourceRoot = (source.value as {$ref: string}).$ref
  const sourceBytes = await machine.export(sourceRoot)
  const ceiling = (await new MachinePermissions(machine.state!).read()).permissions
  const reset = new Reset(directory, async () => {throw Error('Live reset must not reopen discarded History to capture configuration')})
  reset.request(id, generation)
  await close(() => reset.capture(machine))
  await mkdir(join(directory, 'workspace')); await writeFile(join(directory, 'workspace', 'erase.txt'), 'Private workspace data')
  await reset.complete()
  assert.equal(reset.pending, false)

  // Inspect the erased generation before assembly is allowed to reconstruct any
  // defaults. Only current configuration is retained, including exact selected
  // preparations. Unselected preparations and application state are activity.
  const retained = await History.open(new FileStore(file), () => {throw new Error('Identity must survive reset')})
  try {
    assert.equal(retained.machineId, id); assert.ok(retained.generation > generation)
    const state = new State(retained)
    assert.deepEqual((await state.get('machine.configuration', 'source')).value, source.value)
    assert.deepEqual(await retained.export(sourceRoot), sourceBytes)
    assert.deepEqual(state.keys('selected.installations'), ['connected', 'home', 'private-installed', 'technical'])
    assert.deepEqual(state.keys('installations'), [selectedHome.preparation!, privatePreparation, connectedPreparation].sort())
    assert.equal((await state.get('selected.installations', 'technical')).value, null)
    for (const capture of captures) assert.deepEqual(await retained.value(capture.root), capture.value)
    assert.deepEqual((await new MachinePermissions(state).read()).permissions, ceiling)
    assert.equal((await state.get('private-data', 'erase')).value, null)
    assert.ok(await retained.value(privatePreparation))
    await assert.rejects(retained.value(unusedPreparation), /Unknown value/)
    await assert.rejects(retained.value(address('Private application data removed by reset')), /Unknown value/)
  } finally {await retained.close()}

  const after = await open(assembly({calls: 8192, steps: 24576, concurrency: 6, timeout: 86400000}, true))
  assert.equal(after.machine.id, id); assert.ok(after.machine.generation > generation)
  assert.deepEqual(after.assembly.limits, reviewedLimits)
  assert.deepEqual((await after.machine.state!.get('machine.configuration', 'source')).value, source.value)
  const limits = (await host!.channels(after.machine).find(channel => channel.name === 'configuration')!.read(signal()) as any).limits
  assert.deepEqual(limits.selected, reviewedLimits); assert.deepEqual(limits.applied, reviewedLimits); assert.equal(limits.reopenRequired, false)
  // The ceiling follows the newer app: the permission it newly declares joins.
  assert.deepEqual((await new MachinePermissions(after.machine.state!).read()).permissions, [...ceiling, 'rtc.open_audio'])
  assert.equal(after.machine.selections.find(item => item.id === 'home')!.root, selectedHome.root)
  assert.deepEqual(after.machine.selections.map(({version: _version, ...selection}) => selection).sort((a, b) => a.id.localeCompare(b.id)),
    selections.sort((a, b) => a.id.localeCompare(b.id)))
  assert.deepEqual((await host!.channels(after.machine).find(channel => channel.name === 'configuration')!.read(signal()) as any).configuration, view.configuration)
  const agents = new Agents(after.machine, {limits: after.assembly.limits}, new SystemClock()).list()
  assert.deepEqual(agents.map(agent => agent.title).sort(), ['Connected', 'Home', 'private-installed'], 'Selected public agents survive, removed or technical entries cannot become launchers')
  assert.ok(agents.every(agent => agent.available))
  assert.deepEqual(after.machine.executions, [], 'Opening does not replay erased work')
  const fresh = await after.machine.invoke(privatePreparation, 'entry', undefined, {...allowance, deadline: Date.now() + timeout})
  assert.notEqual(fresh, execution)
  assert.deepEqual(await after.machine.run(fresh), {status: 'completed', content: 'Selected installed code survives reset'})
  const connectedRun = await after.machine.invoke(connectedPreparation, 'entry', undefined, {...allowance, deadline: Date.now() + timeout})
  assert.deepEqual(await after.machine.run(connectedRun), {status: 'completed', content: {version: 0, value: null}})
})
