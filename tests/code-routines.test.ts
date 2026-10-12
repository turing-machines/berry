import type {ClassificationResource, GenerationResource} from '../machine/models/resource.ts'
import {ControlledGeneration, ControlledClassification} from './fixtures/model-resource.ts'
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JavaScript } from '../adapters/code/javascript.ts'
import { compose } from '../composition/compose.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type { ClassificationInput } from '../machine/models/classification.ts'
import type { GenerationInput } from '../machine/models/generation.ts'
import type { CodeRuntime } from '../machine/code.ts'
import { immutable, type Json } from '../machine/memory/value.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import { parseSource } from '../native/parse.ts'
import { tool } from './helpers.ts'

const javascript = new JavaScript()
after(() => javascript.close())

test('code admission identifies wrappers without repairing authored code or confusing literal fences with wrappers', () => {
  const header = '---\nname: code\ndescription: Code\nlanguage: javascript\n---\n'
  const body = 'export default function(input) { return "```js" }'
  assert.equal((parseSource(header + body) as {code: string}).code.trim(), body)
  for (const marker of ['```js', '```javascript', '~~~javascript']) {
    assert.throws(() => parseSource(header + marker + '\n' + body + '\n' + marker.slice(0,3)), /Remove the opening and closing fence lines/)
  }
  assert.doesNotThrow(() => parseSource(header + body.replace('export default function', 'export default async function')))
})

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
  const generator: GenerationResource = new ControlledGeneration({ ...common, connection: 'generate', id: 'generate', operation: 'generation',
    output_modalities: ['text'], tools: true, structured_output: true, max_output_tokens: 512,
    settings: { type: 'object', properties: { max_output_tokens: { type: 'integer' } }, required: ['max_output_tokens'], additionalProperties: false },
    defaults: { max_output_tokens: 512 } }, {
    definition, prepare: input => immutable(input),
    async execute(args) {
      const input = args as GenerationInput
      requests.push({ operation: 'generation', input: input.input! })
      const value = input.input as { draft?: string; instruction: string }
      return { isError: false, content: { status: 'completed', text: value.draft ? value.instruction : 'First draft.',
        calls: [], continuation: null, usage: {}, metadata: {} } }
    },
  }, {identity: 'controlled-model'})
  const classifier: ClassificationResource = new ControlledClassification({ ...common, connection: 'judge', id: 'judge', operation: 'classification',
    output_modalities: ['decisions'], settings: { type: 'object', properties: {}, additionalProperties: false }, defaults: {} }, {
    definition, prepare: input => immutable(input),
    async execute(args) {
      const input = args as ClassificationInput
      requests.push({ operation: 'classification', input: (input.state as { input: Json }).input })
      return { isError: false, content: { answers: { quality: { type: 'choice', choice, confidence: 0.9,
        probabilities: { ready: choice === 'ready' ? 0.9 : 0.1, revise: choice === 'revise' ? 0.9 : 0.1 } } }, usage: {}, metadata: {} } }
    },
  }, {identity: 'controlled-model'})
  return { catalog: new ModelCatalog([generator, classifier]), requests }
}

test('body code composes generation, classification, a reusable JS routine and generation with typed values', async t => {
  for (const choice of ['ready', 'revise'] as const) {
    const m = catalog(choice), grants = ['generate', 'judge']
    const machine = await compose(join(directory(t), 'state.sqlite'), m.catalog.bindings, 2,
      { load: compositionLoader(m.catalog, grants, javascript) })
    try {
      const root = await machine.prepare(buildComposition(sources, 'revise', ['prepare_revision']), grants)
      assert.equal(m.requests.length, 0)
      const id = await machine.invoke(root, 'revise', 'Explain weekly menu planning.', budget())
      const instruction = choice === 'revise' ? 'Fix omissions and inconsistencies identified by comparing the draft with every explicit part of the original request. Preserve correct facts and required output format. Supply missing requested content, remove contradictions, and state uncertainty where evidence is absent. Return the revised answer itself without inventing actions or facts.'
        : 'The draft was classified ready against the supplied request. Improve clarity and wording only where useful, preserving its facts, meaning, required format and complete coverage. Do not add unsupported claims, new requirements or a discussion of this review. Return the answer itself.'
      assert.deepEqual(await machine.run(id), { status: 'completed', content: instruction })
      assert.deepEqual(machine.inspect(id).calls.map(call => call.target!.definition.name), ['generator', 'classify', 'prepare_revision', 'generator'])
      assert.deepEqual(m.requests, [
        { operation: 'generation', input: { request: 'Explain weekly menu planning.', instruction: 'Prepare a complete first draft answering the original request and its explicit constraints. Use supplied facts, keep unknowns explicit, and return the requested answer rather than a plan to answer later.' } },
        { operation: 'classification', input: { request: 'Explain weekly menu planning.', draft: 'First draft.' } },
        { operation: 'generation', input: { request: 'Explain weekly menu planning.', draft: 'First draft.', instruction } },
      ])
      const child = machine.executions.find(execution => execution.rootId === id && execution.target.definition.name === 'prepare_revision')!
      const argument = { request: 'Another request.', draft: 'Another draft.', quality: choice }
      const standalone = await machine.invoke(root, 'prepare_revision', argument, budget())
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
  const runtime: CodeRuntime = { version: javascript.version, compile(source, options) {
    const step = javascript.compile(source, options)
    return input => { computations++; return step(input) }
  } }
  const machine = await compose(join(directory(t), 'state.sqlite'), [], 1,
    { load: compositionLoader(new ModelCatalog([]), [], runtime) })
  try {
    const source = sources.find(source => source.path === 'prepare_revision.md')!
    const root = await machine.prepare(buildComposition([source], 'prepare_revision'), [])
    assert.equal(computations, 0, 'build and installation never execute the body')
    for (const input of ['text', { request: 'Request', draft: 'Draft', quality: 'unknown' },
      { request: 'Request', draft: 1, quality: 'ready' }, { request: 'Request', draft: 'Draft' }]) {
      await assert.rejects(machine.invoke(root, 'prepare_revision', input, budget()))
    }
    assert.equal(computations, 0)
    const invalid = { ...source, content: source.content.replace(
      'return { request: input.request, draft: input.draft, instruction }', 'return instruction') }
    const broken = await machine.prepare(buildComposition([invalid], 'prepare_revision'), [])
    const id = await machine.invoke(broken, 'prepare_revision', { request: 'Request', draft: 'Draft', quality: 'ready' }, budget())
    assert.equal((await machine.run(id)).status, 'failed')
    assert.equal(computations, 1)
  } finally { await machine.close() }
})

test('body language is explicit; code is retained literally and cannot silently become model instructions', () => {
  const original = sources.find(source => source.path === 'prepare_revision.md')!.content
  const literal = original.replace('export default function', 'const text = "[[guide]] {{guide}}"\nexport default function')
  const parsed = parseSource(literal)
  assert.ok('code' in parsed)
  assert.match(parsed.code, /\[\[guide\]\] \{\{guide\}\}/)
  assert.doesNotThrow(() => buildComposition([{ path: 'code.md', content: literal }], 'prepare_revision'))
  for (const invalid of [original.replace('language: javascript', 'language: python'),
    original.replace('language: javascript', 'language: javascript\nmodel: {select: {operation: generation}}'),
    original.replace('export default function', 'export function missing')]) {
    assert.throws(() => parseSource(invalid))
  }
})

test('developer fan-in example joins incremental results in request order, including a failed branch', async t => {
  const guide = readFileSync(new URL('../bundles/authoring/guides/native_authoring.md', import.meta.url), 'utf8')
  const body = [...guide.matchAll(/```javascript\n([\s\S]*?)\n```/g)].map(match => match[1]!).find(body => body.includes('Promise.all'))!
  assert.ok(body)
  for (const first of ['impact', 'action']) for (const failed of [false, true]) {
    const release = Promise.withResolvers<void>(), observed = Promise.withResolvers<void>()
    const partial: number[] = []
    const runtime: CodeRuntime = { version: javascript.version, compile(source, options) {
      const step = javascript.compile(source, options)
      return async input => {
        const result = await step(input)
        if (input.results.length && input.calls.some(call => !call.outcome)) {
          partial.push(input.results.length)
          assert.equal(result.result, undefined, 'Must wait even when one branch fails')
          observed.resolve()
        }
        return result
      }
    } }
    const bindings = ['impact', 'action'].map(name => tool(async () => {
      if (name !== first) await release.promise
      return { isError: failed && name === first, content: `${name} result` }
    }, name))
    const machine = await compose(join(directory(t), 'state.sqlite'), bindings, 2,
      { load: compositionLoader(new ModelCatalog([]), ['impact', 'action'], runtime) })
    try {
      const root = await machine.prepare(buildComposition([{ path: 'join.md', content: `---
name: join_results
description: Join two independent branches.
language: javascript
tools: [impact: async, action: async]
output: {type: object}
---
${body}` }], 'join_results', [], ['impact', 'action']), ['impact', 'action'])
      const id = await machine.invoke(root, 'join_results', 'Incident', budget())
      const running = machine.run(id)
      await observed.promise
      release.resolve()
      assert.deepEqual(await running, failed ? { status: 'failed', content: `${first} result` }
        : { status: 'completed', content: { impact: 'impact result', action: 'action result' } })
      assert.deepEqual(partial, [1])
      assert.equal(machine.inspect(id).calls.length, 2, 'No duplicate dispatch while waiting')
    } finally { release.resolve(); await machine.close() }
  }
})

test('guest exceptions and output schema diagnostics survive worker transport and execution recording', async t => {
  const machine = await compose(join(directory(t), 'state.sqlite'), [], 1,
    { load: compositionLoader(new ModelCatalog([]), [], javascript) })
  try {
    for (const [body, diagnostic] of [
      ['export default function(){ const missing = undefined; return missing.outcome }', /JavaScript step failed:.*outcome.*undefined.*routine\.js:1/],
      ['export default function(){ return Math.random() }', /Source:.*Math\.random/],
      ['export default function(){ return {pendingEntry:undefined} }', /Expected a JSON value at \$\["pendingEntry"\]; received undefined/],
      ['export default function(input,tools){ return tools.missing(input) }', /Tool "missing" is not declared.*Available tools: \["load_tool"\]/],
      ['export default function(){ return 42 }', /string/],
      ['export default function(){ throw new Error("x".repeat(10000)) }', /xxx/],
    ] as const) {
      const root = await machine.prepare(buildComposition([{ path: 'broken.md', content: `---
name: broken
description: Diagnostic witness.
language: javascript
output: {type: string}
---
${body}` }], 'broken'), [])
      const id = await machine.invoke(root, 'broken', undefined, budget())
      const outcome = await machine.run(id)
      assert.equal(outcome.status, 'failed')
      assert.match(String(outcome.content), diagnostic)
      assert.ok(String(outcome.content).length < 2200)
      assert.doesNotMatch(String(outcome.content), /node_modules|at step|\/home\//)
      assert.equal(machine.inspect(id).steps, 0, 'Failed proposals do not admit state')
      assert.equal(machine.inspect(id).calls.length, 0, 'Invalid proposals cannot dispatch calls')
    }
  } finally { await machine.close() }
})
