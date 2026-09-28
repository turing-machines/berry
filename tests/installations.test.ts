import { developmentAccess } from '../composition/development.ts'
import { after, test, type TestContext } from 'node:test'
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

const javascript = new JavaScript()
after(() => javascript.close())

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
function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'berry-installation-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const liveLimits = () => ({ ...limits, deadline: Date.now() + 10000 })

test('missing or changed resources isolate an installation, preserve history, and recover when restored', async t => {
  for (const scenario of ['missing', 'changed', 'revoked'] as const) {
    const dir = directory(t), path = join(dir, 'state.sqlite'), m = model()
    const options = { load: compositionLoader(m.catalog, ['model'], javascript) }
    const machine = await compose(path, m.catalog.bindings, 1, options)
    t.after(() => machine.close())
    const old = await machine.install(buildComposition([source()], 'agent'), ['model'])
    const healthy = await machine.install(buildComposition([{ path: 'healthy.md', content: `---
name: healthy
description: Independent deterministic routine
language: javascript
---
export function step() { return {state: null, consume: [], calls: [], result: {status: 'completed', content: 'Healthy'}} }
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
  const path = join(directory(t), 'state.sqlite'), echo = tool(async () => ({ isError: false, content: 'echo' })), catalog = new ModelCatalog([])
  const machine = await compose(path, [echo], 1, { load: compositionLoader(catalog, ['echo'], javascript) })
  t.after(() => machine.close())
  const bytes = buildComposition([{ path: 'code.md', content: `---
name: code
description: Uses a host tool
language: javascript
tools: [echo]
---
export function step({state, results}) {
  if (state === null) return {state: true, consume: [], calls: [{target: 'echo', args: 'Hello'}]}
  return {state, consume: results.map(r => r.id), calls: [], result: results[0].outcome}
}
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
export function step() { return {state: true, consume: [], calls: [{target: 'echo', args: 'work'}]} }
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
  const dir = directory(t), path = join(dir, 'state.sqlite'), m = model()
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
    : input.instructions === 'Main' ? answer(String(input.turns[0]!.results[0]!.outcome.content)) : answer(input.instructions))
  const machine = await compose(join(directory(t), 'state.sqlite'), m.catalog.bindings, 2, { load: compositionLoader(m.catalog, ['model']) })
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
  const m = model(), machine = await compose(join(directory(t), 'state.sqlite'), m.catalog.bindings, 1,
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
  const path = join(directory(t), 'state.sqlite'), old = model(() => answer('OLD'))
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

test('one portable composition binds independently to two catalogs and never imports resources or authority', async t => {
  const dir = directory(t), bytes = buildComposition([source()], 'agent'), installations: string[] = []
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

test('a native development agent builds, installs, starts and inspects another native agent through ordinary model tool calls', async t => {
  const work = source('created', 'Created agent result.')
  const m = model(input => {
    if (input.instructions === work.content.split('---\n').at(-1)) return answer('Created agent result.')
    if (!input.turns.length) return call('build_agent', {
      sources: [{ ...work, content: work.content.replace('description: Installation witness\n', '') }], entry: 'created',
    })
    const last = input.turns.at(-1)!, result = last.results[0]!.outcome.content as Record<string, Json>
    const name = last.response.calls[0]!.name
    if (name === 'build_agent') {
      if (last.results[0]!.outcome.status === 'failed') {
        assert.match(String(result.error), /created.md: Tool description is required and must be a string/)
        return call('build_agent', { sources: [work], entry: 'created' })
      }
      return call('install_agent', { root: result.root! })
    }
    if (name === 'install_agent') return call('start_agent', { root: result.root!, entry: 'created', input: 'Test it.' })
    if (name === 'start_agent' || !result.outcome) return call('inspect_agent', { target: result.executionId! })
    return answer('Verified created agent: ' + (result.outcome as { content: string }).content)
  })
  const path = join(directory(t), 'state.sqlite'), clock = new TestClock()
  clock.wait = async () => { assert.fail('Inspection must release the sole scheduler slot for queued work') }
  const options = { load: compositionLoader(m.catalog, ['model', ...developmentNames]) }
  const tools = (machine: Machine) => developmentTools(developmentAccess(machine), ['model'], { calls: 4, steps: 6, concurrency: 1, timeout: 60000 }, clock)
  const bindings = (machine: Machine) => [...m.catalog.bindings, ...tools(machine)]
  const machine = await compose(path, bindings, 1, options)
  const sources = [source('builder', 'Build, install, start and inspect the requested agent.', `tools: [${developmentNames.join(', ')}]\n`)]
  const developer = await machine.install(buildComposition(sources, 'builder', [], developmentNames), ['model', ...developmentNames])
  const id = await machine.startInstalled(developer, 'builder', 'Create a simple agent and test it.', { ...liveLimits(), calls: 60, steps: 60 })
  // Use the same clock domain as the host for independently started work.
  clock.time = Date.now()
  const outcome = await machine.run(id)
  assert.deepEqual(outcome, { status: 'completed', content: 'Verified created agent: Created agent result.' })
  const created = machine.installations.find(item => item.root !== developer)!
  const started = machine.executions.filter(execution => execution.requestId?.startsWith('agent:'))
  assert.equal(started.length, 1)
  assert.equal(started[0]!.outcome?.status, 'completed')
  assert.deepEqual(started[0]!.permissions, ['model'])
  assert.ok(machine.inspect(id).calls.some(call => call.target?.id === 'build_agent' && call.dispatched))
  const before = machine.revision
  const start = tools(machine).find(binding => binding.id === 'start_agent')!
  assert.ok('tool' in start)
  const startCall = machine.inspect(id).calls.find(call => call.target?.id === 'start_agent')!
  await start.tool.execute({ root: created.root, entry: 'created', input: 'Test it.' }, { id: startCall.id, signal: new AbortController().signal })
  assert.equal(machine.revision, before, 'lost start acknowledgement reuses the same receipt')
  await machine.close()
  const reopened = await compose(path, bindings, 1, options)
  t.after(async () => await reopened.close())
  assert.deepEqual(reopened.inspect(id).outcome, outcome)
  assert.equal(reopened.installations.length, 2)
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
  const machine = await compose(join(directory(t), 'state.sqlite'), m.catalog.bindings, 2,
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
  const machine = await compose(join(directory(t), 'state.sqlite'), [], 2,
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
export function step({state,input,results}) {
  if (state === null) return {state:true,consume:[],calls:[{target:'twice',args:input.count}]}
  return {state,consume:results.map(r=>r.id),calls:[],result:results[0].outcome}
}`},
    {path:'twice.md', content:`---
name: twice
description: Double a number.
language: javascript
input: {type: integer}
output: {type: integer}
---
export function step({input}) {return {state:null,consume:[],calls:[],result:{status:'completed',content:input*2}}}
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
  const machine = await compose(join(directory(t), 'state.sqlite'), m.catalog.bindings, 1,
    { load: compositionLoader(m.catalog, ['model'], javascript) })
  t.after(() => machine.close())
  const sources = [source('first', 'First'), source('second', 'Second'), { path: 'parallel.md', content: `---
name: parallel
description: Two independent model calls.
language: javascript
tools: [first, second]
---
export function step({state, results}) {
  if (state === null) return {state: 0, consume: [], calls: [{target: 'first'}, {target: 'second'}]}
  const count = state + results.length
  return {state: count, consume: results.map(result => result.id), calls: [],
    ...(count === 2 ? {result: {status: 'completed', content: 'Both finished'}} : {})}
}` }]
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

test('development composition independently inspects artifacts, routes review criteria, and stops at acceptance or three attempts', async t => {
  for (const acceptAt of [1, 2, Infinity, 0]) {
    const wrongIdentity = acceptAt === 0
    const problems = wrongIdentity ? [] : ['required_behavior: implement_missing_requirements']
    let builds = 0, reviews = 0
    let report: Json = null
    const m = model(input => {
      const args = input.input as { previous?: Json; problems?: string[]; evidence: {id: string; text: string}[] }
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
          reviews++
          const {evidence} = ((input as ClassificationInput).state as {input: {evidence: {id: string; text: string}[]}}).input
          assert.equal(evidence.length, 5)
          assert.ok(evidence.some(item => item.id === 'work'))
          assert.ok(evidence.some(item => item.id === 'artifact:1/source:1' && item.text.includes('artifact')))
          assert.ok(evidence.some(item => item.id === 'test:1' && item.text.includes('Actual artifact result')))
          const answers = Object.fromEntries(Object.entries((input as ClassificationInput).questions).map(([name, question]) => {
            assert.equal(question.type, 'choice')
            const choice = reviews < acceptAt && name === 'required_behavior' ? 'implement_missing_requirements' : 'complete'
            return [name, {type: 'choice', choice, confidence: 1,
              probabilities: Object.fromEntries(Object.keys(question.criteria!).map(label => [label, label === choice ? 1 : 0]))}]
          }))
          return {isError: false, content: {answers, usage: {}, metadata: null}}
        },
      }}])
    const grants = ['model', 'classifier', ...developmentNames], clock = new TestClock()
    clock.time = Date.now()
    const machine = await compose(join(directory(t), 'state.sqlite'), machine => [...catalog.bindings,
      ...developmentTools(developmentAccess(machine), ['model'], { calls: 8, steps: 16, concurrency: 2, timeout: 60000 }, clock)], 2,
      { load: compositionLoader(catalog, grants, javascript) })
    try {
      const root = await machine.install(buildComposition([{ path: 'artifact.md', content: `---
name: artifact
description: Actual installed evidence.
language: javascript
---
export function step() { return {state:null,consume:[],calls:[],result:{status:'completed',content:'Actual artifact result'}} }` }], 'artifact'), ['model'])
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
      const sources = ['work', 'build', 'check'].map(name => {
        const text = readFileSync(`bundles/development/${name}.md`, 'utf8').replace(/  (?:max_output_tokens|effort): [^\n]+\n/g, '')
          .replace('interaction: stream', 'interaction: request')
          .replace(/^tools: \[build_agent,.*$/m, 'tools: [build_agent, install_agent, start_agent, inspect_agent]')
        return {path:`${name}.md`, content:name === 'work' || name === 'check' ? text
          : text.slice(0, text.indexOf('\n---\n', 4) + 5) + 'Builder'}
      })
      const composition = await machine.install(buildComposition(sources, 'developer_work', [], developmentNames), grants)
      const id = await machine.startInstalled(composition, 'developer_work', { goal: 'Create an artifact.', previous: {} }, {...liveLimits(), calls:80, steps:160})
      const outcome = await machine.run(id), attempts = wrongIdentity ? 3 : Math.min(acceptAt, 3)
      const accepted = !wrongIdentity && acceptAt <= 3
      assert.deepEqual(outcome, {status:'completed', content:{done:accepted, problems:accepted ? [] : problems, report, attempts}})
      assert.equal(builds, attempts)
      assert.equal(reviews, wrongIdentity ? 0 : attempts)
      assert.equal(machine.inspect(id).calls.filter(call => call.target?.definition.name === 'inspect_agent').length, (wrongIdentity ? 2 : 3) * attempts)
    } finally { await machine.close() }
  }
})

test('the shipped development example executes checker feedback and terminates on acceptance or exhaustion', async t => {
  const instructions = readFileSync('bundles/development/build.md', 'utf8')
  const body = instructions.match(/```javascript\n(export function step\(\{state, input, results\}\)[\s\S]*?)\n```/)![1]!
  const problems = ['The candidate does not fulfill the supplied goal; address missing or incorrect required evidence.']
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
    const machine = await compose(join(directory(t), 'state.sqlite'), m.catalog.bindings, 1,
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
    const machine = await compose(join(directory(t), 'state.sqlite'), m.catalog.bindings, 1,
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
  const path = join(directory(t), 'state.sqlite'), machine = await compose(path, [], 1)
  const memory = new Memory(), leaf = memory.put({ raw: 'AP+A', mediaType: 'application/octet-stream' })
  const root = memory.put({ image: reference(leaf) }), bytes = exportBundle(memory, root)
  assert.equal(await machine.admit(bytes), root)
  assert.equal(await machine.admit(bytes), root)
  assert.deepEqual(machine.installations, [])
  const snapshot = (await machine.export())
  await machine.close()
  const restored = await compose(join(directory(t), 'restored.sqlite'), [], 1, { bundle: snapshot })
  t.after(async () => await restored.close())
  assert.deepEqual((await restored.export(root)), bytes)
  assert.equal((await restored.value(leaf)) && address((await restored.value(leaf))), leaf)
  await assert.rejects(async () => await restored.startInstalled(root, 'anything', undefined, liveLimits()), /loader/)
  const empty = buildComposition([], null, [])
  assert.equal(readComposition(ref => importBundle(empty).memory.get(ref), importBundle(empty).root).definition.entry, null)
})

test('model calls import aliases in one batch, and portable code calls the same model-backed library export', async t => {
  const m = model(input => {
    if (input.instructions === 'Caller' && !input.turns.length) return { ...answer(''), status: 'tool_calls', calls: [
      { id: 'first', name: 'validate', args: 'first' }, { id: 'second', name: 'validate', args: 'second' },
    ] }
    if (input.instructions === 'Reviewer' && !input.turns.length) return call('normalize', String(input.input))
    return answer(input.turns.at(-1)!.results.map(result => String(result.outcome.content)).join(' | '))
  })
  const code = (name: string, body: string, extra = '') => ({ path: `${name}.md`,
    content: `---\nname: ${name}\ndescription: Portable code\nlanguage: javascript\n${extra}---\n${body}` })
  const library = buildComposition([source('review', 'Reviewer', 'tools: [normalize]\n'),
    code('normalize', `export function step({input}) {
      return {state: null, consume: [], calls: [], result: {status: 'completed', content: input.toUpperCase()}}
    }`)], null, ['review'])
  const machine = await compose(join(directory(t), 'state.sqlite'), m.catalog.bindings, 4,
    { load: compositionLoader(m.catalog, ['model'], javascript) })
  try {
    const installed = await machine.install(library, ['model'])
    const imports = [{ name: 'validate', bundle: library, export: 'review' }]
    const modelAgent = await machine.install(buildComposition([source('agent', 'Caller', 'tools: [validate]\n')], 'agent', [], [], imports), ['model'])
    const codeAgent = await machine.install(buildComposition([code('agent', `export function step({state, input, results}) {
      if (state === null) return {state: true, consume: [], calls: [{target: 'validate', args: input}]}
      return {state, consume: results.map(r => r.id), calls: [], result: results[0].outcome}
    }`, 'tools: [validate]\n')], 'agent', [], [], imports), ['model'])
    const first = await machine.startInstalled(modelAgent, 'agent', 'Run both', liveLimits())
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
