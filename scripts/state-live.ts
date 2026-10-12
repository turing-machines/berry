import {modelDefaults} from '../composition/model-defaults.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { models } from '../composition/models.ts'
import { compose } from '../composition/compose.ts'
import { stateTools } from '../machine/state.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'

const generationModel = new OpenRouterComponent().describe().models.find(model => model.connection === modelDefaults.generation.request)!.id

if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-state-live-'))
console.log(directory)
let requests = 0
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: process.env.OPENROUTER_API_KEY}, (url, init) => {
  assert.equal(JSON.parse(String(init?.body)).model, generationModel)
  assert.ok(++requests <= 10, 'State acceptance request allowance exceeded')
  return fetch(url, init)
}, [modelDefaults.generation.request])
const grants = [modelDefaults.generation.request, "machine.state.read", "machine.state.write"]
const open = () => compose(join(directory, 'machine.sqlite'), machine => [...catalog.bindings, ...stateTools(machine.state!, 'shared')], 2,
  {load: compositionLoader(catalog, grants)})
let machine = await open()
const results = []
try {
  for (const name of ['writer', 'reader']) {
    const writer = name === 'writer'
    const bytes = buildComposition([{path: `${name}.md`, content: `---
name: ${name}
description: Shared state acceptance.
model: {select: {operation: generation}}
tools: [machine.state.read${writer ? ", machine.state.write" : ''}]
output:
  type: object
  properties: {count: {type: integer}}
  required: [count]
  additionalProperties: false
---
${writer ? "Read key counter with machine.state.read. It must be absent. Create its value {\"count\":1} with machine.state.write using the observed version. Return the accepted value."
  : "Read key counter with machine.state.read. Return the observed value exactly. Do not guess or write."}` }], name, [], grants)
    const root = await machine.prepare(bytes, writer ? grants : grants.filter(id => id !== "machine.state.write"))
    const id = await machine.invoke(root, name, 'Perform the shared-state task.', {calls: 8, steps: 24, concurrency: 2, deadline: Date.now() + 180000})
    const outcome = await machine.run(id)
    assert.deepEqual(outcome, {status: 'completed', content: {count: 1}})
    const calls = machine.inspect(id).calls
    assert.ok(calls.some(call => call.target?.id === "machine.state.read"), 'Each agent must observe the shared value')
    assert.equal(calls.filter(call => call.target?.id === "machine.state.write").length, writer ? 1 : 0)
    results.push({name, root, id, outcome})
  }
  const value = await machine.state!.get('shared', 'counter'), before = requests
  await machine.close(); machine = await open()
  assert.deepEqual(await machine.state!.get('shared', 'counter'), value)
  assert.equal(requests, before)
  const report = {status: 'passed', model: generationModel, requests, results, reopening: 'same version and value; no inference'}
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally { await machine.close() }
