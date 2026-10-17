import {ControlledGeneration} from './fixtures/model-resource.ts'
import {buildFixture} from './fixtures/build.ts'
import {callTool} from './fixtures/tool-call.ts'
import { developmentAccess } from '../composition/development.ts'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDirectory } from '../adapters/workspace/directory.ts'
import {offeredTools} from './fixtures/model-calls.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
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
import { buildComposition, readComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import { Development, developmentNames } from '../composition/development.ts'
import { FaultStore, TestClock, limits } from './helpers.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { checkAssembly, buildAssembly, openAssembly } from '../composition/assembly.ts'
import { writeFileSync } from 'node:fs'
import { tool, program, flush, setup } from './helpers.ts'
import type { ToolResult } from '../machine/control/tool.ts'
import {Endpoint} from '../machine/endpoint.ts'

const javascript = new JavaScript()

const builds = buildFixture()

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
  const old=await first.prepare(exportBundle(memory,oldRoot),[])
  const good=await first.prepare(buildComposition([{path:'main.md',content:'---\nname: healthy\ndescription: Current profile\nlanguage: javascript\n---\nexport default ()=>"OK"'}],'healthy'),[])
  const snapshot=await first.export(), records=await Array.fromAsync(store.read())
  await first.close()
  const reopened=await compose(new MemoryStore(records),[],1,{load:native})
  try {
    assert.deepEqual(await reopened.export(),snapshot)
    assert.equal(reopened.installations.find(i=>i.root===old)!.available,false)
    assert.match(reopened.installations.find(i=>i.root===old)!.reason!,/default function/)
    assert.equal(reopened.installations.find(i=>i.root===good)!.available,true)
    const id=await reopened.invoke(good,'healthy',undefined,{calls:4,steps:8,concurrency:1,deadline:Date.now()+30000})
    assert.deepEqual(await reopened.run(id),{status:'completed',content:'OK'})
    await assert.rejects(async()=>reopened.invoke(old,'obsolete',undefined,{calls:4,steps:8,concurrency:1,deadline:Date.now()+30000}),/default function/)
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
  return { catalog: new ModelCatalog([new ControlledGeneration(d, generation, {identity: 'controlled-model'})]), requests }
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

test('unprepared agent packages expose complete source and resource evidence without binding or grants', async t => {
  const fixture = await setup([]), machine = new Machine(fixture.control), files = buildFixture()
  t.after(() => machine.close())
  const tools = new Development(developmentAccess(machine), ['missing_tool'],
    {calls: 4, steps: 8, concurrency: 1, timeout: 1000}, fixture.clock, undefined, files.files).bindings
  const execute = async (name: string, args: Json) => {
    const binding = tools.find(item => item.id === name)!
    assert.ok('tool' in binding)
    return binding.tool.execute(args, {id: `inspect-package-${name}`, signal: new AbortController().signal})
  }
  const instructions = 'Retain this entire instruction. '.repeat(400) + 'FINAL-INSTRUCTION', text = 'Resource evidence. '.repeat(400) + 'FINAL-RESOURCE'
  const agents = {reader: {title: 'Reader', description: 'Read retained evidence.', entry: 'technical_reader'}}
  const built = await execute("machine.package.build", files.capture({kind: 'agent', name: 'test/reader', version: '1', ...agents.reader,
    sources: [source('technical_reader', instructions, 'tools: [missing_tool]\n'),
      {path: 'guide.md', content: '---\nname: guide\ndescription: Complete retained instructions.\n---\nOriginal guide body.'}],
    exports: ['guide'], resources: [
      {uri: 'file:///evidence.txt', mimeType: 'text/plain', text},
      {uri: 'file:///evidence.bin', mimeType: 'application/octet-stream', blob: Buffer.from([0, 255, 17]).toString('base64')},
    ]}))
  assert.equal(built.isError, false, JSON.stringify(built.content))
  const root = (built.content as {root: string}).root
  const before = {revision: machine.revision, installations: machine.installations, selections: machine.selections, targets: machine.targets}
  const inspected = await execute("machine.package.inspect", {root: root})
  assert.equal(inspected.isError, false, JSON.stringify(inspected.content))
  const result = inspected.content as {contentRoot: string; compositionRoot: string; package: {root: string; agents: typeof agents};
    preparations: unknown[]; composition: {exports: unknown[]}; sources: {definition: {name: string}; instructions?: string}[];
    resources: {uri: string; text?: string; blob?: string}[]}
  assert.equal(result.contentRoot, root)
  assert.notEqual(result.compositionRoot, root)
  assert.equal(result.package.root, root)
  assert.deepEqual(result.package.agents, agents)
  assert.deepEqual(result.preparations, [])
  assert.equal(result.composition.exports.length, 2)
  assert.deepEqual(result.sources.map(item => item.definition.name).sort(), ['guide', 'technical_reader'])
  assert.equal(result.sources.find(item => item.definition.name === 'technical_reader')!.instructions, instructions)
  assert.equal(result.sources.find(item => item.definition.name === 'guide')!.instructions, 'Original guide body.')
  assert.equal(result.resources.find(item => item.uri === 'file:///evidence.txt')!.text, text)
  assert.equal(result.resources.find(item => item.uri === 'file:///evidence.bin')!.blob, Buffer.from([0, 255, 17]).toString('base64'))
  assert.deepEqual({revision: machine.revision, installations: machine.installations, selections: machine.selections, targets: machine.targets}, before)
  assert.equal(machine.executions.length, 0, 'Inspection neither invokes a model nor starts work')
})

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
  const tools = new Development(developmentAccess(machine), ['model'], allowance, clock, undefined, builds.files).bindings
  const execute = (name: string, args: Json) => {
    const binding = tools.find(item => item.id === name)!
    assert.ok('tool' in binding)
    return binding.tool.execute(args, {id: 'diagnostic', signal: new AbortController().signal})
  }
  assert.throws(() => new Endpoint(machine, clock, 'connection', {root: composition, entry: 'agent', limits: allowance}), /root is not prepared/)
  const prepared = await execute("machine.package.prepare", {root: composition})
  assert.equal(prepared.isError, false)
  const receipt = prepared.content as {root: string; compositionRoot: string; permissions: string[]}
  assert.equal(receipt.compositionRoot, composition)
  assert.deepEqual(receipt.permissions, ['model'])
  const preparedSource = await execute("machine.preparation.inspect", {root: receipt.root})
  assert.equal(preparedSource.isError, false)
  assert.equal((preparedSource.content as any).root, receipt.root)
  const wrongPrepared = await execute("machine.package.inspect", {root: receipt.root})
  assert.equal(wrongPrepared.isError, true)
  assert.match(JSON.stringify(wrongPrepared.content), /machine\.preparation\.inspect/)
  assert.equal((await execute("machine.preparation.inspect", {root: composition})).isError, true)
  assert.equal((await execute("machine.package.inspect", {target: composition})).isError, true,
    'The removed polymorphic target schema is not an alias')
  assert.throws(() => new Endpoint(machine, clock, 'connection', {root: receipt.root, entry: 'missing', limits: allowance}), /missing is not exported/)
  assert.throws(() => new Endpoint(machine, clock, 'connection', {root: 'sha256:abc??', entry: 'agent', limits: allowance}), /Invalid recipient root/)
  const beforeLookup = machine.revision
  const recovered = await execute("machine.package.inspect", {root: composition})
  assert.equal(recovered.isError, false)
  assert.deepEqual((recovered.content as any).preparations.map((item: any) => item.root), [receipt.root])
  assert.equal((recovered.content as any).more, false)
  const end = await execute("machine.package.inspect", {root: composition, after: (recovered.content as any).cursor})
  assert.deepEqual((end.content as any).preparations, [])
  assert.equal(machine.revision, beforeLookup, 'Looking up an exact content root must not prepare or run it')
  const revision = machine.revision
  const changed = await execute("machine.package.prepare", {root: receipt.root, permissions: []})
  assert.equal(changed.isError, true)
  assert.ok(JSON.stringify(changed.content).includes(composition))
  assert.match(JSON.stringify(changed.content), /Accepted permissions/)
  assert.equal(machine.revision, revision, 'diagnosing grant conflicts must not prepare another revision')
  const wrongKind = await execute("machine.package.inspect", {root: 'service:example'})
  assert.equal(wrongKind.isError, true)
  assert.match(JSON.stringify(wrongKind.content), /Invalid content reference/)
  const endpoint = new Endpoint(machine, clock, 'owned-process', {root: receipt.root, entry: 'agent', limits: allowance})
  const accepted = await endpoint.accept({id: 'request', content: 'Process input'})
  await machine.run(accepted.executionId)
  const inspected = await execute("machine.execution.observe", {execution: accepted.executionId})
  assert.equal(inspected.isError, false, JSON.stringify(inspected))
  assert.equal((inspected.content as any).root, receipt.root)
  assert.equal((inspected.content as any).input, 'Process input')
  assert.equal((inspected.content as any).outcome.status, 'completed')
  const childId = machine.inspect(accepted.executionId).calls[0]!.childId!
  assert.ok(childId)
  const child = await execute("machine.execution.observe", {execution: childId})
  assert.equal(child.isError, false, JSON.stringify(child))
  assert.equal((child.content as any).root, receipt.root)
  assert.equal((child.content as any).outcome.status, 'completed')
  assert.equal((child.content as any).input, 'Process input')
  const beforeGuess = machine.revision
  const guessed = await execute("machine.execution.observe", {execution: `${machine.id}/execution/999999`})
  assert.equal(guessed.isError, true)
  assert.match(JSON.stringify(guessed.content), /Unknown execution.*calls\[\]\.childId.*opaque/)
  assert.equal(machine.revision, beforeGuess)
  const denied = new Development(developmentAccess(machine), [], allowance, clock, undefined, builds.files).bindings.find(item => item.id === "machine.package.inspect")!
  assert.ok('tool' in denied)
  // Retained sources are readable content; the preparations outside the grant stay undisclosed.
  const deniedLookup = await denied.tool.execute({root: composition}, {id: 'denied', signal: new AbortController().signal})
  assert.equal(deniedLookup.isError, false)
  assert.deepEqual((deniedLookup.content as {preparations: unknown[]}).preparations, [])
  assert.ok(!JSON.stringify(deniedLookup.content).includes(receipt.root), 'Preparation discovery retains the same grant boundary')
  const deniedExecution = new Development(developmentAccess(machine), [], allowance, clock, undefined, builds.files).bindings.find(item => item.id === "machine.execution.observe")!
  assert.ok('tool' in deniedExecution)
  const refusal = await deniedExecution.tool.execute({execution: accepted.executionId}, {id: 'denied', signal: new AbortController().signal})
  assert.equal(refusal.isError, true)
  assert.match(JSON.stringify(refusal.content), /outside the development grant/)
  const refusedChild = await deniedExecution.tool.execute({execution: childId}, {id: 'denied', signal: new AbortController().signal})
  assert.equal(refusedChild.isError, true)
  assert.match(JSON.stringify(refusedChild.content), /outside the development grant/)
  const direct = await machine.invoke(receipt.root, 'agent', 'Direct input', limits, 'arbitrary-transport-receipt')
  await machine.run(direct)
  assert.equal((await execute("machine.execution.observe", {execution: direct})).isError, false,
    'Inspection depends on exact prepared exports and grants, not the request ID spelling')
  assert.equal((await deniedExecution.tool.execute({execution: direct}, {id: 'denied', signal: new AbortController().signal})).isError, true)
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
  const root = await machine.prepare(buildComposition([source, wrapper], 'entry'), [])
  const allowance = {calls: 8, steps: 16, concurrency: 1, timeout: 10000}
  const tools = new Development(developmentAccess(machine), [], allowance, clock, undefined, builds.files).bindings
  const inspect = tools.find(binding => binding.id === "machine.execution.observe")!
  assert.ok('tool' in inspect)
  const read = (target: string, evidence = false) => inspect.tool.execute({execution: target, evidence}, {id:'read', signal:new AbortController().signal})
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
  const automatic = await inspect.tool.execute({execution:executionId}, {id:'read', signal:new AbortController().signal})
  assert.deepEqual(automatic, review, 'Projection works without an opt-in')
  assert.deepEqual(await machine.value(machine.inspect(executionId).input!), payload, 'Accepted invocation stays exact')
  assert.deepEqual(await read(executionId), full, 'Projection does not mutate recorded work')
  const preparation = tools.find(binding => binding.id === "machine.preparation.inspect")!
  assert.ok('tool' in preparation)
  const inspected = await preparation.tool.execute({root}, {id: 'source', signal: new AbortController().signal})
  assert.equal(inspected.isError, false)
  assert.deepEqual((inspected.content as any).sources.map((item: any) => item.definition.name).sort(), ['echo', 'entry'])
  assert.equal((await read(root)).isError, true, 'Execution observation never guesses a preparation subject')
})

test('missing or revoked resources isolate an installation and recover when restored; a changed model description keeps it', async t => {
  for (const scenario of ['missing', 'changed', 'revoked'] as const) {
    const dir = directory(), path = join(dir, 'state.sqlite'), m = model()
    const options = { load: compositionLoader(m.catalog, ['model'], javascript) }
    const machine = await compose(path, m.catalog.bindings, 1, options)
    t.after(() => machine.close())
    const old = await machine.prepare(buildComposition([source()], 'agent'), ['model'])
    const healthy = await machine.prepare(buildComposition([{ path: 'healthy.md', content: `---
name: healthy
description: Independent deterministic routine
language: javascript
---
export default function(input) { return 'Healthy' }
` }], 'healthy'), [])
    const unfinished = await machine.invoke(old, 'agent', 'Retained input', liveLimits())
    const snapshot = (await machine.export()), accepted = machine.inspect(unfinished)
    await machine.close()
    const replacement = model(undefined, { ...descriptor, version: '2' })
    const catalog = scenario === 'missing' ? new ModelCatalog([]) : scenario === 'changed' ? replacement.catalog : m.catalog
    const reopened = await compose(path, catalog.bindings, 1, { load: compositionLoader(catalog, scenario === 'revoked' ? [] : ['model'], javascript) })
    t.after(() => reopened.close())
    assert.deepEqual((await reopened.export()), snapshot, 'binding observations never rewrite history')
    assert.deepEqual(reopened.inspect(unfinished), accepted)
    if (scenario === 'changed') {
      // A model connection is bound by its ID. A changed description keeps the
      // installation, and accepted work runs on the connection as described now.
      assert.equal(reopened.installations.find(item => item.root === old)!.available, true)
      assert.equal((await reopened.run(unfinished)).status, 'completed')
      assert.deepEqual([m.requests.length, replacement.requests.length], [0, 1])
      await reopened.close()
      continue
    }
    assert.equal(reopened.installations.find(item => item.root === old)!.available, false)
    assert.equal(reopened.installations.find(item => item.root === healthy)!.available, true)
    const prepare = new Development(developmentAccess(reopened), ['model'],
      {calls: 4, steps: 6, concurrency: 1, timeout: 60000}, new TestClock(), undefined, builds.files).bindings.find(binding => binding.id === "machine.package.prepare")!
    assert.ok('tool' in prepare)
    const refused = await prepare.tool.execute({root: old}, {id: 'unavailable-prepare', signal: new AbortController().signal})
    assert.equal(refused.isError, true, 'preparation cannot present an unavailable retained binding as ready')
    await assert.rejects(async () => await reopened.invoke(old, 'agent', undefined, liveLimits()), /unavailable|grant/)
    assert.deepEqual((await reopened.export()), snapshot)
    assert.ok(!reopened.targets.some(target => target.id === accepted.target.id))
    // Real startup preflight still verifies the current assembly, while the
    // unavailable installed root waits for its exact binding (2026-10-16; it
    // was formerly finished as failed).
    const yaml = join(dir, 'assembly.yaml')
    writeFileSync(yaml, 'capabilities: [echo]\nentry: echo\npermissions: []\nlimits: {calls: 0, steps: 1, concurrency: 1, timeout: 10000}\n')
    const echo = { id: 'echo', version: '1', definition: { name: 'echo', description: 'Startup' },
      step: () => ({ state: null, consume: [], calls: [], result: { status: 'completed' as const, content: 'Startup' } }) }
    await reopened.close()
    const fixture = await openAssembly(new MemoryStore(), await buildAssembly(yaml), [echo], {}, fetch, javascript)
    const assembly = fixture.assembly
    await fixture.machine.close()
    const host = await compose(path, [...catalog.bindings, ...assembly.bindings], 1,
      { load: compositionLoader(catalog, scenario === 'revoked' ? [] : ['model'], javascript) })
    t.after(() => host.close())
    assert.doesNotThrow(() => checkAssembly(host, assembly))
    const next = await host.invoke(healthy, 'healthy', undefined, liveLimits())
    assert.deepEqual(await host.run(next), { status: 'completed', content: 'Healthy' })
    assert.equal(host.inspect(unfinished).outcome, null, 'unavailable work waits; its binding is absent from this host only')
    assert.equal(host.inspect(unfinished).calls.length, 0, 'unavailable work cannot dispatch under replacement resources')
    assert.equal(m.requests.length, 0)
    const after = (await host.export())
    await host.close()
    const restored = await compose(path, m.catalog.bindings, 1, options)
    t.after(() => restored.close())
    assert.ok(restored.installations.every(item => item.available))
    assert.deepEqual((await restored.export()), after)
    assert.equal((await restored.run(unfinished)).status, 'completed', 'retained work continues on its own restored binding')
    assert.equal(m.requests.length, 1)
    const fresh = await restored.invoke(old, 'agent', 'Fresh explicit work', liveLimits())
    assert.equal((await restored.run(fresh)).status, 'completed')
    assert.equal(m.requests.length, 2)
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
  const root = await machine.prepare(bytes, ['echo']), snapshot = (await machine.export())
  await machine.close()
  for (const [bindings, runtime, pattern] of [[[ { ...echo, version: '2' } ], javascript, /echo/], [[echo], undefined, /JavaScript/]] as const) {
    const reopened = await compose(path, bindings, 1, { load: compositionLoader(catalog, ['echo'], runtime) })
    t.after(() => reopened.close())
    assert.equal(reopened.installations[0]!.available, false)
    assert.match(reopened.installations[0]!.reason!, pattern)
    assert.deepEqual((await reopened.export()), snapshot)
    await assert.rejects(async () => await reopened.invoke(root, 'code', '', liveLimits()), pattern)
    await reopened.close()
  }
  await assert.rejects(compose(path, [echo], 1, { load: () => { throw new Error('Broken loader') } }), /Broken loader/)
  // A composition recorded under a vocabulary this runtime no longer reads is
  // unavailable with its reason; the machine still opens. An earlier runtime
  // recorded it, so this process has never read its content.
  const native = compositionLoader(catalog, ['echo'], javascript), recorded = join(directory(), 'earlier.sqlite')
  const recorder = await compose(recorded, [echo], 1, { load: (read, composition) => (read(composition), {
    bindings: [{ id: 'code', version: composition, definition: { name: 'code', description: 'Recorded by an earlier runtime' }, step: ({ state }) => ({ state, consume: [], calls: [], wait: true }), resume: ({ state }) => state }],
    exports: [{ name: 'code', target: 'code', permissions: [] }] }) })
  t.after(() => recorder.close())
  await recorder.prepare(buildComposition([{ path: 'code.md', content: '---\nname: code\ndescription: Recorded by an earlier runtime\nlanguage: javascript\n---\nexport default async function() { return null }\n' }], 'code', [], []), [])
  const recording = await recorder.export()
  await recorder.close()
  const earlier = Object.assign((...[read, composition, ...rest]: Parameters<typeof native>) =>
    native(ref => {const value = read(ref); return ref === composition ? {...value as object, interfaces: [{name: 'old', actions: [{access: {state: 'instance'}}]}]} : value}, composition, ...rest),
  {describe: native.describe, inspect: native.inspect})
  const stale = await compose(recorded, [echo], 1, { load: earlier })
  t.after(() => stale.close())
  assert.equal(stale.installations[0]!.available, false)
  assert.match(stale.installations[0]!.reason!, /^Recorded composition does not read on this runtime: /)
  assert.deepEqual((await stale.export()), recording)
  await stale.close()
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
  const root = await machine.prepare(buildComposition([{ path: 'agent.md', content: `---
name: agent
description: Deferred effect
language: javascript
tools: [echo]
---
export default async function(input, tools) { return tools['echo']('work') }
` }], 'agent', [], ['echo']), ['echo'])
  const id = await machine.invoke(root, 'agent', undefined, limits)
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
  // Formerly finished as failed; since 2026-10-16 the work waits for its own
  // program, and its planned calls wait with it rather than use the host's Tool.
  assert.equal(next.view(id).outcome, null)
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
  const original = importBundle(bytes), root = await machine.prepare(bytes, ['model'])
  for (const ref of original.memory.closure(original.root)) assert.deepEqual((await machine.value(ref)), original.memory.get(ref))
  const revision = machine.revision
  assert.equal(await machine.prepare(bytes, ['model']), root)
  assert.equal(machine.revision, revision)
  assert.deepEqual((await machine.export(original.root)), bytes)
  assert.equal(m.requests.length, 0, 'installation performs no inference')
  await machine.close()
  const reopened = await compose(path, m.catalog.bindings, 1, options)
  t.after(async () => await reopened.close())
  assert.equal(reopened.installations[0]!.root, root)
  const id = await reopened.invoke(root, 'agent', 'Input', liveLimits())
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
  const first = await machine.prepare(build('First'), ['model'])
  const earlier = await machine.invoke(first, 'main', 'input', liveLimits())
  const second = await machine.prepare(build('Second'), ['model'])
  const later = await machine.invoke(second, 'main', 'input', liveLimits())
  assert.notEqual(machine.inspect(earlier).target.id, machine.inspect(later).target.id)
  assert.deepEqual(await machine.run(earlier), { status: 'completed', content: 'First' })
  assert.deepEqual(await machine.run(later), { status: 'completed', content: 'Second' })
  const child = machine.executions.find(execution => execution.rootId === earlier && execution.parentCallId)!
  assert.ok(child.target.id.startsWith(machine.inspect(earlier).target.version + '/'))
  const recursive = buildComposition([source('loop', 'Self recursion is representable.', 'tools: [loop]\n')], 'loop')
  const installed = await machine.prepare(recursive, ['model'])
  const entry = machine.installations.find(item => item.root === installed)!.installation.exports[0]!
  assert.ok(entry.permissions.includes(entry.target))
})

test('denied requirements and invalid exports fail before content or installed bindings are published', async t => {
  const m = model(), machine = await compose(join(directory(), 'state.sqlite'), m.catalog.bindings, 1,
    { load: compositionLoader(m.catalog, ['model']) })
  t.after(async () => await machine.close())
  const bytes = buildComposition([source()], 'agent'), root = importBundle(bytes).root
  const revision = machine.revision, targets = machine.targets
  await assert.rejects(async () => await machine.prepare(bytes, []), /outside the supplied permissions/)
  await assert.rejects(async () => await machine.prepare(bytes, ['model', 'secret-tool']), /exceed/)
  await assert.rejects(async () => (await machine.value(root)), /Unknown value/)
  assert.equal(machine.revision, revision)
  assert.deepEqual(machine.targets, targets)
  assert.deepEqual(machine.installations, [])
  const broken = importBundle(bytes)
  const invalid = broken.memory.put({ ...(broken.memory.get(root) as Record<string, Json>), entry: 'missing' })
  await assert.rejects(async () => await machine.prepare(exportBundle(broken.memory, invalid), ['model']), /entry/)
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
    await assert.rejects(async () => await machine.prepare(buildComposition([source()], 'agent'), ['model']), /Injected/)
    assert.equal(machine.available, false)
    assert.deepEqual(machine.installations, [])
    assert.equal(resources.targets.length, 1)
    const records = await Array.fromAsync(store.read())
    await machine.close()
    const restoredHistory = await History.open(new MemoryStore(records), () => 'unused')
    const restoredResources = new Bindings(m.catalog.bindings), restored = (await Installations.open(restoredHistory, restoredResources))
    await restored.bind(compositionLoader(m.catalog, ['model']))
    assert.equal(restored.entries.length, after ? 1 : 0)
    assert.equal(restoredResources.targets.length, after ? 2 : 1, 'Only an accepted installation publishes its routine')
    await restoredHistory.close()
  }
})

test('a new preferred model does not escape an existing installation grant or prevent reopening', async t => {
  const path = join(directory(), 'state.sqlite'), old = model(() => answer('OLD'))
  const bytes = buildComposition([source()], 'agent')
  const machine = await compose(path, old.catalog.bindings, 1, {load: compositionLoader(old.catalog, ['model'])})
  const root = await machine.prepare(bytes, ['model']), snapshot = await machine.export()
  await machine.close()
  const newer = model(() => answer('NEW'), {...descriptor, connection: 'new-model', id: 'new-generation'})
  const needs = {operation: 'generation' as const, tools: false, structured_output: false}
  const selection = {select: {operation: 'generation' as const}}
  const catalog = new ModelCatalog([newer.catalog.resolve(selection, needs).resource, old.catalog.resolve(selection, needs).resource], ['new-model', 'model'])
  const grants = ['new-model', 'model']
  const reopened = await compose(path, catalog.bindings, 1, {load: compositionLoader(catalog, grants)})
  t.after(() => reopened.close())
  assert.deepEqual(await reopened.export(), snapshot, 'Catalog extension does not rewrite accepted installation or history')
  assert.equal(reopened.installations.find(item => item.root === root)!.available, true)
  const id = await reopened.invoke(root, 'agent', undefined, liveLimits())
  assert.deepEqual(await reopened.run(id), {status: 'completed', content: 'OLD'})
  assert.deepEqual(reopened.inspect(id).permissions, ['model'])
  assert.equal(newer.requests.length, 0)
  const next = await reopened.prepare(bytes, grants)
  assert.notEqual(next, root)
  const fresh = await reopened.invoke(next, 'agent', undefined, liveLimits())
  assert.deepEqual(await reopened.run(fresh), {status: 'completed', content: 'NEW'})
})

test('one portable composition binds independently to two catalogs and never imports resources or authority', async () => {
  const dir = directory(), bytes = buildComposition([source()], 'agent'), installations: string[] = []
  for (const [index, name] of ['alpha', 'beta'].entries()) {
    const m = model(() => answer(name), { ...descriptor, connection: name, provider: name, id: name })
    const machine = await compose(join(dir, `${index}.sqlite`), m.catalog.bindings, 1, { load: compositionLoader(m.catalog, [name]) })
    try {
      const root = await machine.prepare(bytes, [name])
      installations.push(root)
      assert.deepEqual((await machine.export(importBundle(bytes).root)), bytes)
      const id = await machine.invoke(root, 'agent', undefined, liveLimits())
      assert.deepEqual(await machine.run(id), { status: 'completed', content: name })
      assert.deepEqual(machine.inspect(id).permissions, [name])
    } finally { await machine.close() }
  }
  assert.notEqual(installations[0], installations[1])
})

test('an agent builds, starts and opens uninstalled work through ordinary calls, then installs it separately', async t => {
  const work = source('created', 'Created agent result.')
  const m = model(input => {
    const offered = offeredTools(input.tools.map(tool => tool.name))
    const invoke = (name: string, args: Json) => call(offered.name(name), args)
    if (input.instructions === work.content.split('---\n').at(-1)) return answer('Created agent result.')
    if (!input.turns.length) return invoke("machine.package.build", builds.capture({
      sources: [{ ...work, content: work.content.replace('description: Installation witness\n', '') }], entry: 'created',
    }))
    const last = input.turns.findLast(turn => turn.results.length)!
    const received = input.notifications?.at(-1)?.outcome ?? last.results[0]!.outcome
    if(received.status === 'accepted') return answer('Waiting for accepted work')
    const result = received.content as Record<string, Json>
    const name = last.response.calls[0]!.name
    if (offered.is(name, "machine.package.build")) {
      if (received.status === 'failed') {
        assert.match(String(result.error), /created.md: Tool description is required and must be a string/)
        return invoke("machine.package.build", builds.capture({ sources: [work], entry: 'created' }))
      }
      return invoke("machine.package.start", { root: result.root!, entry: 'created', input: 'Test it.', open: true })
    }
    if (offered.is(name, "machine.package.start") || !result.outcome) return invoke("machine.execution.observe", { execution: result.executionId! })
    return answer('Verified created agent: ' + (result.outcome as { content: string }).content)
  })
  const path = join(directory(), 'state.sqlite'), clock = new TestClock()
  clock.wait = async () => { assert.fail('Inspection must release the sole scheduler slot for queued work') }
  const options = { load: compositionLoader(m.catalog, ['model', ...developmentNames]) }
  const tools = (machine: Machine) => new Development(developmentAccess(machine), ['model'], { calls: 4, steps: 6, concurrency: 1, timeout: 60000 }, clock, undefined, builds.files).bindings
  const bindings = (machine: Machine) => [...m.catalog.bindings, ...tools(machine)]
  const machine = await compose(path, bindings, 1, options)
  t.after(() => machine.close())
  const sources = [source('builder', 'Build, install, start and inspect the requested agent.', `tools: [${developmentNames.join(', ')}]\n`)]
  const developer = await machine.prepare(buildComposition(sources, 'builder', [], developmentNames), ['model', ...developmentNames])
  const id = await machine.invoke(developer, 'builder', 'Create a simple agent and test it.', { ...liveLimits(), calls: 60, steps: 60 })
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
  const started = machine.executions.filter(execution => execution.requestId?.startsWith('session:'))
  assert.equal(started.length, 1)
  assert.equal(started[0]!.outcome?.status, 'completed')
  assert.deepEqual(started[0]!.permissions, ['model'])
  assert.equal((await agents.sessions()).items.find(item => item.id === started[0]!.id)?.name, 'created')
  assert.equal(machine.inspect(id).calls.some(call => ["machine.package.prepare", "machine.package.select"].includes(call.target?.id ?? '')), false)
  assert.ok(machine.inspect(id).calls.some(call => call.target?.id === "machine.package.build" && call.dispatched))
  const before = machine.revision
  const start = tools(machine).find(binding => binding.id === "machine.package.start")!
  assert.ok('tool' in start)
  const startCall = machine.inspect(id).calls.find(call => call.target?.id === "machine.package.start")!
  const repeated = await start.tool.execute(await machine.value(startCall.args!), { id: startCall.id, signal: new AbortController().signal })
  assert.equal(repeated.isError, false)
  assert.equal((repeated.content as {executionId: string}).executionId, started[0]!.id)
  assert.equal(machine.revision, before, 'lost start acknowledgement reuses the same receipt')
  const conflicting = {...await machine.value(startCall.args!) as Record<string, Json>, input: 'Another operation'}
  assert.match(JSON.stringify((await start.tool.execute(conflicting, {id: startCall.id, signal: new AbortController().signal})).content),
    /Conflicting start request identity/)
  assert.equal(machine.revision, before, 'An existing receipt cannot authorize different input')
  const changed = {...await machine.value(startCall.args!) as Record<string, Json>, open: false}
  assert.equal((await start.tool.execute(changed, {id: startCall.id, signal: new AbortController().signal})).isError, true,
    'A completed caller cannot create another invocation by changing the opening mode')
  assert.equal(machine.revision, before)
  await machine.close()
  const reopened = await compose(path, bindings, 1, options)
  t.after(async () => await reopened.close())
  assert.deepEqual(await reopened.outcome(reopened.inspect(id).outcome!), outcome)
  assert.equal(reopened.installations.length, 2)
  const reopenedAgents = new Agents(reopened, configuration, clock)
  assert.equal((await reopenedAgents.sessions()).items[0]!.id, started[0]!.id)
  assert.equal(reopenedAgents.list().some(agent => agent.name === 'created'), false)
  const install = tools(reopened).find(binding => binding.id === "machine.package.select")!
  assert.ok('tool' in install)
  const installed = await install.tool.execute({id: 'created', version: 0, root: created.root}, {id: 'publish-created', signal: new AbortController().signal})
  assert.equal(installed.isError, false)
  assert.deepEqual((installed.content as {agents: string[]}).agents, ['created'], 'a prepared root reports all declared public agents')
  assert.equal(reopenedAgents.list().filter(agent => agent.name === 'created').length, 1)
  assert.equal((await reopenedAgents.sessions()).items.length, 1, 'installation starts no new work')
  // A package declaring agents must select its exact accepted preparation.
  // The raw composition remains reusable technical content without public identity.
  const content = await install.tool.execute({id: 'created-content', version: 0, root: created.installation.package!.$ref}, {id: 'publish-content', signal: new AbortController().signal})
  assert.equal(content.isError, true)
  assert.match(JSON.stringify(content.content), /declares public agents; selecting content installs no launcher\. Install its accepted preparation instead: sha256:[0-9a-f]{64}\./)
  assert.equal(reopened.selections.some(item => item.id === 'created-content'), false, 'a refused selection records nothing')
  // A position that may not install settles its selection with the same rules and no effect. A builder
  // with no such act spent a dozen turns on substitute calls while intending install_agent.
  const check = tools(reopened).find(binding => binding.id === "machine.package.check")!
  assert.ok('tool' in check)
  const checking = (args: Record<string, Json>, id: string) => check.tool.execute(args, {id, signal: new AbortController().signal})
  const selectedBefore = JSON.stringify(reopened.selections)
  const fresh = await checking({id: 'second', version: 0, root: created.root}, 'check-new')
  assert.equal(fresh.isError, false, JSON.stringify(fresh.content))
  assert.deepEqual(fresh.content, {selection: {id: 'second', version: 0, root: created.root},
    recorded: {root: created.installation.package!.$ref, preparation: created.root}, agents: ['created'], installed: false},
    'The selection to report is the checked arguments, apart from what an installation would record')
  const current = (installed.content as {version: number}).version
  assert.equal((await checking({id: 'created', version: current, root: created.root}, 'check-update')).isError, false)
  const stale = await checking({id: 'created', version: 0, root: created.root}, 'check-stale')
  assert.equal(stale.isError, true)
  assert.ok(JSON.stringify(stale.content).includes(`is at version ${current}, not 0; an update names the current version`), JSON.stringify(stale.content))
  const premature = await checking({id: 'second', version: 3, root: created.root}, 'check-premature')
  assert.ok(JSON.stringify(premature.content).includes('is at version 0, not 3; it does not exist yet'), JSON.stringify(premature.content))
  const runnable = await checking({id: 'second', version: 0, root: created.installation.package!.$ref}, 'check-content')
  assert.equal(runnable.isError, true)
  assert.match(JSON.stringify(runnable.content), /selecting content installs no launcher\. Install its accepted preparation instead: sha256:[0-9a-f]{64}\./)
  assert.equal(JSON.stringify(reopened.selections), selectedBefore, 'Checking selects nothing')
  assert.equal(reopenedAgents.list().filter(agent => agent.name === 'created').length, 1)
  assert.equal(reopenedAgents.list().filter(agent => agent.name === 'created').length, 1)
  // An address that is no composition root is refused with the kinds that are, before any effect.
  const restart = tools(reopened).find(binding => binding.id === "machine.package.start")!
  assert.ok('tool' in restart)
  const unknown = await restart.tool.execute({root: 'sha256:' + 'e'.repeat(64), entry: 'created'}, {id: 'start-unknown', signal: new AbortController().signal})
  assert.equal(unknown.isError, true)
  assert.match(JSON.stringify(unknown.content), /No retained composition at sha256:e+\. .*content root returned by machine\.package\.build.*nothing was prepared or started/)
  // An entry that the root does not export is refused with the exports it has.
  const missing = await callTool(reopened, restart, {root: created.root, entry: 'internal_step'})
  assert.equal(missing.isError, true)
  assert.match(JSON.stringify(missing.content), /Unknown installed export: \\"internal_step\\"\. Public exports of this prepared root: created\. A routine that is not exported/)
  // A build root that nobody prepared is readable composition content: its sources are shown, nothing is bound.
  const inspect = tools(reopened).find(binding => binding.id === "machine.package.inspect")!
  assert.ok('tool' in inspect)
  const unprepared = await reopened.admit(buildComposition([source('unprepared', 'Never prepared.')], 'unprepared'))
  const shown = await inspect.tool.execute({root: unprepared}, {id: 'inspect-content', signal: new AbortController().signal})
  assert.equal(shown.isError, false, JSON.stringify(shown.content))
  const result = shown.content as {contentRoot: string; preparations: unknown[]; sources: {address: string; definition: {name: string}}[]; notice: string}
  assert.equal(result.contentRoot, unprepared)
  assert.deepEqual(result.preparations, [])
  assert.deepEqual(result.sources.map(item => item.definition.name), ['unprepared'])
  assert.match(result.notice, /no accepted preparation/)
  assert.equal(reopened.installations.length, 2, 'Inspection prepared nothing')
  const absent = await inspect.tool.execute({root: 'sha256:' + 'f'.repeat(64)}, {id: 'inspect-absent', signal: new AbortController().signal})
  assert.equal(absent.isError, true)
  assert.match(JSON.stringify(absent.content), /not a retained composition root/)
  // A directory snapshot is a different subject; package inspection cannot
  // substitute for the computer's explicitly granted directory reader.
  const program = await reopened.admit(buildDirectory({type: 'directory', children: [
    {name: 'public', value: {type: 'directory', children: [{name: 'app.js', value: {type: 'file', blob: Buffer.from('render()').toString('base64'), executable: false}}]}},
    {name: 'server.mjs', value: {type: 'file', blob: Buffer.from('listen(4180)').toString('base64'), executable: false}}]}))
  const listed = await inspect.tool.execute({root: program}, {id: 'inspect-directory', signal: new AbortController().signal})
  assert.equal(listed.isError, true)
  assert.match(JSON.stringify(listed.content), /not a retained composition root/)
  assert.equal(reopened.installations.length, 2, 'Inspection prepared nothing')
  // An observer once inspected the routine-graph prefix of an export target; the refusal names the prepared root.
  const graph = created.installation.exports[0]!.target.split('/')[0]!
  const prefix = await inspect.tool.execute({root: graph}, {id: 'inspect-prefix', signal: new AbortController().signal})
  assert.equal(prefix.isError, true)
  assert.ok(JSON.stringify(prefix.content).includes(`inspect the prepared root instead: ${created.root}`), JSON.stringify(prefix.content))
  // An explicit grant list without the routine's model connection says what the list did and how to repair it.
  const reprepare = tools(reopened).find(binding => binding.id === "machine.package.prepare")!
  assert.ok('tool' in reprepare)
  const narrowed = await reprepare.tool.execute({root: created.installation.composition.$ref, permissions: []}, {id: 'prepare-narrowed', signal: new AbortController().signal})
  assert.equal(narrowed.isError, true)
  assert.match(JSON.stringify(narrowed.content), /outside the supplied permissions.*supplied permissions \[\] are the complete grant set.*Omit permissions to prepare under the host defaults.*Nothing was prepared or started/)
  const removed = await install.tool.execute({id: 'created', version: (installed.content as {version: number}).version, root: null}, {id: 'remove-created', signal: new AbortController().signal})
  assert.equal(removed.isError, false)
  assert.deepEqual((removed.content as {agents: string[]}).agents, [])
  assert.equal(reopenedAgents.list().some(agent => agent.name === 'created'), false)
  assert.equal(reopenedAgents.session(started[0]!.id).outcome?.status, 'completed', 'removal retains the uninstalled session and outcome')
  const next = await reopened.invoke(created.root, 'created', 'Again', liveLimits())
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
  const root = await machine.prepare(buildComposition([source()], 'agent'), ['model'])
  const tools = new Development(developmentAccess(machine), ['model'], { calls: 4, steps: 6, concurrency: 1, timeout: 60000 }, clock, undefined, builds.files).bindings
  const execute = (name: string, args: Json, signal = new AbortController().signal) => {
    const binding = tools.find(binding => binding.id === name)!
    assert.ok('tool' in binding)
    return name === "machine.package.start" ? callTool(machine, binding, args) : binding.tool.execute(args, { id: 'inspection-test', signal })
  }
  clock.time = Date.now()
  const started = (await execute("machine.package.start", { root, entry: 'agent' })).content as { executionId: string }
  const running = machine.run(started.executionId)
  await entered.promise
  const abort = new AbortController()
  const interrupted = execute("machine.execution.observe", { execution: started.executionId }, abort.signal)
  await paused.promise
  abort.abort()
  assert.equal((await interrupted).isError, true)
  assert.equal(machine.inspect(started.executionId).outcome, null)
  let returned = false
  const observed = execute("machine.execution.observe", { execution: started.executionId }).then(value => { returned = true; return value })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(returned, false, 'A pending inference is observed without another model poll')
  release.resolve()
  await running
  const report = (await observed).content as { outcome: { content: string }; calls: { name: string; status: string }[] }
  const final = (await execute("machine.execution.observe", { execution: started.executionId })).content as { outcome: { content: string } }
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
  const tools = new Development(developmentAccess(machine), [], {calls:8,steps:16,concurrency:2,timeout:60000}, clock, undefined, builds.files).bindings
  let sequence = 0
  const execute = (name: string, args: Json) => {
    const binding = tools.find(binding => binding.id === name)!
    assert.ok('tool' in binding)
    return name === "machine.package.start" ? callTool(machine, binding, args) : binding.tool.execute(args, {id:`typed-start-${++sequence}`,signal:new AbortController().signal})
  }
  const invalid = await execute("machine.package.build", builds.capture({sources:[{...sources[0]!,content:sources[0]!.content.replace('Forward a typed argument.', 'Forward: a typed argument.')}], entry:'main'}))
  assert.equal(invalid.isError, true)
  assert.match(JSON.stringify(invalid.content), /main.md: Invalid native source YAML:.*line 2, column/)
  const root = await machine.prepare(buildComposition(sources, 'main'), [])
  const before = machine.executions.length
  const rejected = await execute("machine.package.start", {root,entry:'main',input:{count:'wrong'}})
  assert.equal(rejected.isError, true)
  assert.match(JSON.stringify(rejected.content), /\$\.count: expected integer/)
  assert.equal(machine.executions.length, before + 1, 'Only the refused caller is recorded; no recipient starts')
  const start = await execute("machine.package.start", {root,entry:'main',input:{count:21}})
  assert.equal(start.isError, false)
  const id = (start.content as {executionId:string}).executionId
  assert.deepEqual(await machine.run(id), {status:'completed',content:42})
  const inspected = await execute("machine.execution.observe", {execution: id})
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
  const root = await machine.prepare(buildComposition(sources, 'parallel'), ['model'])
  const clock = new TestClock()
  clock.time = Date.now()
  clock.wait = async () => { assert.fail('Queued sibling needs the observation slot') }
  const tools = new Development(developmentAccess(machine), ['model'], { calls: 8, steps: 16, concurrency: 2, timeout: 60000 }, clock, undefined, builds.files).bindings
  const execute = async (name: string, args: Json) => {
    const binding = tools.find(binding => binding.id === name)!
    assert.ok('tool' in binding)
    return name === "machine.package.start" ? callTool(machine, binding, args) : binding.tool.execute(args, { id: 'parallel-inspection', signal: new AbortController().signal })
  }
  const started = (await execute("machine.package.start", { root, entry: 'parallel' })).content as { executionId: string }
  const running = machine.run(started.executionId)
  await entered.promise
  const observed = await execute("machine.execution.observe", { execution: started.executionId })
  assert.equal(observed.isError, false)
  assert.equal((observed.content as { outcome: unknown }).outcome, null)
  release.resolve()
  assert.equal((await running).status, 'completed')
  assert.equal(m.requests.length, 2)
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
  await assert.rejects(async () => await restored.invoke(root, 'anything', undefined, liveLimits()), /loader/)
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
    const installed = await machine.prepare(library, ['model'])
    const imports = [{ name: 'validate', bundle: library, export: 'review' }]
    const modelAgent = await machine.prepare(buildComposition([source('agent', 'Caller', 'tools: [validate]\n')], 'agent', [], [], imports), ['model'])
    const codeAgent = await machine.prepare(buildComposition([code('agent', `export default async function(input, tools) { return tools['validate'](input) }`, 'tools: [validate]\n')], 'agent', [], [], imports), ['model'])
    const first = await machine.invoke(modelAgent, 'agent', 'Run both', {...liveLimits(),calls:64,steps:128})
    assert.deepEqual(await machine.run(first), { status: 'completed', content: 'FIRST | SECOND' })
    const second = await machine.invoke(codeAgent, 'agent', 'third', liveLimits())
    assert.deepEqual(await machine.run(second), { status: 'completed', content: 'THIRD' })
    const target = machine.installations.find(item => item.root === installed)!.installation.exports[0]!.target
    assert.equal(machine.inspect(first).calls.filter(call => call.target?.id === target).length, 2)
    assert.equal(machine.inspect(second).calls[0]!.target!.id, target)
    assert.equal(m.requests.filter(request => request.instructions === 'Caller')[0]!.tools[0]!.name, 'validate')
    assert.ok(machine.executions.filter(execution => execution.parentCallId).every(execution => execution.rootId === first || execution.rootId === second))
  } finally { await machine.close() }
})
