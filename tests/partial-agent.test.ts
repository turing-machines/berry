import {test} from 'node:test'
import assert from 'node:assert/strict'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {Agents} from '../machine/agents.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import type {ToolResult} from '../machine/control/tool.ts'

test('missing optional operations warn without blocking available work or replaying an earlier uncertain effect', async t => {
  const runtime = new JavaScript(), store = new MemoryStore()
  t.after(() => runtime.close())
  const limits = () => ({calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 10000})
  const ready: Binding = {id: 'ready', version: '1', tool: {definition: {name: 'ready', description: 'Available operation'},
    execute: async () => ({isError: false, content: 'available result'})}}
  let effects = 0, dispatched!: () => void, finish!: (result: ToolResult) => void
  const started = new Promise<void>(resolve => {dispatched = resolve})
  const absent: Binding = {id: 'optional', version: '1', tool: {definition: {name: 'optional', description: 'Optional external operation'},
    execute: async () => {effects++; dispatched(); return new Promise(resolve => {finish = resolve})}}}
  const load = compositionLoader(new ModelCatalog([]), ['ready', 'optional', 'unused-grant'], runtime)
  const bytes = buildComposition([{path: 'agent.md', content: '---\nname: agent\ndescription: Works with available capabilities\nlanguage: javascript\ntools: [ready, optional]\n---\nexport default (input, tools) => input === "optional" ? tools.optional() : tools.ready()\n'}], 'agent', [], ['ready', 'optional'])
  const initial = await compose(store, [ready, absent], 1, {load})
  t.after(() => initial.close())
  const preparation = await initial.prepare(packageBundle(bytes, {name:'test/partial',version:'1'}, {agent:{title:'Partial agent',description:'Works with available capabilities',entry:'agent'}}), ['ready', 'optional', 'unused-grant'])
  const selected = await initial.selectInstallation('agent', 0, preparation)
  const interrupted = await initial.invoke(preparation, 'agent', 'optional', limits())
  const running = initial.run(interrupted)
  await started
  const retained = await Array.fromAsync(store.read())
  finish({isError: false, content: 'Original owner eventually observed completion'})
  await running; await initial.close()
  // The earlier unknown effect retains its reservation. Independent work needs
  // another machine slot; missing-resource handling never releases uncertainty.
  const restored = await compose(new MemoryStore(retained), [ready], 2, {load})
  t.after(() => restored.close())
  assert.deepEqual(restored.selections, [selected])
  assert.equal(restored.installations[0]!.available, true)
  assert.match(restored.installations[0]!.reason!, /Work may be incomplete.*optional/)
  assert.equal(restored.hasTarget(targetOf(absent)), false, 'Restoration retains descriptions without installing a fake Tool')
  const agents = new Agents(restored, {limits: {calls: 4, steps: 12, concurrency: 1, timeout: 10000}}, new SystemClock())
  assert.equal(agents.list()[0]!.available, true)
  assert.match(agents.list()[0]!.reason!, /optional/)
  await restored.run(interrupted)
  assert.ok(restored.inspect(interrupted).calls.some(call => call.target?.id === 'optional' && call.outcome?.status === 'unknown'))
  assert.equal(effects, 1, 'A missing resource cannot reconcile or replay the old dispatch')
  const working = await restored.invoke(preparation, 'agent', 'ready', limits())
  assert.deepEqual(await restored.run(working), {status: 'completed', content: 'available result'})
  const refused = await restored.invoke(preparation, 'agent', 'optional', limits())
  assert.match(JSON.stringify(await restored.run(refused)), /resource_unavailable/)
  assert.equal(effects, 1, 'The new attempt is refused before any external dispatch')
  restored.supply([{...absent, tool: {...absent.tool, execute: async () => {
    effects++; return {isError: false, content: 'Explicit new work after original access returned'}
  }}}])
  assert.equal(restored.installations[0]!.reason, undefined, 'Late availability is derived from Bindings without reopening or rewriting the preparation')
  const fresh = await restored.invoke(preparation, 'agent', 'optional', limits())
  assert.deepEqual(await restored.run(fresh), {status: 'completed', content: 'Explicit new work after original access returned'})
  assert.equal(effects, 2)
  assert.ok(restored.inspect(interrupted).calls.some(call => call.target?.id === 'optional' && call.outcome?.status === 'unknown'),
    'Returning access never rewrites an earlier uncertain effect')
  const after = await restored.export()
  await restored.close()
  const returned = await compose(new MemoryStore(), [ready, absent], 1, {load, bundle: after})
  t.after(() => returned.close())
  assert.equal(returned.installations[0]!.available, true)
  assert.equal(returned.installations[0]!.reason, undefined)
  assert.deepEqual(await returned.outcome(returned.inspect(working).outcome!), {status: 'completed', content: 'available result'})
  assert.equal(effects, 2)
})
