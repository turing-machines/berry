import assert from 'node:assert/strict'
import {readFile, mkdtemp, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {parse, stringify} from 'yaml'
import {models} from '../composition/models.ts'
import {compose} from '../composition/compose.ts'
import {composeRoutines} from '../routines/compose.ts'
import {parseRoutine} from '../routines/parse.ts'

// A deliberately smaller local planning allowance forces question partitioning
// on real Jev without sending a truly oversized request or running a product eval.
const directory = await mkdtemp(join(tmpdir(), 'berry-constraints-live-'))
const declaration = parse(await readFile('assemblies/models.yaml', 'utf8'))
const descriptor = declaration.models.find((model: any) => model.connection === 'openrouter-jev')
descriptor.context_length = 1100
// Local witness restriction only; the shipped catalog is unchanged.
descriptor.max_input_tokens = 1100
const sent: any[] = [], usage: any[] = []
const catalog = models(stringify(declaration), {openrouter: process.env.OPENROUTER_API_KEY ?? ''}, async (url, init) => {
  const request = JSON.parse(String(init?.body))
  assert.equal(request.model, 'typesafe/jev-1.13')
  assert.ok(sent.length < 8, 'Unexpected transport retry or request multiplication')
  sent.push(request)
  const response = await fetch(url, init)
  usage.push((await response.clone().json() as any).usage ?? null)
  return response
}, ['openrouter-jev'])
const qs = Object.fromEntries(Array.from({length: 8}, (_, index) => [`flag${index}`, {
  type: 'noul', instructions: `Is flag${index} in the supplied input true? ` + 'Use only the literal flag value in the input. '.repeat(10),
}]))
const routine = parseRoutine('---\n' + stringify({name: 'constraint_witness', description: 'Check independent literal flags.',
  model: {select: {operation: 'classification'}}, input: {type: 'object'}, output: {type: 'object'}, questions: qs}) + '---\nEvaluate each literal flag independently.')
const compiled = composeRoutines([routine], catalog, [], ['openrouter-jev']).routines[0]!
const machine = await compose(join(directory, 'state.sqlite'), [...catalog.bindings, compiled.binding], 4)
try {
  const input = Object.fromEntries(Array.from({length: 8}, (_, index) => [`flag${index}`, index % 2 === 0]))
  const id = await machine.start('constraint_witness', input, compiled.permissions,
    {calls: 12, steps: 24, concurrency: 4, deadline: Date.now() + 60_000})
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  assert.ok(sent.length > 1)
  assert.deepEqual(sent.flatMap(request => Object.keys(request.questions)).sort(), Object.keys(qs).sort())
  assert.ok(sent.every(request => JSON.stringify(request.state.input) === JSON.stringify(sent[0].state.input)))
  assert.deepEqual(sent[0].state.input, input)
  for (const [name, flag] of Object.entries(input)) assert.equal((outcome.content as any)[name].noul > 0.5, flag)
  const calls = machine.inspect(id).calls
  assert.equal(calls.length, sent.length)
  await writeFile(join(directory, 'report.json'), JSON.stringify({outcome, requests: sent.length,
    groups: sent.map(request => Object.keys(request.questions)), usage, localContextTokens: 1100}, null, 2))
  console.log(JSON.stringify({passed: true, requests: sent.length, directory}))
} finally {await machine.close()}
