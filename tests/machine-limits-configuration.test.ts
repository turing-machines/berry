import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {stringify} from 'yaml'
import {assemblyConfiguration, buildAssembly, openAssembly, type Assembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {developmentNames} from '../composition/development.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ComponentManager} from '../machine/components.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import type {Machine} from '../machine/machine.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import type {Json} from '../machine/memory/value.ts'
import {TestComponent} from './fixtures/component.ts'

const oldLimits = {calls: 1024, steps: 3072, concurrency: 2, timeout: 3600000}
const reviewedLimits = {calls: 8192, steps: 24576, concurrency: 6, timeout: 3600000}
const signal = () => AbortSignal.timeout(10000)

test('retained limits and model preference change only through explicit review and reopening', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-machine-limits-')), declaration = join(directory, 'machine.yaml')
  const initial = {models: {preference: []}, packages: {"held": {version: "1"}, "berry/web": {version: "4"}, "test/limits": {version: "1", source: './package.yaml'}},
    capabilities: ['begin-held', 'hold', ...developmentNames], entry: "test/limits", permissions: ['hold', "machine.package.inspect"], limits: oldLimits}
  await writeFile(join(directory, 'package.yaml'), "kind: agent\nname: test/limits\nversion: \"1\"\ntitle: Retained agent\ndescription: Limits witness\nentry: agent\n")
  await writeFile(join(directory, 'agent.md'), "---\nname: agent\ndescription: Retained development consumer\nlanguage: javascript\ntools: [machine.package.inspect]\n---\nexport default () => \"retained\"\n")
  await writeFile(declaration, stringify(initial))
  let store = new MemoryStore(), host: HostComponents | undefined, machine: Machine | undefined, assembly: Assembly
  const active = new Set<string>()
  const hold: Binding = {id: 'hold', version: '1', tool: {definition: {name: 'hold', description: 'Hold a controlled physical slot'},
    execute: async (_input, context) => {
      active.add(context.id)
      try {await new Promise<void>(resolve => context.signal.aborted ? resolve() : context.signal.addEventListener('abort', () => resolve(), {once: true}))}
      finally {active.delete(context.id)}
      return {isError: false, content: 'released'}
    }}}
  const begin: Binding = {id: 'begin-held', version: '1', definition: {name: 'begin-held', description: 'Request one held call'},
    step: ({state, results}) => state === null ? {state: true, calls: [{target: 'hold'}], consume: []}
      : {state: true, calls: [], consume: results.map(result => result.id), result: results[0]!.outcome}}
  const open = async () => {
    const bytes = await buildAssembly(declaration)
    const component = new TestComponent<ComponentContribution, []>('held', [], () => ({value: {bindings: [begin, hold]}}))
    host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), [{targets: ['begin-held', 'hold'], component}]).open()
    const opened = await openAssembly(store, bytes, host, {}, async () => {throw new Error('No network in the limits witness')}, host.code)
    machine = opened.machine; assembly = opened.assembly
  }
  const close = async () => {
    await host?.close(); await machine?.close()
    store = new MemoryStore(await Array.fromAsync(store.read()))
    host = undefined; machine = undefined
  }
  t.after(async () => {await close(); await rm(directory, {recursive: true, force: true})})
  const configuration = () => host!.channels(machine!).find(channel => channel.name === 'configuration')!
  const selectedSource = () => machine!.state!.get('machine.configuration', 'source')
  const view = () => configuration().read(signal()) as Promise<any>
  const occupy = async (expected: number) => {
    assert.equal(active.size, 0)
    // Independent allowances isolate the actual global scheduler capacity from
    // each invocation's own one-slot limit.
    const ids = await Promise.all(Array.from({length: 6}, () => machine!.start('begin-held', undefined, ['hold'],
      {calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 10000})))
    const running = ids.map(id => machine!.run(id))
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && (active.size < expected || ids.some(id => machine!.inspect(id).calls.length !== 1))) await delay(10)
    await delay(50)
    assert.equal(active.size, expected, 'Actual simultaneous Tool uses follow the retained global capacity')
    assert.equal(ids.filter(id => machine!.inspect(id).calls[0]?.dispatched).length, expected)
    return {ids, async close() {await Promise.all(ids.map(id => machine!.cancel(id))); await Promise.all(running); assert.equal(active.size, 0)}}
  }

  await open()
  const identity = machine!.id, accepted = machine!.selections[0]!, preparation = machine!.installations.find(item => item.root === accepted.preparation)!.installation
  const oldDevelopment = preparation.bindings.find(target => target.id === "machine.package.inspect")!
  assert.ok(oldDevelopment)
  const work = await machine!.invoke(accepted.preparation!, 'agent', undefined, {calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 10000})
  assert.deepEqual(await machine!.run(work), {status: 'completed', content: 'retained'})
  const originalWork = machine!.inspect(work)
  const selectedModels = {preference: ['openrouter-grok-4.7-stream', 'openrouter-grok-4.7', 'openrouter-jev']}
  let current = await view()
  await configuration().send({id: 'web', version: current.versions.web, selection: null}, signal())
  const permissions = await new MachinePermissions(machine!.state!).read(), selections = machine!.selections
  const componentSelections = await new ComponentManager(machine!.state!, []).list()
  const originalSource = await selectedSource(), originalDeclaration = await machine!.value((originalSource.value as {$ref: string}).$ref)
  assert.deepEqual(current.limits, {version: originalSource.version, selected: oldLimits, applied: oldLimits, reopenRequired: false})
  const first = await occupy(2); await first.close()
  await close()

  await writeFile(declaration, stringify({...initial, limits: reviewedLimits, packages: {...initial.packages, 'berry/serper': {version: '1'}}}))
  await open()
  assert.deepEqual(assembly!.limits, oldLimits)
  current = await view()
  assert.deepEqual(current.limits.selected, oldLimits)
  assert.deepEqual(current.limits.applied, oldLimits)
  assert.equal(current.limits.reopenRequired, false)
  assert.deepEqual(await selectedSource(), originalSource, 'New distribution defaults do not update the saved source')
  const held = await occupy(2), beforeCalls = held.ids.map(id => machine!.inspect(id).limits)
  const unchangedRevision = machine!.revision
  for (const request of [
    {action: 'limits', version: current.limits.version - 1, limits: reviewedLimits},
    ...[{...reviewedLimits, calls: -1}, {...reviewedLimits, steps: 0}, {...reviewedLimits, concurrency: 1.5}, {...reviewedLimits, timeout: 0},
      {...reviewedLimits, extra: 1}, {calls: 4}, null].map(limits => ({action: 'limits', version: current.limits.version, limits})),
    {action: 'limits', version: current.limits.version, limits: reviewedLimits, permissions: ['unexpected']},
  ]) await assert.rejects(configuration().send(request as Json, signal()))
  assert.equal(machine!.revision, unchangedRevision, 'Malformed and stale reviews do not append source content or State')
  assert.deepEqual(await selectedSource(), originalSource)
  const reviewed = await configuration().send({action: 'limits', version: current.limits.version, limits: reviewedLimits}, signal()) as any
  assert.deepEqual(reviewed.limits.selected, reviewedLimits)
  assert.deepEqual(reviewed.limits.applied, oldLimits)
  assert.equal(reviewed.limits.reopenRequired, true)
  assert.notEqual(reviewed.limits.version, current.limits.version)
  assert.deepEqual((await view()).limits, reviewed.limits, 'Obtaining channels again cannot relabel pending limits as applied')
  let changedSource = await selectedSource()
  assert.deepEqual(await machine!.value((changedSource.value as {$ref: string}).$ref), {...originalDeclaration as object, limits: reviewedLimits})
  assert.deepEqual(await machine!.value((originalSource.value as {$ref: string}).$ref), originalDeclaration)
  await assert.rejects(configuration().send({action: 'limits', version: current.limits.version, limits: reviewedLimits}, signal()), /version conflict/)
  assert.deepEqual(held.ids.map(id => machine!.inspect(id).limits), beforeCalls)
  assert.deepEqual(assembly!.limits, oldLimits)
  const modelsBefore = (await view()).models
  assert.deepEqual(modelsBefore.selected, {preference: []})
  for (const request of [
    {action: 'models', version: modelsBefore.version - 1, models: selectedModels},
    {action: 'models', version: modelsBefore.version, models: {preference: ['@models.generation.request']}},
    {action: 'models', version: modelsBefore.version, models: selectedModels, permissions: ['unexpected']},
  ]) await assert.rejects(configuration().send(request as Json, signal()))
  const selected = await configuration().send({action: 'models', version: modelsBefore.version, models: selectedModels}, signal()) as any
  assert.deepEqual(selected.models.selected, selectedModels)
  assert.deepEqual(selected.models.applied, {preference: []})
  assert.equal(selected.models.reopenRequired, true)
  assert.deepEqual(selected.limits.selected, reviewedLimits, 'Independent selection preserves pending limits')
  await assert.rejects(configuration().send({action: 'models', version: modelsBefore.version, models: selectedModels}, signal()), /version conflict/)
  changedSource = await selectedSource()
  assert.deepEqual(held.ids.map(id => machine!.inspect(id).limits), beforeCalls)
  await delay(50); assert.equal(active.size, 2)
  await held.close()
  const stillOriginal = await occupy(2); await stillOriginal.close()
  await close(); await open()

  assert.equal(machine!.id, identity)
  assert.deepEqual(assembly!.limits, reviewedLimits)
  assert.deepEqual((await view()).limits, {version: changedSource.version, selected: reviewedLimits, applied: reviewedLimits, reopenRequired: false})
  assert.deepEqual((await view()).models, {version: changedSource.version, selected: selectedModels, applied: selectedModels, reopenRequired: false})
  const expanded = await occupy(6); await expanded.close()
  assert.deepEqual(machine!.selections, selections)
  assert.deepEqual(await new ComponentManager(machine!.state!, []).list(), componentSelections)
  assert.deepEqual(await new MachinePermissions(machine!.state!).read(), permissions)
  assert.deepEqual(machine!.inspect(work), originalWork)
  assert.deepEqual(machine!.installations.find(item => item.root === accepted.preparation)!.installation, preparation)
  assert.ok(machine!.installations.find(item => item.root === accepted.preparation)!.available)
  assert.ok(machine!.hasTarget(oldDevelopment), 'Captured Development Targets survive an explicit limits update')
  assert.notDeepEqual(machine!.targets.find(target => target.id === "machine.package.inspect"), oldDevelopment)
})
