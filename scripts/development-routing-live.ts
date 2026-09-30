import {unusedPresentation} from '../tests/fixtures/presentation-sink.ts'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { models } from '../composition/models.ts'
import { composeRoutines } from '../routines/compose.ts'
import { parseSource } from '../routines/parse.ts'
import { isRoutine } from '../routines/definition.ts'
import { contextTool } from '../routines/context.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { Control } from '../machine/control/control.ts'
import { History } from '../machine/history/history.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Bindings } from '../machine/control/bindings.ts'
import {executionStatus} from '../machine/control/execution.ts'
import type { Json } from '../machine/memory/value.ts'

// The real conversational router, with a controlled work result. This isolates
// delegation fidelity and continuation from authoring cost and task quality.
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-routing-live-'))
console.log(directory)
const selected = ['openrouter-deepseek-v4.1-flash', 'openrouter-deepseek-v4.1-flash-stream']
let requests = 0
const catalog = models(readFileSync('assemblies/models.yaml', 'utf8'), {openrouter: process.env.OPENROUTER_API_KEY}, (url, init) => {
  assert.equal(JSON.parse(String(init?.body)).model, 'deepseek/deepseek-v4.1-flash')
  assert.ok(++requests <= 6, 'Routing request allowance exceeded')
  return fetch(url, init)
}, selected)
const fixture = JSON.parse(readFileSync('tests/fixtures/development-routing.json', 'utf8'))
const seen: {goal: string; previous: unknown}[] = []
const worker = {id: 'developer_work', version: '1', tool: {
  definition: parseSource(readFileSync('bundles/development/work.md', 'utf8')).definition,
  async execute(args: unknown) {
    seen.push(args as typeof seen[number])
    return {isError: false, content: {done: true, problems: [], attempts: 1, report: fixture.report} as Json}
  },
}}
const code = new JavaScript()
let control: Control
const context = contextTool({ atCall: id => control.queries.atCall(id), value: ref => control.value(ref) })
const {routines} = composeRoutines(['main', 'request', '../compaction/main'].map(name => {
  const source = parseSource(readFileSync(`bundles/development/${name}.md`, 'utf8'))
  assert.ok(isRoutine(source))
  return source
}), catalog, [worker, context, unusedPresentation], [...selected, 'developer_request', 'developer_work', 'get_context', 'compaction', 'present_ui'], new Map(), false, new Map(), code)
const bindings = new Bindings([...catalog.bindings, worker, context, unusedPresentation, ...routines.map(item => item.binding)])
const path = join(directory, 'machine.sqlite')
const open = async () => Control.open(await History.open(new FileStore(path), () => 'routing-live'), bindings, new SystemClock(), 2)
control = await open()
const deadline = Date.now() + 300000
try {
  const main = routines.find(item => item.binding.id === 'developer')!
  const id = await control.start('developer', undefined, main.permissions, {calls: 20, steps: 40, concurrency: 2, deadline})
  for (const [index, text] of [fixture.goal, fixture.followup].entries()) {
    await control.send(id, {id: `request-${index}`, content: text})
    for (;;) {
      await control.pump()
      const view = control.view(id)
      assert.equal(view.outcome, null, JSON.stringify(view.outcome))
      if (executionStatus(view) === 'idle' && seen.length >= index + 1) break
      assert.ok(Date.now() < deadline, 'Routing deadline exceeded')
      await delay(20)
    }
    assert.equal(seen.length, index + 1, 'One worker invocation per user request')
    assert.equal(seen[index]!.goal, text)
    if (index) assert.deepEqual(seen[index]!.previous, fixture.report)
    else {
      const previous = seen[index]!.previous as {summary?: string; installations?: string[]; tests?: string[]}
      assert.equal(previous.summary ?? '', '')
      assert.deepEqual(previous.installations ?? [], [])
      assert.deepEqual(previous.tests ?? [], [])
    }
    if (!index) {
      await control.close(); control = await open()
      assert.equal(control.view(id).waitingInput, true)
    }
  }
  const report = {status: 'passed', model: 'deepseek/deepseek-v4.1-flash', requests, exactRequests: 2, priorReport: 'preserved after restart', worker: 'controlled'}
  writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally {
  writeFileSync(join(directory, 'inputs.json'), JSON.stringify(seen, null, 2))
  await control.close()
  await code.close()
}
