import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {compose} from '../composition/compose.ts'
import {models} from '../composition/models.ts'
import {buildComposition} from '../native/build.ts'
import {compositionLoader} from '../composition/native.ts'

// Real model calls on an isolated owner. Configuration is internal; callers
// receive the original worker schema and provide only task input.
const grants = process.argv.slice(2)
if (grants.length !== 3) throw new Error('Supply classifier, first generator and second generator connection IDs')
const directory = mkdtempSync(join(tmpdir(), 'berry-request-configuration-live-'))
let requests = 0
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {
  ...(process.env.OPENROUTER_API_KEY ? {openrouter: process.env.OPENROUTER_API_KEY} : {}),
  ...(process.env.ANTHROPIC_API_KEY ? {anthropic: process.env.ANTHROPIC_API_KEY} : {}),
}, async (url, init) => {
  if (++requests > 8) throw new Error('Live witness exceeded eight provider requests')
  return fetch(url, init)
}, grants)
const descriptors = catalog.describe(new Set(grants)).models
const select = (index: number) => {
  const descriptor = descriptors.find(item => item.connection === grants[index])!
  assert.ok(descriptor)
  return {provider: descriptor.provider, id: descriptor.id}
}
const source = (name: string, fields: Record<string, unknown>, body: string) => ({path: name + '.md',
  content: `---\n${stringify({name, description: name, ...fields})}---\n${body}`})
const bytes = buildComposition([
  source('main', {model: {...select(1), max_output_tokens: 2048}, tools: ['worker']},
    'Call worker twice, first with marker FIRST, second with marker SECOND. You may call them together. After both complete, return VERIFIED.'),
  source('worker', {model: {...select(1), max_output_tokens: 512}, configure: {routine: 'configure_request', fields: ['model']},
    input: {type: 'object', properties: {marker: {type: 'string'}}, required: ['marker'], additionalProperties: false}},
    'Return exactly the marker field from input, with no additional words.'),
  source('configure_request', {model: select(0), output: {oneOf: [
    {const: {model: select(1)}, description: 'The request input marker is FIRST.'},
    {const: {model: select(2)}, description: 'The request input marker is SECOND.'},
  ]}}, 'Read the JSON text in evidence.input.text and select the configuration using its marker. This is internal request preparation, not the task answer.'),
], 'main')
writeFileSync(join(directory, 'composition.bundle'), bytes)
const storage = join(directory, 'machine.sqlite'), options = {load: compositionLoader(catalog, grants)}
let machine = await compose(storage, catalog.bindings, 2, options)
try {
  const root = await machine.prepare(bytes, grants)
  const id = await machine.invoke(root, 'main', 'Run both worker calls.',
    {calls: 16, steps: 64, concurrency: 2, deadline: Date.now() + 120000}, 'configuration-witness')
  const outcome = await machine.run(id), view = await machine.details(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const calls = view.calls.filter(call => call.target?.definition.name === 'worker')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls.map(call => call.outcome?.content).sort(), ['FIRST', 'SECOND'])
  const workers = calls.map(call => machine.inspect(call.childId!))
  assert.deepEqual(workers.map(worker => worker.calls.at(-1)!.target!.id).sort(), grants.slice(1).sort())
  assert.ok(workers.every(worker => worker.calls[0]!.target!.definition.name === 'configure_request'))
  const count = requests
  await machine.close()
  machine = await compose(storage, catalog.bindings, 2, options)
  assert.deepEqual(await machine.run(id), outcome)
  assert.equal(requests, count)
  writeFileSync(join(directory, 'result.json'), JSON.stringify({requests, id, outcome, calls, workers}, null, 2))
  console.log(JSON.stringify({directory, requests, status: 'passed'}))
} finally { await machine.close() }
