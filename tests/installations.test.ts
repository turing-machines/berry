import { developmentAccess } from '../composition/development.ts'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ModelCatalog, type GenerationDescriptor, type ClassificationDescriptor } from '../machine/models/catalog.ts'
import type { ClassificationInput } from '../machine/models/classification.ts'
import type { Generation, GenerationInput, GenerationResult } from '../machine/models/generation.ts'
import { address, type Json } from '../machine/memory/value.ts'
import { Memory, reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { link, type PendingValue } from '../machine/memory/link.ts'
import { History } from '../machine/history/history.ts'
import { Installations } from '../machine/installations.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { Control } from '../machine/control/control.ts'
import { Machine } from '../machine/machine.ts'
import { Agents } from '../machine/agents.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { compose } from '../composition/compose.ts'
import { buildComposition, readComposition } from '../routines/build.ts'
import { compositionLoader } from '../routines/load.ts'
import { developmentTools, developmentNames } from '../routines/development.ts'
import { FaultStore, TestClock, limits } from './helpers.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { checkAssembly, loadAssembly } from '../composition/assembly.ts'
import { writeFileSync } from 'node:fs'
import { tool, program, flush } from './helpers.ts'
import type { ToolResult } from '../machine/control/tool.ts'
import {Endpoint} from '../machine/endpoint.ts'

const javascript = new JavaScript()

test('an accepted module with an unsupported entry profile is unavailable without blocking machine reopening',async()=>{
  const memory=new Memory()
  const source=memory.put({source:{definition:{name:'obsolete',description:'Retained former code profile'},language:'javascript',
    code:'export function step(input) { return {state:null,consume:[],calls:[],result:{status:"completed",content:input}} }',tools:[]},references:[]})
  const oldRoot=memory.put({implementation:'composition-v1',entry:'obsolete',routines:[reference(source)],exports:[],requirements:[]})
  const native=compositionLoader(new ModelCatalog([]),[],javascript)
  const store=new MemoryStore()
  // Retain an already accepted receipt without introducing an old code reader
  // or executing it. New authoring still rejects this unsupported profile.
  const first=await compose(store,[],1,{load:(read,root,permissions,resources)=>root===oldRoot?{
    bindings:[{id:'obsolete',version:'recorded-before-change',definition:{name:'obsolete',description:'Retained former code profile'},
      step:()=>{throw new Error('Historical fixture must never execute')}}],
    exports:[{name:'obsolete',target:'obsolete',permissions:[]}],
  }:native(read,root,permissions,resources)})
  const old=await first.install(exportBundle(memory,oldRoot),[])
  const good=await first.install(buildComposition([{path:'main.md',content:'---\nname: healthy\ndescription: Current profile\nlanguage: javascript\n---\nexport default ()=>"OK"'}],'healthy'),[])
  const snapshot=await first.export(), records=await Array.fromAsync(store.read())
  await first.close()
  const reopened=await compose(new MemoryStore(records),[],1,{load:native})
  try {
    assert.deepEqual(await reopened.export(),snapshot)
    assert.equal(reopened.installations.find(i=>i.root===old)!.available,false)
    assert.match(reopened.installations.find(i=>i.root===old)!.reason!,/default function/)
    assert.equal(reopened.installations.find(i=>i.root===good)!.available,true)
    const id=await reopened.startInstalled(good,'healthy',undefined,{calls:4,steps:8,concurrency:1,deadline:Date.now()+30000})
    assert.deepEqual(await reopened.run(id),{status:'completed',content:'OK'})
    await assert.rejects(async()=>reopened.startInstalled(old,'obsolete',undefined,{calls:4,steps:8,concurrency:1,deadline:Date.now()+30000}),/default function/)
  }finally{await reopened.close()}
})
const directories: string[] = []
after(async () => {
  await javascript.close()
  for (const path of directories) rmSync(path, {recursive: true, force: true})
})

const descriptor: GenerationDescriptor = {
  connection: 'model', version: '1', provider: 'controlled', id: 'generation', operation: 'generation',
  input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', tools: true, structured_output: true,
  context_length: 10000, max_output_tokens: 2000,
  settings: { type: 'object', properties: { max_output_tokens: { type: 'integer' } }, required: ['max_output_tokens'], additionalProperties: false },
  defaults: { max_output_tokens: 1000 }, pricing: null, source: 'Controlled installation witness', observed_at: '2026-09-26',
}
const answer = (text: string): GenerationResult => ({ status: 'completed', text, calls: [], continuation: null, usage: {}, metadata: null })
const call = (name: string, args: Json): GenerationResult => ({ ...answer(''), status: 'tool_calls', calls: [{ id: 'call', name, args }] })
function model(respond: (input: GenerationInput) => GenerationResult | Promise<GenerationResult> = input => answer(input.instructions), d = descriptor) {
  const requests: GenerationInput[] = []
  const generation: Generation = {
    definition: { name: 'generate', description: 'Controlled generation', input: { type: 'object' }, output: { type: 'object' } },
    prepare: input => input as Json,
    async execute(args) {
      const input = args as GenerationInput
      requests.push(input)
      return { isError: false, content: await respond(input) }
    },
  }
  return { catalog: new ModelCatalog([{ descriptor: d, generation }]), requests }
}
function source(name = 'agent', body = 'First revision.', fields = '') {
  return { path: `${name}.md`, content: `---\nname: ${name}\ndescription: Installation witness\nmodel: {select: {operation: generation}}\n${fields}---\n${body}` }
}
function directory() {
  const dir = mkdtempSync(join(tmpdir(), 'berry-installation-'))
  directories.push(dir)
  return dir
}
const liveLimits = () => ({ ...limits, deadline: Date.now() + 10000 })

test('development diagnostics preserve composition identity and distinguish preparation, exports and services', async t => {
  const m = model(), clock = new TestClock()
  const machine = await compose(join(directory(), 'state.sqlite'), m.catalog.bindings, 2,
    {load: compositionLoader(m.catalog, ['model'], javascript), clock})
  t.after(() => machine.close())
  const composition = await machine.admit(buildComposition([source('private_child'), {path: 'agent.md', content: `---
name: agent
description: Public entry with a private child
language: javascript
tools: [private_child]
---
export default async function(input, tools) { return tools['private_child'](input) }`}], 'agent'))
  const allowance = {calls: 4, steps: 8, concurrency: 1, timeout: 10000}
  const tools = developmentTools(developmentAccess(machine), ['model'], allowance, clock)
  const execute = (name: string, args: Json) => {
    const binding = tools.find(item => item.id === name)!
    assert.ok('tool' in binding)
    return binding.tool.execute(args, {id: 'diagnostic', signal: new AbortController().signal})
  }
  assert.throws(() => new Endpoint(machine, clock, 'connection', {root: composition, entry: 'agent', limits: allowance}), /root is not prepared/)
  const prepared = await execute('prepare_agent', {root: composition})
  assert.equal(prepared.isError, false)
  const receipt = prepared.content as {root: string; compositionRoot: string; permissions: string[]}
  assert.equal(receipt.compositionRoot, composition)
  assert.deepEqual(receipt.permissions, ['model'])
  assert.throws(() => new Endpoint(machine, clock, 'connection', {root: receipt.root, entry: 'missing', limits: allowance}), /missing is not exported/)
  const revision = machine.revision
  const changed = await execute('prepare_agent', {root: receipt.root, permissions: []})
  assert.equal(changed.isError, true)
  assert.ok(JSON.stringify(changed.content).includes(composition))
  assert.match(JSON.stringify(changed.content), /Accepted permissions/)
  assert.equal(machine.revision, revision, 'diagnosing grant conflicts must not prepare another revision')
  const wrongKind = await execute('inspect_agent', {target: 'service:example'})
  assert.equal(wrongKind.isError, true)
  assert.match(JSON.stringify(wrongKind.content), /inspect_services/)
  const endpoint = new Endpoint(machine, clock, 'owned-process', {root: receipt.root, entry: 'agent', limits: allowance})
  const accepted = await endpoint.accept({id: 'request', content: 'Process input'})
  await machine.run(accepted.executionId)
  const inspected = await execute('inspect_agent', {target: accepted.executionId})
  assert.equal(inspected.isError, false, JSON.stringify(inspected))
  assert.equal((inspected.content as any).root, receipt.root)
  assert.equal((inspected.content as any).input, 'Process input')
  assert.equal((inspected.content as any).outcome.status, 'completed')
  const childId = machine.inspect(accepted.executionId).calls[0]!.childId!
  assert.ok(childId)
  const child = await execute('inspect_agent', {target: childId})
  assert.equal(child.isError, false, JSON.stringify(child))
  assert.equal((child.content as any).root, receipt.root)
  assert.equal((child.content as any).outcome.status, 'completed')
  assert.equal((child.content as any).input, 'Process input')
  const beforeGuess = machine.revision
  const guessed = await execute('inspect_agent', {target: `${machine.id}/execution/999999`})
  assert.equal(guessed.isError, true)
  assert.match(JSON.stringify(guessed.content), /Unknown execution.*calls\[\]\.childId.*opaque/)
  assert.equal(machine.revision, beforeGuess)
  const denied = developmentTools(developmentAccess(machine), [], allowance, clock).find(item => item.id === 'inspect_agent')!
  assert.ok('tool' in denied)
  const refusal = await denied.tool.execute({target: accepted.executionId}, {id: 'denied', signal: new AbortController().signal})
  assert.equal(refusal.isError, true)
  assert.match(JSON.stringify(refusal.content), /outside the development grant/)
  const refusedChild = await denied.tool.execute({target: childId}, {id: 'denied', signal: new AbortController().signal})
  assert.equal(refusedChild.isError, true)
  assert.match(JSON.stringify(refusedChild.content), /outside the development grant/)
  assert.equal(Endpoint.isRequest('input:forged'), false)

})

test('review inspection projects retained output bytes without changing arguments, artifacts or ordinary inspection', async t => {
  const m = model(), clock = new TestClock()
  const machine = await compose(join(directory(), 'state.sqlite'), m.catalog.bindings, 2,
    {load: compositionLoader(m.catalog, ['model'], javascript), clock})
  t.after(() => machine.close())
  const encoded = Buffer.alloc(5200, 123).toString('base64')
  const payload = {image_data_url: 'data:image/jpeg;base64,' + encoded, amount: 90, saved: true}
  const source = {path: 'echo.md', content: `---
name: echo
description: Return retained data
language: javascript
input: {type: object}
output: {type: object}
---
export default function(input) { return input }
`}
  const wrapper = {path: 'entry.md', content: `---
name: entry
description: Return the child result
language: javascript
input: {type: object}
output: {type: object}
tools: [echo]
---
export default async function(input, tools) { return tools['echo'](input) }`}
  const root = await machine.install(buildComposition([source, wrapper], 'entry'), [])
  const allowance = {calls: 8, steps: 16, concurrency: 1, timeout: 10000}
  const tools = developmentTools(developmentAccess(machine), [], allowance, clock)
  const inspect = tools.find(binding => binding.id === 'inspect_agent')!
  assert.ok('tool' in inspect)
  const read = (target: string, evidence = false) => inspect.tool.execute({target, evidence}, {id:'read', signal:new AbortController().signal})
  const endpoint = new Endpoint(machine, clock, 'process', {root, entry:'entry', limits:allowance})
  const {executionId} = await endpoint.accept({id:'one', content:payload})
  await machine.run(executionId)
  const full = await read(executionId), review = await read(executionId, true)
  assert.equal(review.isError, false)
  assert.deepEqual((full.content as any).outcome.content, payload)
  assert.ok(JSON.stringify((review.content as any).input).length < 600, 'Inspection must not reintroduce encoded input as model text')
  const projected = (review.content as any).outcome.content
  assert.equal(projected.amount, 90)
  assert.equal(projected.saved, true)
  assert.ok(projected.image_data_url.includes(address(payload.image_data_url)))
  assert.ok(projected.image_data_url.length < 500)
  assert.match(projected.image_data_url, /not interpreted or verified as media/)
  assert.deepEqual((review.content as any).calls[0].outcome.content, projected)
  assert.deepEqual((review.content as any).calls[0].args, projected, 'Inspected call arguments use the same observation projection')
  const automatic = await inspect.tool.execute({target:executionId}, {id:'read', signal:new AbortController().signal})
  assert.deepEqual(automatic, review, 'Projection works without an opt-in')
  assert.deepEqual(await machine.value(machine.inspect(executionId).input!), payload, 'Accepted invocation stays exact')
  assert.deepEqual(await read(executionId), full, 'Projection does not mutate recorded work')
  assert.deepEqual(await read(root, true), await read(root), 'Source inspection remains exact')
})

test('missing or changed resources isolate an installation, preserve history, and recover when restored', async t => {
  for (const scenario of ['missing', 'changed', 'revoked'] as const) {
    const dir = directory(), path = join(dir, 'state.sqlite'), m = model()
    const options = { load: compositionLoader(m.catalog, ['model'], javascript) }
    const machine = await compose(path, m.catalog.bindings, 1, options)
    t.after(() => machine.close())
    const old = await machine.install(buildComposition([source()], 'agent'), ['model'])
    const healthy = await machine.install(buildComposition([{ path: 'healthy.md', content: `---
name: healthy
description: Independent deterministic routine
language: javascript
---
export default function(input) { return 'Healthy' }
` }], 'healthy'), [])
    const unfinished = await machine.startInstalled(old, 'agent', 'Retained input', liveLimits())
    const snapshot = (await machine.export()), accepted = machine.inspect(unfinished)
    await machine.close()
    const catalog = scenario === 'missing' ? new ModelCatalog([]) : scenario === 'changed'
      ? model(undefined, { ...descriptor, version: '2' }).catalog : m.catalog
    const reopened = await compose(path, catalog.bindings, 1, { load: compositionLoader(catalog, scenario === 'revoked' ? [] : ['model'], javascript) })
    t.after(() => reopened.close())
    assert.deepEqual((await reopened.export()), snapshot, 'binding observations never rewrite history')
    assert.deepEqual(reopened.inspect(unfinished), accepted)
    assert.equal(reopened.installations.find(item => item.root === old)!.available, false)
    assert.equal(reopened.installations.find(item => item.root === healthy)!.available, true)
    const prepare = developmentTools(developmentAccess(reopened), ['model'],
      {calls: 4, steps: 6, concurrency: 1, timeout: 60000}, new TestClock()).find(binding => binding.id === 'prepare_agent')!
    assert.ok('tool' in prepare)
    const refused = await prepare.tool.execute({root: old}, {id: 'unavailable-prepare', signal: new AbortController().signal})
    assert.equal(refused.isError, true, 'preparation cannot present an unavailable retained binding as ready')
    await assert.rejects(async () => await reopened.startInstalled(old, 'agent', undefined, liveLimits()), /unavailable|grant/)
    assert.deepEqual((await reopened.export()), snapshot)
    assert.ok(!reopened.targets.some(target => target.id === accepted.target.id))
    // Real startup preflight still verifies the current assembly, while the
    // incompatible installed root is left to Control's terminal transition.
    const yaml = join(dir, 'assembly.yaml')
    writeFileSync(yaml, 'components: [echo]\nentry: echo\npermissions: []\nlimits: {calls: 0, steps: 1, concurrency: 1, timeout: 10000}\n')
    const echo = { id: 'echo', version: '1', definition: { name: 'echo', description: 'Startup' },
      step: () => ({ state: null, consume: [], calls: [], result: { status: 'completed' as const, content: 'Startup' } }) }
    await reopened.close()
    const assembly = loadAssembly(yaml, [echo], {}, fetch, javascript)
    const host = await compose(path, [...catalog.bindings, ...assembly.bindings], 1,
      { load: compositionLoader(catalog, scenario === 'revoked' ? [] : ['model'], javascript) })
    t.after(() => host.close())
    assert.doesNotThrow(() => checkAssembly(host, assembly))
    const next = await host.startInstalled(healthy, 'healthy', undefined, liveLimits())
    assert.deepEqual(await host.run(next), { status: 'completed', content: 'Healthy' })
    assert.equal(host.inspect(unfinished).outcome!.status, 'failed')
    assert.equal(host.inspect(unfinished).calls.length, 0, 'unavailable work cannot dispatch under replacement resources')
    assert.equal(m.requests.length, 0)
    const after = (await host.export())
    await host.close()
    const restored = await compose(path, m.catalog.bindings, 1, options)
    t.after(() => restored.close())
    assert.ok(restored.installations.every(item => item.available))
    assert.deepEqual((await restored.export()), after)
    const fresh = await restored.startInstalled(old, 'agent', 'Fresh explicit work', liveLimits())
    assert.equal((await restored.run(fresh)).status, 'completed')
    assert.equal(m.requests.length, 1)
    await restored.close()
  }
})

test('changed Tools and absent code runtimes are unavailable; unexpected loader errors remain fatal', async t => {
  const path = join(directory(), 'state.sqlite'), echo = tool(async () => ({ isError: false, content: 'echo' })), catalog = new ModelCatalog([])
  const machine = await compose(path, [echo], 1, { load: compositionLoader(catalog, ['echo'], javascript) })
  t.after(() => machine.close())
  const bytes = buildComposition([{ path: 'code.md', content: `---
name: code
description: Uses a host tool
language: javascript
tools: [echo]
---
export default async function(input, tools) { return tools['echo']('Hello') }
` }], 'code', [], ['echo'])
  const root = await machine.install(bytes, ['echo']), snapshot = (await machine.export())
  await machine.close()
  for (const [bindings, runtime, pattern] of [[[ { ...echo, version: '2' } ], javascript, /echo/], [[echo], undefined, /JavaScript/]] as const) {
    const reopened = await compose(path, bindings, 1, { load: compositionLoader(catalog, ['echo'], runtime) })
    t.after(() => reopened.close())
    assert.equal(reopened.installations[0]!.available, false)
    assert.match(reopened.installations[0]!.reason!, pattern)
    assert.deepEqual((await reopened.export()), snapshot)
    await assert.rejects(async () => await reopened.startInstalled(root, 'code', '', liveLimits()), pattern)
    await reopened.close()
  }
  await assert.rejects(compose(path, [echo], 1, { load: () => { throw new Error('Broken loader') } }), /Broken loader/)
})

test('a revoked installation cannot dispatch a previously planned Tool even when that Tool remains configured', async t => {
  let effects = 0, finish!: (result: ToolResult) => void
  const echo = tool(async () => { effects++; return { isError: false, content: 'effect' } })
  const holder = program(({ state }) => ({ state: true, consume: [], calls: state === null ? [{ target: 'hold', args: '' }] : [] }))
  const resources = new Bindings([holder, echo, tool(() => new Promise(resolve => { finish = resolve }), 'hold')])
  const history = await History.open(new MemoryStore(), () => 'revoked-installation')
  const control = (await Control.open(history, resources, new TestClock(), 1))
  const installations = (await Installations.open(history, resources)), catalog = new ModelCatalog([])
  await installations.bind(compositionLoader(catalog, ['echo'], javascript))
  const machine = new Machine(control, installations)
  t.after(() => machine.close())
  const held = await machine.start('main', undefined, ['hold'], limits)
  await control.pump()
  const root = await machine.install(buildComposition([{ path: 'agent.md', content: `---
name: agent
description: Deferred effect
language: javascript
tools: [echo]
---
export default async function(input, tools) { return tools['echo']('work') }
` }], 'agent', [], ['echo']), ['echo'])
  const id = await machine.startInstalled(root, 'agent', undefined, limits)
  for (let pass = 0; pass < 200 && !machine.inspect(id).calls.length; pass++) {
    await control.pump()
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(machine.inspect(id).calls.length, 1)
  assert.equal(machine.inspect(id).calls[0]!.dispatched, false)
  finish({ isError: false, content: 'finished' })
  await flush()
  await machine.cancel(held)
  const snapshot = (await machine.export())
  await machine.close()
  const nextHistory = await History.open(new MemoryStore(), () => 'unused', { bundle: snapshot })
  const nextResources = new Bindings([echo]), nextInstalled = (await Installations.open(nextHistory, nextResources))
  await nextInstalled.bind(compositionLoader(catalog, [], javascript))
  const next = (await Control.open(nextHistory, nextResources, new TestClock(), 1))
  t.after(() => next.close())
  assert.equal(nextInstalled.entries[0]!.available, false)
  assert.ok(nextResources.has('echo'), 'host resources need not disappear when an installation loses its grants')
  await next.pump()
  await flush()
  assert.equal(effects, 0)
  assert.equal(next.view(id).calls[0]!.dispatched, false)
  assert.equal(next.view(id).outcome!.status, 'failed')
})

test('generic linking rejects a later missing dependency without publishing an earlier valid leaf', () => {
  const memory = new Memory()
  memory.put('existing')
  assert.throws(() => link(memory, new Map<string, PendingValue>([
    ['root', { dependencies: ['good', 'missing'], value: refs => ({ child: reference(refs.get('good')!) }) }],
    ['good', { dependencies: [], value: () => 'accepted only with a complete graph' }],
  ]), ['root']), /Unresolved content symbol/)
  assert.equal(memory.size, 1)
})

test('installation retains the complete graph, is idempotent, survives reopening, and uses the same model catalog', async t => {
  const dir = directory(), path = join(dir, 'state.sqlite'), m = model()
  const options = { load: compositionLoader(m.catalog, ['model']) }
  const machine = await compose(path, m.catalog.bindings, 1, options)
  const bytes = buildComposition([source('agent', 'Read [[guide]].'), { path: 'guide.md', content: '---\nname: guide\ndescription: Shared guide\n---\nRetained guidance.' }], 'agent')
  const original = importBundle(bytes), root = await machine.install(bytes, ['model'])
  for (const ref of original.memory.closure(original.root)) assert.deepEqual((await machine.value(ref)), original.memory.get(ref))
  const revision = machine.revision
  assert.equal(await machine.install(bytes, ['model']), root)
  assert.equal(machine.revision, revision)
  assert.deepEqual((await machine.export(original.root)), bytes)
  assert.equal(m.requests.length, 0, 'installation performs no inference')
  await machine.close()
  const reopened = await compose(path, m.catalog.bindings, 1, options)
  t.after(async () => await reopened.close())
  assert.equal(reopened.installations[0]!.root, root)
  const id = await reopened.startInstalled(root, 'agent', 'Input', liveLimits())
  assert.equal((await reopened.run(id)).status, 'completed')
  assert.match(m.requests[0]!.instructions, /Retained|Shared guide/)
  assert.deepEqual((await reopened.value(original.root)), original.memory.get(original.root))
})

test('revised compositions preserve accepted executions and keep recursive call identities scoped', async t => {
  const m = model(input => input.instructions === 'Main' && !input.turns.length ? call('child', 'work')
    : input.instructions === 'Main' ? answer(String(input.notifications?.at(-1)?.outcome.content ?? input.turns[0]!.results[0]!.outcome.content)) : answer(input.instructions))
  const machine = await compose(join(directory(), 'state.sqlite'), m.catalog.bindings, 2, { load: compositionLoader(m.catalog, ['model']) })
  t.after(async () => await machine.close())
  const build = (body: string) => buildComposition([source('main', 'Main', 'tools: [child]\n'), source('child', body)], 'main')
  const first = await machine.install(build('First'), ['model'])
  const earlier = await machine.startInstalled(first, 'main', 'input', liveLimits())
  const second = await machine.install(build('Second'), ['model'])
  const later = await machine.startInstalled(second, 'main', 'input', liveLimits())
  assert.notEqual(machine.inspect(earlier).target.id, machine.inspect(later).target.id)
  assert.deepEqual(await machine.run(earlier), { status: 'completed', content: 'First' })
  assert.deepEqual(await machine.run(later), { status: 'completed', content: 'Second' })
  const child = machine.executions.find(execution => execution.rootId === earlier && execution.parentCallId)!
  assert.ok(child.target.id.startsWith(machine.inspect(earlier).target.version + '/'))
  const recursive = buildComposition([source('loop', 'Self recursion is representable.', 'tools: [loop]\n')], 'loop')
  const installed = await machine.install(recursive, ['model'])
  const entry = machine.installations.find(item => item.root === installed)!.installation.exports[0]!
  assert.ok(entry.permissions.includes(entry.target))
})

test('denied requirements and invalid exports fail before content or installed bindings are published', async t => {
  const m = model(), machine = await compose(join(directory(), 'state.sqlite'), m.catalog.bindings, 1,
    { load: compositionLoader(m.catalog, ['model']) })
  t.after(async () => await machine.close())
  const bytes = buildComposition([source()], 'agent'), root = importBundle(bytes).root
  const revision = machine.revision, targets = machine.targets
  await assert.rejects(async () => await machine.install(bytes, []), /outside the supplied permissions/)
  await assert.rejects(async () => await machine.install(bytes, ['model', 'secret-tool']), /exceed/)
  await assert.rejects(async () => (await machine.value(root)), /Unknown value/)
  assert.equal(machine.revision, revision)
  assert.deepEqual(machine.targets, targets)
  assert.deepEqual(machine.installations, [])
  const broken = importBundle(bytes)
  const invalid = broken.memory.put({ ...(broken.memory.get(root) as Record<string, Json>), entry: 'missing' })
  await assert.rejects(async () => await machine.install(exportBundle(broken.memory, invalid), ['model']), /entry/)
  assert.equal(machine.revision, revision)
})

test('failed and uncertain installation commits cannot publish live bindings; reopening reconciles the accepted root', async () => {
  for (const after of [false, true]) {
    const store = new FaultStore(), m = model(), history = await History.open(store, () => 'installation-fault')
    const resources = new Bindings(m.catalog.bindings), installed = (await Installations.open(history, resources))
    await installed.bind(compositionLoader(m.catalog, ['model']))
    const control = (await Control.open(history, resources, new TestClock(), 1)), machine = new Machine(control, installed)
    store.failAt = history.revision
    store.after = after
    await assert.rejects(async () => await machine.install(buildComposition([source()], 'agent'), ['model']), /Injected/)
    assert.equal(machine.available, false)
    assert.deepEqual(machine.installations, [])
    assert.equal(resources.targets.length, 1)
    const records = await Array.fromAsync(store.read())
    await machine.close()
    const restoredHistory = await History.open(new MemoryStore(records), () => 'unused')
    const restoredResources = new Bindings(m.catalog.bindings), restored = (await Installations.open(restoredHistory, restoredResources))
    await restored.bind(compositionLoader(m.catalog, ['model']))
    assert.equal(restored.entries.length, after ? 1 : 0)
    assert.equal(restoredResources.targets.length, after ? 2 : 1)
    await restoredHistory.close()
  }
})

test('a new preferred model does not escape an existing installation grant or prevent reopening', async t => {
  const path = join(directory(), 'state.sqlite'), old = model(() => answer('OLD'))
  const bytes = buildComposition([source()], 'agent')
  const machine = await compose(path, old.catalog.bindings, 1, {load: compositionLoader(old.catalog, ['model'])})
  const root = await machine.install(bytes, ['model']), snapshot = await machine.export()
  await machine.close()
  const newer = model(() => answer('NEW'), {...descriptor, connection: 'new-model', id: 'new-generation'})
  const needs = {operation: 'generation' as const, tools: false, structured_output: false}
  const selection = {select: {operation: 'generation' as const}}
  const catalog = new ModelCatalog([newer.catalog.resolve(selection, needs), old.catalog.resolve(selection, needs)], ['new-model', 'model'])
  const grants = ['new-model', 'model']
  const reopened = await compose(path, catalog.bindings, 1, {load: compositionLoader(catalog, grants)})
  t.after(() => reopened.close())
  assert.deepEqual(await reopened.export(), snapshot, 'Catalog extension does not rewrite accepted installation or history')
  assert.equal(reopened.installations.find(item => item.root === root)!.available, true)
  const id = await reopened.startInstalled(root, 'agent', undefined, liveLimits())
  assert.deepEqual(await reopened.run(id), {status: 'completed', content: 'OLD'})
  assert.deepEqual(reopened.inspect(id).permissions, ['model'])
  assert.equal(newer.requests.length, 0)
  const next = await reopened.install(bytes, grants)
  assert.notEqual(next, root)
  const fresh = await reopened.startInstalled(next, 'agent', undefined, liveLimits())
  assert.deepEqual(await reopened.run(fresh), {status: 'completed', content: 'NEW'})
})

test('one portable composition binds independently to two catalogs and never imports resources or authority', async () => {
  const dir = directory(), bytes = buildComposition([source()], 'agent'), installations: string[] = []
  for (const [index, name] of ['alpha', 'beta'].entries()) {
    const m = model(() => answer(name), { ...descriptor, connection: name, provider: name, id: name })
    const machine = await compose(join(dir, `${index}.sqlite`), m.catalog.bindings, 1, { load: compositionLoader(m.catalog, [name]) })
    try {
      const root = await machine.install(bytes, [name])
      installations.push(root)
      assert.deepEqual((await machine.export(importBundle(bytes).root)), bytes)
      const id = await machine.startInstalled(root, 'agent', undefined, liveLimits())
      assert.deepEqual(await machine.run(id), { status: 'completed', content: name })
      assert.deepEqual(machine.inspect(id).permissions, [name])
    } finally { await machine.close() }
  }
  assert.notEqual(installations[0], installations[1])
})

test('an agent builds, starts and opens uninstalled work through ordinary calls, then installs it separately', async t => {
  const work = source('created', 'Created agent result.')
  const m = model(input => {
    if (input.instructions === work.content.split('---\n').at(-1)) return answer('Created agent result.')
    if (!input.turns.length) return call('build_agent', {
      sources: [{ ...work, content: work.content.replace('description: Installation witness\n', '') }], entry: 'created',
    })
    const last = input.turns.findLast(turn => turn.results.length)!
    const received = input.notifications?.at(-1)?.outcome ?? last.results[0]!.outcome
    if(received.status === 'accepted') return answer('Waiting for accepted work')
    const result = received.content as Record<string, Json>
    const name = last.response.calls[0]!.name
    if (name === 'build_agent') {
      if (received.status === 'failed') {
        assert.match(String(result.error), /created.md: Tool description is required and must be a string/)
        return call('build_agent', { sources: [work], entry: 'created' })
      }
      return call('start_agent', { root: result.root!, entry: 'created', input: 'Test it.', open: true })
    }
    if (name === 'start_agent' || !result.outcome) return call('inspect_agent', { target: result.executionId! })
    return answer('Verified created agent: ' + (result.outcome as { content: string }).content)
  })
  const path = join(directory(), 'state.sqlite'), clock = new TestClock()
  clock.wait = async () => { assert.fail('Inspection must release the sole scheduler slot for queued work') }
  const options = { load: compositionLoader(m.catalog, ['model', ...developmentNames]) }
  const tools = (machine: Machine) => developmentTools(developmentAccess(machine), ['model'], { calls: 4, steps: 6, concurrency: 1, timeout: 60000 }, clock)
  const bindings = (machine: Machine) => [...m.catalog.bindings, ...tools(machine)]
  const machine = await compose(path, bindings, 1, options)
  t.after(() => machine.close())
  const sources = [source('builder', 'Build, install, start and inspect the requested agent.', `tools: [${developmentNames.join(', ')}]\n`)]
  const developer = await machine.install(buildComposition(sources, 'builder', [], developmentNames), ['model', ...developmentNames])
  const id = await machine.startInstalled(developer, 'builder', 'Create a simple agent and test it.', { ...liveLimits(), calls: 60, steps: 60 })
  // Use the same clock domain as the host for independently started work.
  clock.time = Date.now()
  const outcome = await machine.run(id)
  assert.deepEqual(outcome, { status: 'completed', content: 'Verified created agent: Created agent result.' })
  const created = machine.installations.find(item => item.root !== developer)!
  const configured = machine.installations.find(item => item.root === developer)!.installation.exports[0]!
  const configuration = {entry: configured, limits: {calls: 4, steps: 6, concurrency: 1, timeout: 60000}}
  const agents = new Agents(machine, configuration, clock)
  assert.deepEqual(machine.selections, [], 'binding a built artifact for execution does not install it')
  assert.equal(agents.list().some(agent => agent.name === 'created'), false)
  const started = machine.executions.filter(execution => execution.requestId?.startsWith('instance:'))
  assert.equal(started.length, 1)
  assert.equal(started[0]!.outcome?.status, 'completed')
  assert.deepEqual(started[0]!.permissions, ['model'])
  assert.equal((await agents.instances()).items.find(item => item.id === started[0]!.id)?.name, 'created')
  assert.equal(machine.inspect(id).calls.some(call => ['prepare_agent', 'install_agent'].includes(call.target?.id ?? '')), false)
  assert.ok(machine.inspect(id).calls.some(call => call.target?.id === 'build_agent' && call.dispatched))
  const before = machine.revision
  const start = tools(machine).find(binding => binding.id === 'start_agent')!
  assert.ok('tool' in start)
  const startCall = machine.inspect(id).calls.find(call => call.target?.id === 'start_agent')!
  const repeated = await start.tool.execute(await machine.value(startCall.args!), { id: startCall.id, signal: new AbortController().signal })
  assert.equal(repeated.isError, false)
  assert.equal((repeated.content as {executionId: string}).executionId, started[0]!.id)
  assert.equal(machine.revision, before, 'lost start acknowledgement reuses the same receipt')
  await machine.close()
  const reopened = await compose(path, bindings, 1, options)
  t.after(async () => await reopened.close())
  assert.deepEqual(reopened.inspect(id).outcome, outcome)
  assert.equal(reopened.installations.length, 2)
  const reopenedAgents = new Agents(reopened, configuration, clock)
  assert.equal((await reopenedAgents.instances()).items[0]!.id, started[0]!.id)
  assert.equal(reopenedAgents.list().some(agent => agent.name === 'created'), false)
  const install = tools(reopened).find(binding => binding.id === 'install_agent')!
  assert.ok('tool' in install)
  const installed = await install.tool.execute({id: 'created', version: 0, root: created.root}, {id: 'publish-created', signal: new AbortController().signal})
  assert.equal(installed.isError, false)
  assert.equal(reopenedAgents.list().filter(agent => agent.name === 'created').length, 1)
  assert.equal((await reopenedAgents.instances()).items.length, 1, 'installation starts no new work')
  const removed = await install.tool.execute({id: 'created', version: (installed.content as {version: number}).version, root: null}, {id: 'remove-created', signal: new AbortController().signal})
  assert.equal(removed.isError, false)
  assert.equal(reopenedAgents.list().some(agent => agent.name === 'created'), false)
  assert.equal(reopenedAgents.instance(started[0]!.id).outcome?.status, 'completed', 'removal retains the uninstalled instance and outcome')
  const next = await reopened.startInstalled(created.root, 'created', 'Again', liveLimits())
  assert.deepEqual(await reopened.run(next), { status: 'completed', content: 'Created agent result.' })
})

test('inspection waits for dispatched IO, returns its trace, and aborts without restarting work', async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const m = model(async () => { entered.resolve(); await release.promise; return answer('Observed result') })
  const clock = new TestClock(), paused = Promise.withResolvers<void>()
  clock.wait = async (_ms, signal) => {
    paused.resolve()
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 5)
      signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
    })
  }
  const machine = await compose(join(directory(), 'state.sqlite'), m.catalog.bindings, 2,
    { load: compositionLoader(m.catalog, ['model']), clock })
  t.after(() => machine.close())
  const root = await machine.install(buildComposition([source()], 'agent'), ['model'])
  const tools = developmentTools(developmentAccess(machine), ['model'], { calls: 4, steps: 6, concurrency: 1, timeout: 60000 }, clock)
  const execute = (name: string, args: Json, signal = new AbortController().signal) => {
    const binding = tools.find(binding => binding.id === name)!
    assert.ok('tool' in binding)
    return binding.tool.execute(args, { id: 'inspection-test', signal })
  }
  clock.time = Date.now()
  const started = (await execute('start_agent', { root, entry: 'agent' })).content as { executionId: string }
  const running = machine.run(started.executionId)
  await entered.promise
  const abort = new AbortController()
  const interrupted = execute('inspect_agent', { target: started.executionId }, abort.signal)
  await paused.promise
  abort.abort()
  assert.equal((await interrupted).isError, true)
  assert.equal(machine.inspect(started.executionId).outcome, null)
  let returned = false
  const observed = execute('inspect_agent', { target: started.executionId }).then(value => { returned = true; return value })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(returned, false, 'A pending inference is observed without another model poll')
  release.resolve()
  await running
  const report = (await observed).content as { outcome: { content: string }; calls: { name: string; status: string }[] }
  const final = (await execute('inspect_agent', { target: started.executionId })).content as { outcome: { content: string } }
  assert.equal(final.outcome.content, 'Observed result')
  assert.deepEqual(report.calls.map(call => [call.name, call.status]), [['generate', 'completed']])
  assert.equal(m.requests.length, 1)
})

test('development starts typed JSON exports and inspection exposes actual native data flow', async t => {
  const clock = new TestClock()
  clock.time = Date.now()
  const machine = await compose(join(directory(), 'state.sqlite'), [], 2,
    {load: compositionLoader(new ModelCatalog([]), [], javascript)})
  t.after(() => machine.close())
  const sources = [
    {path:'main.md', content:`---
name: main
description: Forward a typed argument.
language: javascript
input: {type: object, properties: {count: {type: integer}}, required: [count], additionalProperties: false}
output: {type: integer}
tools: [twice]
---
export default async function(input, tools) { return tools['twice'](input.count) }`},
    {path:'twice.md', content:`---
name: twice
description: Double a number.
language: javascript
input: {type: integer}
output: {type: integer}
---
export default function(input) { return input*2 }
`},
  ]
  const tools = developmentTools(developmentAccess(machine), [], {calls:8,steps:16,concurrency:2,timeout:60000}, clock)
  let sequence = 0
  const execute = (name: string, args: Json) => {
    const binding = tools.find(binding => binding.id === name)!
    assert.ok('tool' in binding)
    return binding.tool.execute(args, {id:`typed-start-${++sequence}`,signal:new AbortController().signal})
  }
  const invalid = await execute('build_agent', {sources:[{...sources[0]!,content:sources[0]!.content.replace('Forward a typed argument.', 'Forward: a typed argument.')}], entry:'main'})
  assert.equal(invalid.isError, true)
  assert.match(JSON.stringify(invalid.content), /main.md: Invalid routine YAML:.*line 2, column/)
  const root = await machine.install(buildComposition(sources, 'main'), [])
  const before = machine.executions.length
  const rejected = await execute('start_agent', {root,entry:'main',input:{count:'wrong'}})
  assert.equal(rejected.isError, true)
  assert.match(JSON.stringify(rejected.content), /\$\.count: expected integer/)
  assert.equal(machine.executions.length, before)
  const start = await execute('start_agent', {root,entry:'main',input:{count:21}})
  assert.equal(start.isError, false)
  const id = (start.content as {executionId:string}).executionId
  assert.deepEqual(await machine.run(id), {status:'completed',content:42})
  const inspected = await execute('inspect_agent', {target:id})
  const result = inspected.content as {input:Json; calls:{args:Json; outcome:Json}[]}
  assert.deepEqual(result.input, {count:21})
  assert.equal(result.calls[0]!.args, 21)
  assert.deepEqual(result.calls[0]!.outcome, {status:'completed',content:42})
})

test('inspection releases its slot when a parallel branch needs dispatch, even while another branch is running', async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const m = model(async input => {
    if (input.instructions === 'First') { entered.resolve(); await release.promise }
    return answer(input.instructions)
  })
  const machine = await compose(join(directory(), 'state.sqlite'), m.catalog.bindings, 1,
    { load: compositionLoader(m.catalog, ['model'], javascript) })
  t.after(() => machine.close())
  const sources = [source('first', 'First'), source('second', 'Second'), { path: 'parallel.md', content: `---
name: parallel
description: Two independent model calls.
language: javascript
tools: [first, second]
---
export default async function(input, tools) { await Promise.all([tools.first(),tools.second()]); return 'Both finished' }` }]
  const root = await machine.install(buildComposition(sources, 'parallel'), ['model'])
  const clock = new TestClock()
  clock.time = Date.now()
  clock.wait = async () => { assert.fail('Queued sibling needs the observation slot') }
  const tools = developmentTools(developmentAccess(machine), ['model'], { calls: 8, steps: 16, concurrency: 2, timeout: 60000 }, clock)
  const execute = async (name: string, args: Json) => {
    const binding = tools.find(binding => binding.id === name)!
    assert.ok('tool' in binding)
    return binding.tool.execute(args, { id: 'parallel-inspection', signal: new AbortController().signal })
  }
  const started = (await execute('start_agent', { root, entry: 'parallel' })).content as { executionId: string }
  const running = machine.run(started.executionId)
  await entered.promise
  const observed = await execute('inspect_agent', { target: started.executionId })
  assert.equal(observed.isError, false)
  assert.equal((observed.content as { outcome: unknown }).outcome, null)
  release.resolve()
  assert.equal((await running).status, 'completed')
  assert.equal(m.requests.length, 2)
})

test('development composition independently inspects artifacts, routes review criteria, and stops at acceptance or three attempts', async () => {
  for (const acceptAt of [1, 2, Infinity, 0]) {
    const wrongIdentity = acceptAt === 0
    const problems = wrongIdentity ? [] : ['required_behavior: implement_missing_requirements']
    let builds = 0, reviews = 0
    let report: Json = null
    const m = model(input => {
      const args = input.input as { previous?: Json; problems?: string[]; evidence: {id: string; content: Json}[] }
      if (input.instructions === 'Builder') {
        builds++
        assert.deepEqual(args.problems, builds === 1 ? [] : problems)
        if (builds > 1) assert.deepEqual(args.previous, report)
        return answer(JSON.stringify(report))
      }
      throw new Error('Completion review must not invoke generation')
    })
    const classifier: ClassificationDescriptor = {connection: 'classifier', version: '1', provider: 'controlled', id: 'classifier',
      operation: 'classification', input_modalities: ['text'], output_modalities: ['decisions'], interaction: 'request',
      context_length: 32000, settings: {type: 'object', additionalProperties: false}, defaults: {}, pricing: null, source: 'Controlled classification', observed_at: '2026-09-27'}
    const catalog = new ModelCatalog([m.catalog.resolve({select: {operation: 'generation'}}, {operation: 'generation', tools: false, structured_output: false}),
      {descriptor: classifier, classification: {
        definition: {name: 'classify', description: 'Controlled completion classification', input: {type: 'object'}, output: {type: 'object'}},
        prepare: input => input as Json,
        async execute(input) {
          if ('required_behavior' in (input as ClassificationInput).questions) reviews++
          const {evidence} = ((input as ClassificationInput).state as {input: {evidence: {id: string; content: Json}[]}}).input
          const sourceReview = 'required_behavior' in (input as ClassificationInput).questions
          assert.equal(evidence.length, sourceReview ? 4 : 5)
          assert.ok(evidence.some(item => item.id === 'work'))
          assert.equal((evidence.find(item => item.id === 'work')!.content as any).executionIds.length, builds,
            'Independent review must retain every builder attempt, including report-only corrections')
          assert.ok(evidence.some(item => item.id === 'artifact:1/source:1' && JSON.stringify(item.content).includes('artifact')))
          if (!sourceReview) assert.ok(evidence.some(item => item.id === 'test:1' && JSON.stringify(item.content).includes('Actual artifact result')))
          const answers = Object.fromEntries(Object.entries((input as ClassificationInput).questions).map(([name, question]) => {
            assert.equal(question.type, 'choice')
            const choice = reviews < acceptAt && name === 'required_behavior' ? 'implement_missing_requirements' : 'complete'
            return [name, {type: 'choice', choice, confidence: 1,
              probabilities: Object.fromEntries(Object.keys(question.criteria!).map(label => [label, label === choice ? 1 : 0]))}]
          }))
          return {isError: false, content: {answers, usage: {}, metadata: null}}
        },
      }}])
    const requirements = [...developmentNames, 'inspect_services']
    const grants = ['model', 'classifier', ...requirements], clock = new TestClock()
    clock.time = Date.now()
    const machine = await compose(join(directory(), 'state.sqlite'), machine => [...catalog.bindings,
      tool(async () => ({isError: false, content: {items: []}}), 'inspect_services'),
      ...developmentTools(developmentAccess(machine), ['model'], { calls: 8, steps: 16, concurrency: 2, timeout: 60000 }, clock)], 2,
      { load: compositionLoader(catalog, grants, javascript) })
    try {
      const root = await machine.install(buildComposition([{ path: 'artifact.md', content: `---
name: artifact
description: Actual installed evidence.
language: javascript
---
export default function(input) { return 'Actual artifact result' }` }], 'artifact'), ['model'])
      const tools = developmentTools(developmentAccess(machine), ['model'], { calls: 8, steps: 16, concurrency: 2, timeout: 60000 }, clock)
      const start = tools.find(tool => tool.id === 'start_agent')!
      assert.ok('tool' in start)
      const receipt = await start.tool.execute({root, entry:'artifact'}, {id:'review-trial', signal:new AbortController().signal})
      const trial = (receipt.content as {executionId:string}).executionId
      await machine.run(trial)
      if (wrongIdentity) problems.push(
        `Installation ${trial} has no matching retained composition and sources.`,
        `report.tests[0] (${JSON.stringify(trial)}) belongs to uninspected installation ${JSON.stringify(root)}; report and test the actual deliverable revision.`,
      )
      // A test ID masquerading as an installation must fail identity checks
      // before invoking the semantic checker.
      report = { summary:'Artifact assembled', installations:[wrongIdentity ? trial : root], tests:[trial], selections:[] }
      const sources = ['work', 'build', 'check', 'check_sources', 'check_runtime'].map(name => {
        const text = readFileSync(`bundles/development/${name}.md`, 'utf8').replace(/  (?:max_output_tokens|effort): [^\n]+\n/g, '')
          .replace('interaction: stream', 'interaction: request')
          .replace(/^tools: \[[^\n]*build_agent,.*$/m, 'tools: [build_agent, prepare_agent, start_agent, inspect_agent]')
        return {path:`${name}.md`, content:name === 'work' || name.startsWith('check') ? text
          : text.slice(0, text.indexOf('\n---\n', 4) + 5) + 'Builder'}
      })
      sources.push({path:'evidence.js',content:readFileSync('bundles/development/evidence.js','utf8')})
      const composition = await machine.install(buildComposition(sources, 'developer_work', [], requirements), grants)
      const id = await machine.startInstalled(composition, 'developer_work', { goal: 'Create an artifact.', previous: {} }, {...liveLimits(), calls:80, steps:160})
      const outcome = await machine.run(id), attempts = wrongIdentity ? 3 : Math.min(acceptAt, 3)
      const accepted = !wrongIdentity && acceptAt <= 3
      assert.deepEqual(outcome, {status:'completed', content:{done:accepted, problems:accepted ? [] : problems, report, attempts}})
      assert.equal(builds, attempts)
      assert.equal(reviews, wrongIdentity ? 0 : attempts)
      assert.equal(machine.inspect(id).calls.filter(call => call.target?.definition.name === 'inspect_agent').length,
        (wrongIdentity ? 2 : 3) * attempts + attempts * (attempts - 1) / 2)
    } finally { await machine.close() }
  }
})

test('the shipped development example executes checker feedback and terminates on acceptance or exhaustion', async t => {
  const instructions = readFileSync('bundles/development/build.md', 'utf8')
  const body = [...instructions.matchAll(/```javascript\n([\s\S]*?)\n```/g)].map(match => match[1]!).find(body => body.includes('attempts <= 3'))!
  const problems = ['Address missing or incorrect required evidence.']
  for (const accept of [true, false]) {
    const seen: string[] = []
    const m = model(input => {
      const args = input.input as { goal: string; candidate: string; problems?: string[] }
      assert.equal(args.goal, 'Produce a checked deliverable.')
      seen.push(input.instructions)
      if (input.instructions === 'Draft') {
        if (seen.length > 1) assert.deepEqual(args.problems, problems)
        return answer(seen.length === 1 ? 'Initial draft' : 'Revised draft')
      }
      return answer(JSON.stringify({completion: {choice: accept && args.candidate === 'Revised draft' ? 'complete' : 'incomplete'}}))
    })
    const machine = await compose(join(directory(), 'state.sqlite'), m.catalog.bindings, 1,
      { load: compositionLoader(m.catalog, ['model'], javascript) })
    t.after(() => machine.close())
    const sources = [
      { path: 'loop.md', content: `---\nname: loop\ndescription: Execute the documented feedback composition.\nlanguage: javascript\ninput: {type: string}\noutput: {type: object}\ntools: [draft, check]\n---\n${body}` },
      source('draft', 'Draft', 'input: {type: object}\n'),
      source('check', 'Check', 'input: {type: object}\noutput: {type: object}\n'),
    ]
    const root = await machine.install(buildComposition(sources, 'loop'), ['model'])
    const id = await machine.startInstalled(root, 'loop', 'Produce a checked deliverable.', { ...liveLimits(), calls: 32, steps: 32 })
    const outcome = await machine.run(id)
    assert.equal(outcome.status, 'completed')
    assert.deepEqual(outcome.content, { done: accept, problems: accept ? [] : problems,
      candidate: 'Revised draft', attempts: accept ? 2 : 3 })
    assert.deepEqual(seen, Array.from({ length: accept ? 2 : 3 }, () => ['Draft', 'Check']).flat())
    assert.deepEqual(machine.inspect(id).calls.map(call => call.target?.definition.name),
      Array.from({ length: accept ? 2 : 3 }, () => ['draft', 'check']).flat())
  }
})

test('task code uses typed verdicts, carries feedback and never promotes a failed checker to success', async t => {
  const sources = ['work', 'draft', 'check'].map(name => ({ path: `${name}.md`, content: readFileSync(`bundles/task/${name}.md`, 'utf8') }))
  for (const mode of ['accept', 'exhaust', 'invalid'] as const) {
    let checks = 0, drafts = 0
    const m = model(input => {
      const args = input.input as { goal: string; candidate: string; problems?: string[] }
      assert.equal(args.goal, 'Deliver READY.')
      if (input.output) {
        checks++
        return answer(JSON.stringify({ done: mode === 'invalid' ? 'false' : mode === 'accept' && checks > 1,
          problems: mode === 'accept' && checks > 1 ? [] : ['Missing READY'] }))
      }
      drafts++
      assert.deepEqual(args.problems, drafts === 1 ? [] : ['Missing READY'])
      assert.equal(args.candidate, drafts === 1 ? '' : drafts === 2 ? 'Incomplete' : 'READY')
      return answer(drafts === 1 ? 'Incomplete' : 'READY')
    })
    const machine = await compose(join(directory(), 'state.sqlite'), m.catalog.bindings, 1,
      { load: compositionLoader(m.catalog, ['model'], javascript) })
    t.after(() => machine.close())
    const root = await machine.install(buildComposition(sources, 'task_work'), ['model'])
    const id = await machine.startInstalled(root, 'task_work', 'Deliver READY.', { ...liveLimits(), calls: 32, steps: 32 })
    const outcome = await machine.run(id)
    assert.equal(outcome.status, mode === 'invalid' ? 'failed' : 'completed')
    assert.equal(checks, mode === 'accept' ? 2 : 3)
    assert.equal(drafts, mode === 'invalid' ? 1 : checks, 'Output repair must not replay the draft')
    if (mode !== 'invalid') assert.deepEqual(outcome.content, { done: mode === 'accept',
      candidate: 'READY', problems: mode === 'accept' ? [] : ['Missing READY'], attempts: checks })
  }
})

test('data admission and history exchange preserve content without treating a root as executable', async t => {
  const path = join(directory(), 'state.sqlite'), machine = await compose(path, [], 1)
  const memory = new Memory(), leaf = memory.put({ raw: 'AP+A', mediaType: 'application/octet-stream' })
  const root = memory.put({ image: reference(leaf) }), bytes = exportBundle(memory, root)
  assert.equal(await machine.admit(bytes), root)
  assert.equal(await machine.admit(bytes), root)
  assert.deepEqual(machine.installations, [])
  const snapshot = (await machine.export())
  await machine.close()
  const restored = await compose(join(directory(), 'restored.sqlite'), [], 1, { bundle: snapshot })
  t.after(async () => await restored.close())
  assert.deepEqual((await restored.export(root)), bytes)
  assert.equal((await restored.value(leaf)) && address((await restored.value(leaf))), leaf)
  await assert.rejects(async () => await restored.startInstalled(root, 'anything', undefined, liveLimits()), /loader/)
  const empty = buildComposition([], null, [])
  assert.equal(readComposition(ref => importBundle(empty).memory.get(ref), importBundle(empty).root).definition.entry, null)
})

test('model calls import aliases in one batch, and portable code calls the same model-backed library export', async () => {
  const m = model(input => {
    if (input.instructions === 'Caller' && !input.turns.length) return { ...answer(''), status: 'tool_calls', calls: [
      { id: 'first', name: 'validate', args: 'first' }, { id: 'second', name: 'validate', args: 'second' },
    ] }
    if (input.instructions === 'Reviewer' && !input.turns.length) return call('normalize', String(input.input))
    const notifications=[...input.turns.flatMap(turn=>turn.notifications??[]),...(input.notifications??[])]
    const first=input.turns.find(turn=>turn.results.length)!
    return answer(first.results.map(result => String(result.outcome.status==='accepted' ? notifications.find(item=>item.id===(result.outcome as any).content.callId)?.outcome.content ?? 'waiting' : result.outcome.content)).join(' | '))
  })
  const code = (name: string, body: string, extra = '') => ({ path: `${name}.md`,
    content: `---\nname: ${name}\ndescription: Portable code\nlanguage: javascript\n${extra}---\n${body}` })
  const library = buildComposition([source('review', 'Reviewer', 'tools: [normalize]\n'),
    code('normalize', `export default function(input) { return input.toUpperCase() }`)], null, ['review'])
  const machine = await compose(join(directory(), 'state.sqlite'), m.catalog.bindings, 4,
    { load: compositionLoader(m.catalog, ['model'], javascript) })
  try {
    const installed = await machine.install(library, ['model'])
    const imports = [{ name: 'validate', bundle: library, export: 'review' }]
    const modelAgent = await machine.install(buildComposition([source('agent', 'Caller', 'tools: [validate]\n')], 'agent', [], [], imports), ['model'])
    const codeAgent = await machine.install(buildComposition([code('agent', `export default async function(input, tools) { return tools['validate'](input) }`, 'tools: [validate]\n')], 'agent', [], [], imports), ['model'])
    const first = await machine.startInstalled(modelAgent, 'agent', 'Run both', {...liveLimits(),calls:64,steps:128})
    assert.deepEqual(await machine.run(first), { status: 'completed', content: 'FIRST | SECOND' })
    const second = await machine.startInstalled(codeAgent, 'agent', 'third', liveLimits())
    assert.deepEqual(await machine.run(second), { status: 'completed', content: 'THIRD' })
    const target = machine.installations.find(item => item.root === installed)!.installation.exports[0]!.target
    assert.equal(machine.inspect(first).calls.filter(call => call.target?.id === target).length, 2)
    assert.equal(machine.inspect(second).calls[0]!.target!.id, target)
    assert.equal(m.requests.filter(request => request.instructions === 'Caller')[0]!.tools[0]!.name, 'validate')
    assert.ok(machine.executions.filter(execution => execution.parentCallId).every(execution => execution.rootId === first || execution.rootId === second))
  } finally { await machine.close() }
})
