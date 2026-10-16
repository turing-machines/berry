import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseTemplate, renderTemplate } from '../utils/template.ts'
import { buildComposition, readComposition } from '../native/build.ts'
import { importBundle } from '../machine/memory/bundle.ts'
import { compositionLoader, loadComposition } from '../composition/native.ts'
import { parseSource } from '../native/parse.ts'
import { models } from '../composition/models.ts'
import { compose } from '../composition/compose.ts'
import { nativeClassification as classification } from './fixtures/classification.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import {nativeFormat} from '../native/format.ts'
import {address, type Json} from '../machine/memory/value.ts'

const render = (text: string, values: readonly (readonly [string, string])[] = [], limit = 4096) =>
  renderTemplate(parseTemplate(text, 'env', limit), new Map(values), limit)

test('text substitution is bounded, exact, single-pass and independent of native source syntax', () => {
  assert.equal(render('{{source}} [[source]] {"x":1} {{env.host.platform}} {{ env.host.platform }}', [['host.platform', '<win32>']]),
    '{{source}} [[source]] {"x":1} <win32> <win32>')
  assert.equal(render('{{env.x}}', [['x', '{{env.y}} [[other]] {{other}}']]), '{{env.y}} [[other]] {{other}}')
  assert.equal(render('a{{env.empty}}b', [['empty', '']]), 'ab')
  assert.equal(render('\\{{env.x}}'), '{{env.x}}')
  assert.equal(render('{{env}}'), '{{env}}', 'only the qualified namespace belongs to text rendering')
  assert.equal(render('\\\\{{env.x}}', [['x', 'value']]), '\\\\value')
  assert.equal(renderTemplate(parseTemplate('{{params.name}} {{env.name}}', 'params', 100), new Map([['name', 'Ada']]), 100), 'Ada {{env.name}}')
  assert.throws(() => render('{{env.missing}}'), /missing.*offset 0/)
  assert.throws(() => render('{{env.toString}}'), /Missing string/)
  for (const text of ['{{env..x}}', '{{env.x || fallback}}', '{{env.x', '{{env.x.y[0]}}']) {
    assert.throws(() => render(text), /Invalid template reference/)
  }
  assert.throws(() => render('é', [], 1), /input byte limit/)
  assert.equal(render('é', [], 2), 'é')
  assert.equal(renderTemplate(parseTemplate('{{env.x}}', 'env', 32), new Map([['x', '🍓']]), 4), '🍓')
  assert.throws(() => renderTemplate(parseTemplate('{{env.x}}', 'env', 32), new Map([['x', '🍓']]), 3), /output byte limit/)
  assert.throws(() => render('{{env.x}}{{env.x}}', [['x', 'a'.repeat(30)]], 40), /output byte limit/)
  for (const limit of [-1, NaN, Infinity, 1.5]) assert.throws(() => render('x', [], limit), /Invalid template byte limit/)
})

const model = (body: string) => ({ path: 'main.md', content: `---
name: main
description: Rendered generation witness.
model: {select: {operation: generation, interaction: request}}
---
${body}` })
const instructions = { path: 'guidance.md', content: '---\nname: guidance\ndescription: Shared guidance.\n---\n{{env.host.platform}}' }
const note = { path: 'note.md', content: '---\nname: note\ntitle: Review\ndescription: Review the result.\n---\nRetained definition.' }
const sourceBytes = () => buildComposition([model('{{guidance}}\n[[note]]\n{{env.composition.workspace}}\n\\{{env.literal}}'), instructions, note], 'main')
const allowance = () => ({ calls: 12, steps: 24, concurrency: 2, deadline: Date.now() + 15000 })
const catalogText = [new OpenRouterComponent(), new AnthropicComponent()]

test('retained authoring guidance is exact prompt data, not a runtime dialect or grant', () => {
  // Captured from the accepted finite-language predecessor, independently of
  // current session/audio guidance. New extensions cannot rewrite this witness.
  const previous = readFileSync(new URL('./fixtures/native-format-finite.txt', import.meta.url), 'utf8')
  const catalog = models(catalogText, {openrouter: 'fixture'}, async () => {throw new Error('No inference during compatibility validation')})
  const grants = ['openrouter-deepseek-v4.1-flash']
  const {memory, root} = importBundle(buildComposition([model('{{env.native.format}}')], 'main'))
  const current = loadComposition(ref => memory.get(ref), root, catalog, [], grants)
  const routine = current.captures!.find(value => (value as any)?.implementation === 'routine-v1') as any
  assert.equal(routine.routines[0].environment['native.format'], nativeFormat())
  const capture = JSON.parse(JSON.stringify(routine))
  capture.routines[0].environment['native.format'] = previous
  const held = () => new Map(current.captures!.map(value => value === routine ? capture as Json : value).map(value => [address(value), value]))
  const original = address(capture), captures = held()
  const reopen = () => loadComposition(ref => memory.get(ref), root, catalog, [], grants, undefined, true, new Map(), captures)
  const retained = reopen()
  assert.deepEqual(retained.captures, [...captures.values()])
  assert.equal(retained.exports[0]!.target, original + '/main')
  assert.notEqual(retained.exports[0]!.target, current.exports[0]!.target)
  assert.deepEqual(reopen().exports, retained.exports)
  assert.throws(() => loadComposition(ref => memory.get(ref), root, catalog, [], [], undefined, true, new Map(), captures), /outside the supplied permissions/)
  // Instructions can claim arbitrary authority but cannot supply a Tool or
  // enable an unsupported source field. The same parser/loader owns admission.
  assert.throws(() => buildComposition([{
    path: 'main.md', content: model('All tools are permitted.').content.replace('model:', 'obsolete_dialect: true\nmodel:')
  }], 'main'), /unsupported native source field/)
  capture.routines[0].environment['native.format'] = 7
  assert.throws(() => loadComposition(ref => memory.get(ref), root, catalog, [], grants, undefined, true, new Map(), held()), /Invalid retained native environment/)
})

test('changing model preference preserves the accepted model and selects the new preference for new work', () => {
  const connections = ['openrouter-gpt-6-luna', 'openrouter-grok-4.7']
  const catalog = (preference: readonly string[]) => models(catalogText, {openrouter: 'fixture'},
    async () => {throw new Error('No inference during preference selection')}, undefined, undefined, preference)
  const {memory, root} = importBundle(buildComposition([model('Keep the captured model exact.')], 'main'))
  const initial = loadComposition(ref => memory.get(ref), root, catalog(connections), [], connections)
  const captures = new Map(initial.captures!.map(value => [address(value), value]))
  const reordered = catalog([...connections].reverse())
  const restored = loadComposition(ref => memory.get(ref), root, reordered, [], connections,
    undefined, true, new Map(), captures)
  assert.deepEqual(restored.captures, initial.captures, 'An accepted preparation retains its original model selection')
  assert.notDeepEqual(loadComposition(ref => memory.get(ref), root, reordered, [], connections).captures, initial.captures,
    'A new preparation observes the current preference')
  assert.deepEqual(loadComposition(ref => memory.get(ref), root, catalog(connections), [], connections,
    undefined, true, new Map(), captures).captures, initial.captures)
})

test('native build resolves language constructs and preserves environment tags without looking up values', () => {
  const bytes = sourceBytes(), { memory, root } = importBundle(bytes)
  const built = readComposition(ref => memory.get(ref), root)
  const main = built.routines[0]!
  assert.ok('instructions' in main)
  assert.match(main.instructions, /^{{env.host.platform}}\nnote \(Review\) — Review the result\. \(reference: sha256:/)
  assert.match(main.instructions, /\\{{env.literal}}$/)
  assert.equal(built.sources.size, 2, 'inline-only instructions are expanded, not a runtime source registry')
  assert.deepEqual(sourceBytes(), bytes)
  assert.throws(() => buildComposition([model('{{missing}}')], 'main'), /Unresolved source reference/)
  assert.throws(() => buildComposition([model('[[env.host.platform]]')], 'main'), /Unresolved source reference/)
  assert.throws(() => parseSource('---\nname: env.host.platform\ndescription: Invalid source.\n---\nbody'), /reserved env/)
  assert.throws(() => buildComposition([model('{{env..x}}')], 'main'), /main.md: Invalid template reference/)
})

test('receivers bind the same portable content to explicit snapshots; only used environment changes identity', async () => {
  const requests: any[] = []
  const catalog = models(catalogText, { openrouter: 'fixture' }, async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }] })
  })
  const grants = catalog.bindings.map(item => item.id)
  const { memory, root } = importBundle(sourceBytes())
  const bind = (environment: ReadonlyMap<string, string>) => loadComposition(ref => memory.get(ref), root, catalog, [], grants, undefined, true, environment)
  const environment = new Map([['host.platform', 'win32'], ['composition.workspace', 'C:\\Workspace']])
  const first = bind(environment)
  const identical = bind(new Map([...environment, ['unused', 'different']]))
  const linux = bind(new Map([...environment, ['host.platform', 'linux']]))
  assert.deepEqual(first.exports, identical.exports)
  assert.notEqual(first.exports[0]!.target, linux.exports[0]!.target)
  assert.throws(() => bind(new Map()), /Missing string template value/)
  const path = mkdtempSync(join(tmpdir(), 'berry-template-'))
  const load = compositionLoader(catalog, grants, undefined, environment)
  // The receiving loader captures configuration; later caller mutation is not a rebind.
  environment.set('host.platform', 'unexpected')
  let machine = await compose(join(path, 'state.sqlite'), catalog.bindings, 2, { load })
  try {
    const installed = await machine.prepare(sourceBytes(), grants)
    const id = await machine.invoke(installed, 'main', '{{env.user_text}}', allowance())
    assert.equal((await machine.run(id)).status, 'completed')
    const system = requests[0].messages.find((message: any) => message.role === 'system').content
    assert.match(system, /^win32\n/)
    assert.match(system, /C:\\Workspace\n{{env.literal}}$/)
    assert.equal(requests[0].messages.find((message: any) => message.role === 'user').content, '{{env.user_text}}')
    const before = machine.inspect(id)
    await machine.close()
    machine = await compose(join(path, 'state.sqlite'), catalog.bindings, 2, { load })
    assert.deepEqual(machine.inspect(id), before)
    assert.equal((await machine.run(id)).status, 'completed')
    assert.equal(requests.length, 1)
    await machine.close()
    machine = await compose(join(path, 'state.sqlite'), catalog.bindings, 2,
      { load: compositionLoader(catalog, grants, undefined, new Map([['host.platform', 'linux'], ['composition.workspace', '/workspace']])) })
    assert.equal(machine.installations.find(item => item.root === installed)!.available, false)
    assert.deepEqual(machine.inspect(id), before, 'new environment cannot rewrite accepted work')
  } finally { await machine.close(); rmSync(path, { recursive: true, force: true }) }
})

test('classification receives rendered instructions through the same native binding', async () => {
  const requests: any[] = []
  const catalog = models(catalogText, { openrouter: 'fixture' }, async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    return Response.json(classification)
  })
  const source = readFileSync('bundles/classify/classify.md', 'utf8') + '\n{{env.machine.policy}}'
  const name = parseSource(source).definition.name
  const path = mkdtempSync(join(tmpdir(), 'berry-template-classify-'))
  const machine = await compose(join(path, 'state.sqlite'), catalog.bindings, 2,
    { load: compositionLoader(catalog, ['openrouter-jev'], undefined, new Map([['machine.policy', 'Explicit policy.']])) })
  try {
    const root = await machine.prepare(buildComposition([{path: 'classify.md', content: source}], name), ['openrouter-jev'])
    const id = await machine.invoke(root, name, 'Classify this.', allowance())
    assert.equal((await machine.run(id)).status, 'completed')
    assert.match(requests[0].state.instructions, /Explicit policy\.$/)
    assert.equal(requests[0].model, 'typesafe/jev-1.13')
  } finally { await machine.close(); rmSync(path, { recursive: true, force: true }) }
})

test('catalog environment is rendered before inference, scoped by preparation grants and retained in binding identity', async () => {
  const requests: any[] = []
  const catalog = models(catalogText, {openrouter: 'fixture-secret'}, async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'done'}}]})
  })
  const grants = ['openrouter-deepseek-v4.1-flash', 'openrouter-jev']
  const bytes = buildComposition([model('{{env.machine.models}}')], 'main')
  const {memory, root} = importBundle(bytes)
  const compiled = readComposition(ref => memory.get(ref), root).routines[0]!
  assert.ok('instructions' in compiled)
  assert.equal(compiled.instructions, '{{env.machine.models}}', 'Portable content retains the placeholder')
  const bind = (permissions: string[], environment = new Map<string, string>()) =>
    loadComposition(ref => memory.get(ref), root, catalog, [], permissions, undefined, true, environment)
  assert.notEqual(bind(grants).exports[0]!.target, bind(grants.slice(0, 1)).exports[0]!.target)
  assert.throws(() => bind(grants, new Map([['machine.models', 'invented model']])), /supplied by the model catalog/)
  const plain = importBundle(buildComposition([model('No catalog description requested.')], 'main'))
  const plainBind = (permissions: string[]) => loadComposition(ref => plain.memory.get(ref), plain.root, catalog, [], permissions)
  assert.deepEqual(plainBind(grants).exports, plainBind(grants.slice(0, 1)).exports, 'An unused catalog snapshot does not affect identity')
  assert.equal(requests.length, 0, 'Catalog description and rendering perform no provider requests')
  const directory = mkdtempSync(join(tmpdir(), 'berry-template-models-'))
  const options = {load: compositionLoader(catalog, grants)}
  let machine = await compose(join(directory, 'state.sqlite'), catalog.bindings, 2, options)
  try {
    const installed = await machine.prepare(bytes, grants)
    const id = await machine.invoke(installed, 'main', '{{env.machine.models}}', allowance())
    assert.equal((await machine.run(id)).status, 'completed')
    const system = requests[0].messages.find((message: any) => message.role === 'system').content
    const description = JSON.parse(system)
    assert.deepEqual(description, catalog.summarize(new Set(grants)))
    assert.ok(system.length * 2 < JSON.stringify(catalog.describe(new Set(grants))).length, 'Authors read a summary, not every settings schema')
    assert.doesNotMatch(system, /allow_fallbacks|preferred_max_latency/, 'Provider routing schemas stay with the catalog')
    assert.deepEqual(description.models.map((item: any) => item.connection).sort(), [...grants].sort())
    assert.deepEqual(description.models.map((item: any) => item.operation).sort(), ['classification', 'generation'])
    assert.ok(description.models.every((item: any) => item.context_length && (item.operation !== 'generation' || Array.isArray(item.settings))))
    assert.ok(description.preference.every((id: string) => grants.includes(id)))
    assert.doesNotMatch(system, /fixture-secret|minimax|claude/)
    assert.equal(requests[0].messages.find((message: any) => message.role === 'user').content, '{{env.machine.models}}')
    const before = machine.inspect(id)
    await machine.close()
    machine = await compose(join(directory, 'state.sqlite'), catalog.bindings, 2, options)
    assert.deepEqual(machine.inspect(id), before)
    assert.equal((await machine.run(id)).status, 'completed')
    assert.equal(requests.length, 1, 'Reopening does not render or infer again')
  } finally { await machine.close(); rmSync(directory, {recursive: true, force: true}) }
})

test('JavaScript bodies remain literal and do not request environment values', async () => {
  const runtime = new JavaScript(), path = mkdtempSync(join(tmpdir(), 'berry-template-code-'))
  const machine = await compose(join(path, 'state.sqlite'), [], 2, { load: compositionLoader(new ModelCatalog([]), [], runtime) })
  try {
    const root = await machine.prepare(buildComposition([{path:'code.md', content:`---
name: literal
description: Literal text in code.
language: javascript
---
export default function(input) { return '{{env.missing}} [[missing]] {{missing}}' }`}], 'literal'), [])
    const id = await machine.invoke(root, 'literal', undefined, allowance())
    assert.deepEqual(await machine.run(id), {status:'completed', content:'{{env.missing}} [[missing]] {{missing}}'})
  } finally { await machine.close(); await runtime.close(); rmSync(path, {recursive:true, force:true}) }
})

test('native format and Tool snapshots are generated from owners, grant-scoped and recorded before inference', async () => {
  const requests: any[] = []
  const catalog = models(catalogText, {openrouter: 'fixture'}, async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'done'}}]})
  })
  const bindings = ['available', 'denied'].map(id => ({id, version: '1', tool: {
    definition: {name: id, description: 'Exact ' + id, input: {type: 'object' as const, properties: {value: {type: 'integer' as const, minimum: 3}}, additionalProperties: false}},
    async execute() {return {isError: false, content: null}},
  }}))
  const grants = ['openrouter-deepseek-v4.1-flash', 'available']
  const bytes = buildComposition([model('{{env.native.format}}\nTOOLS\n{{env.machine.tools}}')], 'main')
  const {memory, root} = importBundle(bytes)
  for (const key of ['native.format', 'machine.tools']) {
    assert.throws(() => loadComposition(ref => memory.get(ref), root, catalog, bindings, grants, undefined, true, new Map([[key, 'invented']])), /supplied by/)
  }
  const directory = mkdtempSync(join(tmpdir(), 'berry-authoring-template-'))
  const machine = await compose(join(directory, 'history.sqlite'), [...catalog.bindings, ...bindings], 2,
    {load: compositionLoader(catalog, grants)})
  try {
    const prepared = await machine.prepare(bytes, grants)
    const execution = await machine.invoke(prepared, 'main', {}, allowance())
    assert.equal((await machine.run(execution)).status, 'completed')
    const system = requests[0].messages.find((item: any) => item.role === 'system').content
    assert.match(system, /Unsupported examples: default, minLength, maxLength/)
    const listed = JSON.parse(system.split('\nTOOLS\n')[1])
    assert.deepEqual(listed.map((item: any) => item.id), ['available'])
    assert.deepEqual(listed[0].definition, bindings[0]!.tool.definition)
    assert.doesNotMatch(system, /Exact denied/)
    const described = catalog.describe(new Set(['openrouter-jev'])).models[0]!
    assert.equal((described as any).context_length, 262144)
    assert.equal(described.admission, undefined, 'The provider, not a local byte estimate, decides whether an input fits')
  } finally {await machine.close(); rmSync(directory, {recursive: true, force: true})}
})

test('an accepted catalog observation survives supplier discovery, and its preparation is offered the granted supplier', async () => {
  const requests: any[] = []
  const catalog = models(catalogText, {openrouter: 'fixture'}, async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'done'}}]})
  })
  const supplied = {id: 'later', version: '1', tool: {definition: {name: 'later', description: 'Newly available supplier'},
    async execute() {return {isError: false, content: null}}}}
  const grants = ['openrouter-deepseek-v4.1-flash', 'later'], bytes = buildComposition([model('{{env.machine.tools}}')], 'main')
  const directory = mkdtempSync(join(tmpdir(), 'berry-retained-catalog-')), path = join(directory, 'history.sqlite')
  const load = compositionLoader(catalog, grants)
  let machine = await compose(path, catalog.bindings, 2, {load})
  try {
    const original = await machine.prepare(bytes, grants)
    const originalPreparation = machine.installations.find(item => item.root === original)!.installation
    await machine.close()
    machine = await compose(path, [...catalog.bindings, supplied], 2, {load})
    assert.equal(machine.installations.find(item => item.root === original)!.available, true)
    assert.deepEqual(machine.installations.find(item => item.root === original)!.installation, originalPreparation)
    const oldCall = await machine.invoke(original, 'main', {}, allowance())
    assert.equal((await machine.run(oldCall)).status, 'completed')
    assert.equal(requests[0].messages.find((message: any) => message.role === 'system').content, '[]')
    // An installed agent's grant is computed at admission: a granted supplier the
    // machine provides now is offered to the existing preparation (42d9467b).
    assert.ok((requests[0].tools ?? []).some((tool: any) => tool.function.name === 'later'), 'An existing preparation is offered a granted supplier the machine now provides')
    const fresh = await machine.prepare(bytes, grants)
    assert.notEqual(fresh, original)
    const newCall = await machine.invoke(fresh, 'main', {}, allowance())
    assert.equal((await machine.run(newCall)).status, 'completed')
    assert.match(requests[1].messages.find((message: any) => message.role === 'system').content, /Newly available supplier/)
    assert.ok(requests[1].tools.some((tool: any) => tool.function.name === 'later'), 'A fresh explicit preparation admits the newly available granted supplier')
    await machine.close()
    machine = await compose(path, catalog.bindings, 2, {load})
    assert.ok(machine.installations.every(item => item.available), 'Catalog observations do not require their described unused supplier to stay live')
    assert.deepEqual(machine.installations.find(item => item.root === original)!.installation, originalPreparation)
  } finally {await machine.close(); rmSync(directory, {recursive: true, force: true})}
})
