import {modelDefaults} from '../composition/model-defaults.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { JavaScript } from '../adapters/code/javascript.ts'
import { compose } from '../composition/compose.ts'
import { models } from '../composition/models.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import type { Json } from '../machine/memory/value.ts'

const generationModel = new OpenRouterComponent().describe().models.find(model => model.connection === modelDefaults.generation.request)!.id

// Paid and bounded: shared classifier imports and a model/code revision chain.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const javascript = new JavaScript()
try {
  const grants = [modelDefaults.generation.request, modelDefaults.classification]
  let requests = 0
  const send: typeof fetch = async (url, init) => {
    if (++requests > 8) throw new Error('Live import witness exceeded eight provider attempts')
    return fetch(url, init)
  }
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], { openrouter: process.env.OPENROUTER_API_KEY }, send, grants)
  const directory = mkdtempSync(join(tmpdir(), 'berry-imports-live-'))
  const path = join(directory, 'machine.sqlite'), options = { load: compositionLoader(catalog, grants, javascript) }
  const source = (name: string, fields: Record<string, Json>, body: string) => ({ path: `${name}.md`,
    content: `---\n${stringify({ name, description: 'Evaluate the supplied task completion evidence.', ...fields })}---\n${body}` })
  const complete = 'Task: write the report. Evidence: the final report was written, saved, and checked successfully. No requested work remains.'
  const incomplete = 'Task: write the report. Evidence: work has not started. The report does not exist.'
  const library = buildComposition([
    source('classify', { model: { provider: 'openrouter', id: 'typesafe/jev-1.13' }, output: {type:'object', properties:{done:{type:'number',minimum:0,maximum:1,description:'Does the supplied evidence establish that the requested task is completed?'}}, required:['done'],additionalProperties:false} },
    'Judge completion from the supplied evidence only.'),
    source('check', { language: 'javascript', tools: ['classify'] }, `export default async function(input, tools) { const value=await tools.classify(input); return value.done >= 0.8 ? 'DONE' : 'PENDING' }`),
  ], null, ['check'])
  const imports = [{ name: 'judge', bundle: library, export: 'check' }]
  const native = buildComposition([source('assistant', { model: { provider: 'openrouter', id: generationModel, max_output_tokens: 256 }, tools: ['judge'] },
    `Call judge exactly twice in one tool-call batch, passing each case as a text argument in this order:
1. ${complete}
2. ${incomplete}
After receiving both results, reply with their exact strings separated by a comma, without spaces or additional text.`)], 'assistant', [], [], imports)
  const deterministic = buildComposition([source('worker', { language: 'javascript', tools: ['judge'] }, `export default async function(input, tools) { return tools['judge'](input) }`)], 'worker', [], [], imports)
  const revision = buildComposition(['main', 'generator', 'classify', 'prepare_revision'].map(name => ({ path: `${name}.md`,
    content: readFileSync(`bundles/revision/${name}.md`, 'utf8') })), 'revise', ['prepare_revision'])
  const machine = await compose(path, catalog.bindings, 2, options)
  const budget = () => ({ calls: 12, steps: 24, concurrency: 2, deadline: Date.now() + 60000 })
  let snapshot: Uint8Array, receipt: Json
  try {
    const installedLibrary = await machine.prepare(library, grants)
    const first = await machine.prepare(native, grants), second = await machine.prepare(deterministic, grants)
    const revisionRoot = await machine.prepare(revision, grants)
    assert.equal(requests, 0, 'build and installation do not execute code or call models')
    const a = await machine.invoke(first, 'assistant', 'Evaluate both cases.', budget())
    assert.deepEqual(await machine.run(a), { status: 'completed', content: 'DONE,PENDING' })
    const b = await machine.invoke(second, 'worker', complete, budget())
    assert.deepEqual(await machine.run(b), { status: 'completed', content: 'DONE' })
    const c = await machine.invoke(revisionRoot, 'revise', 'Give two practical tips for planning a weekly menu.', budget())
    const revised = await machine.run(c)
    assert.equal(revised.status, 'completed')
    assert.ok(typeof revised.content === 'string' && revised.content.trim().length > 0)
    assert.deepEqual(machine.inspect(c).calls.map(call => call.target!.definition.name), ['generator', 'classify', 'prepare_revision', 'generator'])
    const preparation = (await machine.details(c)).calls[2]!
    const argument = (await machine.value(preparation.args!))
    const standalone = await machine.invoke(revisionRoot, 'prepare_revision', argument, budget())
    assert.deepEqual(await machine.run(standalone), preparation.outcome)
    const target = machine.installations.find(item => item.root === installedLibrary)!.installation.exports[0]!.target
    assert.equal(machine.inspect(a).calls.filter(call => call.target?.id === target).length, 2)
    assert.equal(machine.inspect(b).calls[0]!.target!.id, target)
    const batch = machine.inspect(a).calls.filter(call => call.target?.id === target)
    assert.equal(batch[0]!.id.slice(0, batch[0]!.id.lastIndexOf('/')), batch[1]!.id.slice(0, batch[1]!.id.lastIndexOf('/')))
    snapshot = (await machine.export())
    receipt = { installedLibrary, first, second, revisionRoot, requests, executions: [a, b, c, standalone],
      results: ['DONE,PENDING', 'DONE', revised.content], codeInput: argument, codeOutput: preparation.outcome!.content }
    writeFileSync(join(directory, 'consumer.bundle'), native)
    writeFileSync(join(directory, 'revision.bundle'), revision)
    writeFileSync(join(directory, 'history.bundle'), snapshot)
    writeFileSync(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2))
  } finally { await machine.close() }
  const reopened = await compose(path, catalog.bindings, 2, options)
  try { assert.deepEqual((await reopened.export()), snapshot!) } finally { await reopened.close() }
  const restored = await compose(join(directory, 'restored.sqlite'), catalog.bindings, 2, { ...options, bundle: snapshot! })
  try { assert.deepEqual((await restored.export()), snapshot!) } finally { await restored.close() }
  console.log(JSON.stringify({ directory, ...receipt as Record<string, Json>, reopening: 'identical', restoration: 'identical' }, null, 2))
} finally { await javascript.close() }
