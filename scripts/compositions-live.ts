import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {mkdtempSync, writeFileSync} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { SystemClock } from '../adapters/clock/system.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { Cascade } from '../bundles/decisions/cascade.ts'
import { Search, candidatesSchema } from '../bundles/decisions/search.ts'
import { models, describeModels } from '../composition/models.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { targetOf, type Binding } from '../machine/control/step.ts'
import { History } from '../machine/history/history.ts'
import { address, type Json } from '../machine/memory/value.ts'

// Paid, sequential evaluations. Retrieval is explicitly a local corpus fixture.
const args = process.argv.slice(2)
const index = args.indexOf('--case')
const only = index < 0 ? undefined : args[index + 1]
if (index >= 0) {
  if (!only) throw new Error('--case requires a case name')
  args.splice(index, 2)
}
if (args.length !== 3) throw new Error('Supply catalog connection IDs: classifier fast-generation strong-generation [--case name]')
const source = [new OpenRouterComponent(), new AnthropicComponent()]
const descriptors = describeModels(source).models
const selected = args.map(id => {
  const descriptor = descriptors.find(d => d.connection === id)
  if (!descriptor) throw new Error('Unknown catalog connection ID')
  return descriptor
})
const directory = mkdtempSync(join(tmpdir(), 'berry-compositions-live-'))
type Request = { path: string; status: number | null }
type Result = { test: string; status: 'passed' | 'failed'; detail: Json; requests: Request[] }
const results: Result[] = []
let requests: Request[] = []
let detail: Json = null
const send: typeof fetch = async (url, init) => {
  if (requests.length >= 5) throw new Error('Live case exceeded five provider attempts')
  const request: Request = { path: new URL(String(url)).pathname, status: null }
  requests.push(request)
  const response = await fetch(url, init)
  request.status = response.status
  return response
}
const catalog = models(source, {
  ...(process.env.OPENROUTER_API_KEY ? { openrouter: process.env.OPENROUTER_API_KEY } : {}),
  ...(process.env.ANTHROPIC_API_KEY ? { anthropic: process.env.ANTHROPIC_API_KEY } : {}),
}, send)
const choose = (i: number) => ({ provider: selected[i]!.provider, id: selected[i]!.id })
const classifier = catalog.resolve(choose(0), { operation: 'classification' })
const fast = catalog.resolve(choose(1), { operation: 'generation', tools: false, structured_output: false })
const strong = catalog.resolve(choose(2), { operation: 'generation', tools: false, structured_output: true })
assert.deepEqual([classifier, fast, strong].map(c => c.descriptor.connection), args, 'Resolution must preserve the requested connections')
const cascade = new Cascade(classifier.resource, fast.resource, strong.resource)

async function execute(app: { binding: Binding; permissions: readonly string[] }, input: Json,
  extra: readonly Binding[] = [], restart = true) {
  const path = join(directory, `${results.length}.sqlite`)
  detail = { path }
  const open = async () => (await Control.open((await History.open(new FileStore(path), randomUUID)),
    new Bindings([...catalog.bindings, ...extra, app.binding]), new SystemClock(), 1))
  let control = await open()
  const id = await control.start(app.binding.id, input, app.permissions,
    { calls: 6, steps: 12, concurrency: 1, deadline: Date.now() + 60_000 })
  let restartedCall: string | null = null
  try {
    if (restart) {
      const deadline = Date.now() + 45_000
      while (!control.view(id).calls.some(c => c.target?.id === classifier.descriptor.connection && c.outcome)) {
        assert.ok(Date.now() < deadline && !control.view(id).outcome, 'Classification must reach a committed result before reopening')
        await control.pump()
        await setTimeout(10)
      }
      const call = control.view(id).calls.find(c => c.target?.id === classifier.descriptor.connection)!
      assert.equal(call.outcome!.status, 'completed', 'Classifier must complete before reopening')
      restartedCall = call.id
      await control.close()
      control = (await open())
    }
    const outcome = await control.run(id)
    const calls = await Promise.all(control.view(id).calls.map(async call => ({ id: call.id, target: call.target!.id,
      args: call.args === null ? null : (await control.value(call.args)), outcome: call.outcome })))
    const stateRef = control.view(id).state
    const result = { outcome, path, restartedCall, calls, state: stateRef === null ? null : (await control.value(stateRef)) }
    detail = result
    assert.equal(new Set(calls.map(call => call.id)).size, calls.length, 'Each call must keep its own identity')
    assert.equal(requests.length, calls.filter(call => args.includes(call.target)).length, 'Reopening must not repeat accepted model calls')
    if (restartedCall) assert.ok(calls.some(call => call.id === restartedCall), 'Reopening must preserve the classified call')
    assert.equal(outcome.status, 'completed', 'Composition must complete')
    return result
  } finally { await control.close() }
}

async function check(name: string, work: () => Promise<void>) {
  if (only && name !== only) return
  requests = []
  detail = null
  let status: Result['status'] = 'passed'
  try { await work() }
  catch (error) {
    status = 'failed'
    const reason = error instanceof assert.AssertionError ? error.message.split('\n')[0]! : 'Live verification failed; inspect the recorded case'
    detail = { reason, recorded: detail }
  }
  results.push({ test: name, status, requests, detail })
  writeFileSync(join(directory, 'report.json'), JSON.stringify({ at: new Date().toISOString(), connections: args, results }, null, 2))
  console.log(JSON.stringify({ test: name, status, requests: requests.length }))
}

await check('cascade-fast', async () => {
  const result = await execute(cascade, { question: 'How many days are audit exports retained?', source: 'Audit exports are retained for 45 days.' })
  const output = result.outcome.content as { answer: string; model: string; attempts: number }
  assert.match(output.answer, /45/, 'Answer must preserve the supplied retention period')
  assert.equal(output.model, fast.descriptor.connection, 'Direct lookup must select the configured fast tier')
  assert.equal(output.attempts, 1, 'Direct lookup should need one generation')
  assert.deepEqual(result.calls.map(c => c.target), [classifier.descriptor.connection, fast.descriptor.connection, classifier.descriptor.connection])
})
await check('cascade-strong', async () => {
  const result = await execute(cascade, { question: 'Compare audit-export and backup retention for standard and enterprise accounts, and explain how a legal hold changes each. Include all four durations.',
    source: 'Standard accounts retain audit exports for 45 days and backups for 90 days. Enterprise accounts retain audit exports for 120 days and backups for 180 days. An active legal hold suspends deletion of both audit exports and backups until the hold is lifted.' })
  const output = result.outcome.content as { answer: string; model: string; attempts: number }
  assert.equal(output.model, strong.descriptor.connection, 'Comparison with conditions must select the configured strong tier')
  for (const days of [45, 90, 120, 180]) assert.ok(output.answer.includes(String(days)), 'Answer must include every supplied duration')
  assert.match(output.answer, /hold/i, 'Answer must address the exception')
  assert.deepEqual(result.calls.map(c => c.target), [classifier.descriptor.connection, strong.descriptor.connection, classifier.descriptor.connection])
})

const audit = { id: 'audit', text: 'Audit exports are retained for 45 days.' }
const backup = { id: 'backup', text: 'Database backups are retained for 90 days.' }
async function search(candidates: readonly { id: string; text: string }[], query: string, expected: readonly string[], days?: number) {
  const retrieval: Binding = { id: 'retrieve', version: address(candidates), tool: {
    definition: { name: 'retrieve', description: 'Return the explicit local evaluation corpus, without performing external search.', input: { type: 'string' }, output: candidatesSchema },
    async execute() { return { isError: false, content: candidates } },
  } }
  const app = new Search(targetOf(retrieval), classifier.resource, strong.resource)
  const result = await execute(app, query, [retrieval], candidates.length > 0)
  const output = result.outcome.content as { answer: string; citations: string[]; selected: { id: string; text: string }[] }
  assert.deepEqual(output.selected.map(c => c.id), expected, 'Only query-relevant candidates must reach generation')
  assert.deepEqual(output.selected, expected.map(id => candidates.find(c => c.id === id)), 'Selected evidence must preserve exact text')
  if (expected.length) {
    assert.deepEqual(output.citations, [...expected], 'Answer must cite the selected source')
    assert.ok(output.answer.includes(String(days)), 'Answer must preserve the selected fact')
  } else {
    assert.equal(output.answer, '', 'No evidence must not produce an answer')
    assert.deepEqual(output.citations, [], 'No evidence must not produce citations')
  }
  assert.deepEqual(result.calls.map(c => c.target), ['retrieve', ...(candidates.length ? [classifier.descriptor.connection] : []),
    ...(expected.length ? [strong.descriptor.connection] : [])], 'Call sequence must follow actual evidence')
}
await check('search-many', () => search([backup, audit, { id: 'retry', text: 'Failed jobs are retried for six hours.' }],
  'How long are audit exports retained?', ['audit'], 45))
await check('search-single', () => search([{ id: 'policy-v2', text: 'Audit exports are retained for 64 days.' }],
  'How long are audit exports retained?', ['policy-v2'], 64))
await check('search-empty', () => search([], 'How long are audit exports retained?', []))
await check('search-no-match', () => search([audit, backup], 'What is the price of a train ticket to Oslo?', []))
if (!results.length) throw new Error('No live cases matched the requested selection')
const failed = results.filter(r => r.status === 'failed').length
console.log(JSON.stringify({ directory, passed: results.length - failed, failed }))
if (failed) process.exitCode = 1
