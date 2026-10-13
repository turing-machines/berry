import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {models} from '../composition/models.ts'
import {composeRoutines} from '../composition/native.ts'
import {parseRoutine} from '../native/parse.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {History} from '../machine/history/history.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {Binding} from '../machine/control/step.ts'

const key = process.env.OPENROUTER_API_KEY
if (!key || !process.argv[2]) throw new Error('Provider key and a real apple photograph path are required')
const directory = mkdtempSync(join(tmpdir(), 'berry-automatic-context-live-'))
console.log(`Automatic context acceptance: ${directory}`)
let sent = 0, effects = 0
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: key}, async (url, init) => {
  const request = JSON.parse(String(init?.body))
  assert.equal(request.model, 'minimax/minimax-m3')
  if (++sent > 16) throw new Error('Live context witness exceeded its request allowance')
  console.log(`Provider request ${sent}: ${request.messages.length} messages`)
  return fetch(url, init)
}, ['openrouter-minimax-m3'])
const photo = readFileSync(process.argv[2]).toString('base64')
const text = 'Required project marker: ORBIT-73. The image is original evidence.\n'
  + 'Archived progress record: the resource was read successfully; this repeated line carries no additional action.\n'.repeat(12000)
  + 'Final recorded outcome: READY-29. Preserve both markers in the final report.'
const evidence: Binding = {id: 'read_evidence', version: '1', tool: {
  definition: {name: 'read_evidence', description: 'Read the archived task evidence and original photograph once.', output: {}},
  async execute() {effects++; return {isError: false, content: {parts: [{text}, {mediaType: 'image/jpeg', raw: photo}]}}},
}}
const source = parseRoutine('---\nname: work\ndescription: Automatic context live acceptance\nmodel: {select: {operation: generation, input_modalities: [text, image]}}\ntools: [read_evidence]\n---\nCall read_evidence exactly once. From the observed evidence, report its project marker, final recorded outcome marker, and the food visible in its photograph. If the evidence has already been summarized, use that summary and do not call the tool again. Keep the final report short.')
const routine = composeRoutines([source], catalog, [evidence], ['openrouter-minimax-m3', 'read_evidence']).routines[0]!
const control = await Control.open(await History.open(new FileStore(join(directory, 'machine.sqlite')), () => 'automatic-context-live'),
  new Bindings([...catalog.bindings, evidence, routine.binding]), new SystemClock(), 2)
let report
try {
  const id = await control.start('work', 'Read the evidence and report the result.', routine.permissions,
    {calls: 64, steps: 128, concurrency: 2, deadline: Date.now() + 900000})
  const outcome = await control.run(id)
  const state = await control.value(control.view(id).state!) as any
  const calls = (await control.details(id)).calls
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  assert.match(String(outcome.content), /ORBIT-73/)
  assert.match(String(outcome.content), /READY-29/)
  assert.match(String(outcome.content), /apple/i)
  assert.equal(effects, 1)
  assert.equal(state.context.selection.start, 1)
  assert.equal(state.context.turns[0].results[0].outcome.content.parts[0].text, text)
  assert.equal(state.context.turns[0].results[0].outcome.content.parts[1].raw, photo)
  assert.ok(calls.some(call => (call.outcome?.content as any)?.error?.type === 'context_length_exceeded'))
  const before = sent
  assert.deepEqual(await control.run(id), outcome)
  assert.equal(sent, before)
  report = {status: 'passed', model: 'minimax/minimax-m3', providerRequests: sent, effects, outcome,
    historyPreserved: true, defaultCompaction: true, textBytes: Buffer.byteLength(text), photoBytes: Buffer.from(photo, 'base64').length}
} catch (error) {
  report = {status: 'failed', detail: error instanceof Error ? error.message : String(error), providerRequests: sent, effects}
  process.exitCode = 1
} finally {await control.close()}
writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
