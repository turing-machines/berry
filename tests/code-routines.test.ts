import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JavaScript } from '../adapters/code/javascript.ts'
import { compose } from '../composition/compose.ts'
import { ModelCatalog, type ClassificationConnection, type GenerationConnection } from '../machine/models/catalog.ts'
import type { ClassificationInput } from '../machine/models/classification.ts'
import type { GenerationInput } from '../machine/models/generation.ts'
import type { CodeRuntime } from '../routines/code.ts'
import { immutable, type Json } from '../machine/memory/value.ts'
import { buildComposition } from '../routines/build.ts'
import { compositionLoader } from '../routines/load.ts'
import { parseSource } from '../routines/parse.ts'

const javascript = new JavaScript()
after(() => javascript.close())

const sources = ['main', 'generator', 'classify', 'prepare_revision'].map(name => ({ path: `${name}.md`,
  content: readFileSync(new URL(`../bundles/revision/${name}.md`, import.meta.url), 'utf8') }))
const budget = () => ({ calls: 12, steps: 24, concurrency: 2, deadline: Date.now() + 20000 })
function directory(t: TestContext): string {
  const path = mkdtempSync(join(tmpdir(), 'berry-code-routines-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

function catalog(choice: 'ready' | 'revise') {
  const requests: { operation: string; input: Json }[] = []
  const common = { version: 'fixture-v1', provider: 'fixture', input_modalities: ['text'], interaction: 'request' as const,
    context_length: 4096, pricing: null, source: 'Controlled code routine witness', observed_at: '2026-09-26' }
  const definition = { name: 'model', description: 'Controlled model', input: { type: 'object' as const }, output: { type: 'object' as const } }
  const generator: GenerationConnection = { descriptor: { ...common, connection: 'generate', id: 'generate', operation: 'generation',
    output_modalities: ['text'], tools: true, structured_output: true, max_output_tokens: 512,
    settings: { type: 'object', properties: { max_output_tokens: { type: 'integer' } }, required: ['max_output_tokens'], additionalProperties: false },
    defaults: { max_output_tokens: 512 } }, generation: {
    definition, prepare: input => immutable(input),
    async execute(args) {
      const input = args as GenerationInput
      requests.push({ operation: 'generation', input: input.input! })
      const value = input.input as { draft?: string; instruction: string }
      return { isError: false, content: { status: 'completed', text: value.draft ? value.instruction : 'First draft.',
        calls: [], continuation: null, usage: {}, metadata: {} } }
    },
  } }
  const classifier: ClassificationConnection = { descriptor: { ...common, connection: 'judge', id: 'judge', operation: 'classification',
    output_modalities: ['decisions'], settings: { type: 'object', properties: {}, additionalProperties: false }, defaults: {} }, classification: {
    definition, prepare: input => immutable(input),
    async execute(args) {
      const input = args as ClassificationInput
      requests.push({ operation: 'classification', input: (input.state as { input: Json }).input })
      return { isError: false, content: { answers: { quality: { type: 'choice', choice, confidence: 0.9,
        probabilities: { ready: choice === 'ready' ? 0.9 : 0.1, revise: choice === 'revise' ? 0.9 : 0.1 } } }, usage: {}, metadata: {} } }
    },
  } }
  return { catalog: new ModelCatalog([generator, classifier]), requests }
}

test('body code composes generation, classification, a reusable JS routine and generation with typed values', async t => {
  for (const choice of ['ready', 'revise'] as const) {
    const m = catalog(choice), grants = ['generate', 'judge']
    const machine = await compose(join(directory(t), 'state.sqlite'), m.catalog.bindings, 2,
      { load: compositionLoader(m.catalog, grants, javascript) })
    try {
      const root = await machine.install(buildComposition(sources, 'revise', ['prepare_revision']), grants)
      assert.equal(m.requests.length, 0)
      const id = await machine.startInstalled(root, 'revise', 'Explain weekly menu planning.', budget())
      const instruction = choice === 'revise' ? 'Fix omissions and inconsistencies; fulfill the original request.'
        : 'Polish wording while preserving the facts and meaning.'
      assert.deepEqual(await machine.run(id), { status: 'completed', content: instruction })
      assert.deepEqual(machine.inspect(id).calls.map(call => call.target!.definition.name), ['generator', 'classify', 'prepare_revision', 'generator'])
      assert.deepEqual(m.requests, [
        { operation: 'generation', input: { request: 'Explain weekly menu planning.', instruction: 'Prepare the first draft.' } },
        { operation: 'classification', input: { request: 'Explain weekly menu planning.', draft: 'First draft.' } },
        { operation: 'generation', input: { request: 'Explain weekly menu planning.', draft: 'First draft.', instruction } },
      ])
      const child = machine.executions.find(execution => execution.rootId === id && execution.target.definition.name === 'prepare_revision')!
      const argument = { request: 'Another request.', draft: 'Another draft.', quality: { choice } }
      const standalone = await machine.startInstalled(root, 'prepare_revision', argument, budget())
      assert.equal(machine.inspect(standalone).target.id, child.target.id)
      assert.equal(machine.inspect(standalone).parentCallId, null)
      assert.deepEqual(await machine.run(standalone), { status: 'completed', content: {
        request: argument.request, draft: argument.draft, instruction,
      } })
      assert.equal(m.requests.length, 3, 'starting the code export does not invoke a model')
    } finally { await machine.close() }
  }
})

test('code input is checked before computation and an invalid output cannot become a successful result', async t => {
  let computations = 0
  const runtime: CodeRuntime = { version: javascript.version, compile(source) {
    const step = javascript.compile(source)
    return input => { computations++; return step(input) }
  } }
  const machine = await compose(join(directory(t), 'state.sqlite'), [], 1,
    { load: compositionLoader(new ModelCatalog([]), [], runtime) })
  try {
    const source = sources.find(source => source.path === 'prepare_revision.md')!
    const root = await machine.install(buildComposition([source], 'prepare_revision'), [])
    assert.equal(computations, 0, 'build and installation never execute the body')
    for (const input of ['text', { request: 'Request', draft: 'Draft', quality: { choice: 'unknown' } },
      { request: 'Request', draft: 1, quality: { choice: 'ready' } }, { request: 'Request', draft: 'Draft' }]) {
      await assert.rejects(machine.startInstalled(root, 'prepare_revision', input, budget()))
    }
    assert.equal(computations, 0)
    const invalid = { ...source, content: source.content.replace(
      'content: { request: input.request, draft: input.draft, instruction }', 'content: instruction') }
    const broken = await machine.install(buildComposition([invalid], 'prepare_revision'), [])
    const id = await machine.startInstalled(broken, 'prepare_revision', { request: 'Request', draft: 'Draft', quality: { choice: 'ready' } }, budget())
    assert.equal((await machine.run(id)).status, 'failed')
    assert.equal(computations, 1)
  } finally { await machine.close() }
})

test('body language is explicit; code is retained literally and cannot silently become model instructions', () => {
  const original = sources.find(source => source.path === 'prepare_revision.md')!.content
  const literal = original.replace('export function step', 'const text = "[[guide]] {{guide}}"\nexport function step')
  const parsed = parseSource(literal)
  assert.ok('code' in parsed)
  assert.match(parsed.code, /\[\[guide\]\] \{\{guide\}\}/)
  assert.doesNotThrow(() => buildComposition([{ path: 'code.md', content: literal }], 'prepare_revision'))
  for (const invalid of [original.replace('language: javascript', 'language: python'),
    original.replace('language: javascript', 'language: javascript\nmodel: {select: {operation: generation}}'),
    original.replace('export function step', 'export async function step')]) {
    assert.throws(() => parseSource(invalid))
  }
})
