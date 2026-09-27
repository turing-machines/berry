import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { models } from '../composition/models.ts'
import { compose } from '../composition/compose.ts'
import { composeRoutines } from '../routines/compose.ts'
import { parseSource } from '../routines/parse.ts'
import { importBundle } from '../machine/memory/bundle.ts'

// Calibration against retained real evidence, plus independent negative controls.
// Does not rebuild, install or rerun the agent described by that evidence.
const effort = process.argv[2]
if (effort && !['none', 'high'].includes(effort)) throw new Error('Optional effort: none | high')
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-review-live-'))
console.log(directory)
let requests = 0
let expectedInput: unknown
const usage: unknown[] = []
const catalog = models(readFileSync('assemblies/models.yaml', 'utf8'), {openrouter: process.env.OPENROUTER_API_KEY}, async (url, init) => {
  assert.ok(++requests <= 3, 'Review calibration request allowance exceeded')
  const request = JSON.parse(String(init?.body))
  assert.equal(request.model, 'deepseek/deepseek-v4-flash')
  assert.deepEqual(JSON.parse(request.messages[1].content), expectedInput, 'Review evidence must reach the provider unchanged')
  const response = await fetch(url, init)
  const value = await response.clone().json()
  usage.push(value.usage)
  return response
}, ['openrouter-deepseek-flash', 'openrouter-deepseek-flash-non-thinking'])
const source = parseSource(readFileSync('bundles/development/check.md', 'utf8'))
assert.ok('model' in source)
const definition = effort ? {...source, model: {...source.model, effort}} : source
const {routines} = composeRoutines([definition], catalog, [], catalog.bindings.map(binding => binding.id))
const machine = await compose(join(directory, 'machine.sqlite'), [...catalog.bindings, ...routines.map(item => item.binding)], 1)
const bytes = readFileSync('tests/fixtures/development-review.bundle')
const retained = importBundle(bytes)
await machine.admit(bytes)
const evidence = structuredClone(retained.memory.get(retained.root)) as any
// Independent oracle: the allegedly missing JSON is present in the port output.
assert.ok(evidence.evidence.some((item: any) => item.outcome.content.output?.response.content === '{"subtotal":490,"shipping":50,"total":540}'))
const missing = structuredClone(evidence)
missing.evidence = missing.evidence.filter((item: any) => !item.outcome.content.executionId)
const broken = structuredClone(evidence)
const calculator = broken.evidence[0].outcome.content.sources.find((source: any) => source.definition.name === 'calculate_quote')
assert.ok(calculator.code.includes('const total = subtotal + shipping'))
calculator.code = calculator.code.replace('const total = subtotal + shipping', 'const total = subtotal - shipping')
const results: {name: string; elapsedMs: number; outcome: Awaited<ReturnType<typeof machine.run>>;
  usage: unknown; expected: boolean; actual: boolean}[] = []
try {
  for (const [name, input, accepted] of [['observed-json', evidence, true], ['missing-tests', missing, false], ['wrong-calculation', broken, false]] as const) {
    expectedInput = input
    const start = Date.now()
    const id = await machine.start('developer_check', input, routines[0]!.permissions,
      {calls: 1, steps: 4, concurrency: 1, deadline: start + 900000})
    const outcome = await machine.run(id)
    const actual = outcome.status === 'completed' && (outcome.content as {problems: string[]}).problems.length === 0
    const result = {name, elapsedMs: Date.now() - start, outcome, usage: usage.at(-1) ?? null, expected: accepted, actual}
    results.push(result)
    writeFileSync(join(directory, 'report.json'), JSON.stringify({model: 'deepseek/deepseek-v4-flash', effort: definition.model.effort, results}, null, 2))
    console.log(JSON.stringify(result))
  }
  for (const result of results) {
    assert.equal(result.outcome.status, 'completed', result.name)
    assert.equal(result.actual, result.expected, result.name)
    if (result.name === 'wrong-calculation') assert.match(
      (result.outcome.content as {problems: string[]}).problems.join('\n'),
      /\b(subtotal|shipping|440|540|subtract|arithmetic)\b/i,
      'A negative verdict must identify the introduced calculation defect, not invent missing observations')
  }
} finally { await machine.close() }
