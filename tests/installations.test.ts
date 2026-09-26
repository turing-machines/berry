import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ModelCatalog, type GenerationDescriptor } from '../machine/models/catalog.ts'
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
function model(respond: (input: GenerationInput) => GenerationResult = input => answer(input.instructions), d = descriptor) {
  const requests: GenerationInput[] = []
  const generation: Generation = {
    definition: { name: 'generate', description: 'Controlled generation', input: { type: 'object' }, output: { type: 'object' } },
    prepare: input => input as Json,
    async execute(args) {
      const input = args as GenerationInput
      requests.push(input)
      return { isError: false, content: respond(input) }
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
  for (const ref of original.memory.closure(original.root)) assert.deepEqual(machine.value(ref), original.memory.get(ref))
  const revision = machine.revision
  assert.equal(await machine.install(bytes, ['model']), root)
  assert.equal(machine.revision, revision)
  assert.deepEqual(machine.export(original.root), bytes)
  assert.equal(m.requests.length, 0, 'installation performs no inference')
  await machine.close()
  const reopened = await compose(path, m.catalog.bindings, 1, options)
  t.after(async () => await reopened.close())
  assert.equal(reopened.installations[0]!.root, root)
  const id = await reopened.startInstalled(root, 'agent', 'Input', liveLimits())
  assert.equal((await reopened.run(id)).status, 'completed')
  assert.match(m.requests[0]!.instructions, /Retained|Shared guide/)
  assert.deepEqual(reopened.value(original.root), original.memory.get(original.root))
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
  await assert.rejects(async () => await machine.install(bytes, []), /not granted/)
  await assert.rejects(async () => await machine.install(bytes, ['model', 'secret-tool']), /exceed/)
  assert.throws(() => machine.value(root), /Unknown value/)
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
    const resources = new Bindings(m.catalog.bindings), installed = new Installations(history, resources)
    installed.bind(compositionLoader(m.catalog, ['model']))
    const control = new Control(history, resources, new TestClock(), 1), machine = new Machine(control, installed)
    store.failAt = history.revision
    store.after = after
    await assert.rejects(async () => await machine.install(buildComposition([source()], 'agent'), ['model']), /Injected/)
    assert.equal(machine.available, false)
    assert.deepEqual(machine.installations, [])
    assert.equal(resources.targets.length, 1)
    const records = await Array.fromAsync(store.read())
    await machine.close()
    const restoredHistory = await History.open(new MemoryStore(records), () => 'unused')
    const restoredResources = new Bindings(m.catalog.bindings), restored = new Installations(restoredHistory, restoredResources)
    restored.bind(compositionLoader(m.catalog, ['model']))
    assert.equal(restored.entries.length, after ? 1 : 0)
    assert.equal(restoredResources.targets.length, after ? 2 : 1)
    await restoredHistory.close()
  }
})

test('one portable composition binds independently to two catalogs and never imports resources or authority', async t => {
  const dir = directory(t), bytes = buildComposition([source()], 'agent'), installations: string[] = []
  for (const [index, name] of ['alpha', 'beta'].entries()) {
    const m = model(() => answer(name), { ...descriptor, connection: name, provider: name, id: name })
    const machine = await compose(join(dir, `${index}.sqlite`), m.catalog.bindings, 1, { load: compositionLoader(m.catalog, [name]) })
    try {
      const root = await machine.install(bytes, [name])
      installations.push(root)
      assert.deepEqual(machine.export(importBundle(bytes).root), bytes)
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
    if (!input.turns.length) return call('build_agent', { sources: [work], entry: 'created' })
    const last = input.turns.at(-1)!, result = last.results[0]!.outcome.content as Record<string, Json>
    const name = last.response.calls[0]!.name
    if (name === 'build_agent') return call('install_agent', { root: result.root! })
    if (name === 'install_agent') return call('start_agent', { root: result.root!, entry: 'created', input: 'Test it.' })
    if (name === 'start_agent' || !result.outcome) return call('inspect_agent', { executionId: result.executionId! })
    return answer('Verified created agent: ' + (result.outcome as { content: string }).content)
  })
  const path = join(directory(t), 'state.sqlite'), clock = new TestClock()
  const options = { load: compositionLoader(m.catalog, ['model', ...developmentNames]),
    tools: (machine: Machine) => developmentTools(machine, ['model'], { calls: 4, steps: 6, concurrency: 1, timeout: 60000 }, clock) }
  const machine = await compose(path, m.catalog.bindings, 1, options)
  const developer = await machine.install(buildComposition([{ path: 'developer.md', content: readFileSync('bundles/development/main.md', 'utf8') }],
    'developer', [], developmentNames), ['model', ...developmentNames])
  const id = await machine.startInstalled(developer, 'developer', 'Create a simple agent and test it.', { ...liveLimits(), calls: 60, steps: 60 })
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
  const start = options.tools(machine).find(binding => binding.id === 'start_agent')!
  assert.ok('tool' in start)
  const startCall = machine.inspect(id).calls.find(call => call.target?.id === 'start_agent')!
  await start.tool.execute({ root: created.root, entry: 'created', input: 'Test it.' }, { id: startCall.id, signal: new AbortController().signal })
  assert.equal(machine.revision, before, 'lost start acknowledgement reuses the same receipt')
  await machine.close()
  const reopened = await compose(path, m.catalog.bindings, 1, options)
  t.after(async () => await reopened.close())
  assert.deepEqual(reopened.inspect(id).outcome, outcome)
  assert.equal(reopened.installations.length, 2)
  const next = await reopened.startInstalled(created.root, 'created', 'Again', liveLimits())
  assert.deepEqual(await reopened.run(next), { status: 'completed', content: 'Created agent result.' })
})

test('data admission and history exchange preserve content without treating a root as executable', async t => {
  const path = join(directory(t), 'state.sqlite'), machine = await compose(path, [], 1)
  const memory = new Memory(), leaf = memory.put({ raw: 'AP+A', mediaType: 'application/octet-stream' })
  const root = memory.put({ image: reference(leaf) }), bytes = exportBundle(memory, root)
  assert.equal(await machine.admit(bytes), root)
  assert.equal(await machine.admit(bytes), root)
  assert.deepEqual(machine.installations, [])
  const snapshot = machine.export()
  await machine.close()
  const restored = await compose(join(directory(t), 'restored.sqlite'), [], 1, { bundle: snapshot })
  t.after(async () => await restored.close())
  assert.deepEqual(restored.export(root), bytes)
  assert.equal(restored.value(leaf) && address(restored.value(leaf)), leaf)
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
