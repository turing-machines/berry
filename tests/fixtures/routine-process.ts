import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import { readFileSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'
import { FileStore } from '../../adapters/stores/file.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import { History } from '../../machine/history/history.ts'
import { Control } from '../../machine/control/control.ts'
import { Bindings } from '../../machine/control/bindings.ts'
import { WordCount } from '../../evals/fixtures/word-count.ts'
import { models } from '../../composition/models.ts'
import { composeRoutines } from '../../composition/native.ts'
import { parseRoutine } from '../../native/parse.ts'
import type { ContextPolicy } from '../../machine/context/policy.ts'

const declaration = [new OpenRouterComponent(), new AnthropicComponent()]
const [mode, path, endpoint, executionId, contextMode] = process.argv.slice(2)
if (!path || !endpoint) throw new Error('Missing witness arguments')
const catalog = models(declaration, { openrouter: 'fixture-key' }, (_url, init) => fetch(endpoint, init), ['openrouter-haiku'])
const count = { id: 'word-count', version: '1', tool: new WordCount() }
const policy: ContextPolicy = { version: 'witness-summary-1', select: context => context.turns.length
  ? { start: context.turns.length, summary: `word-count returned ${context.turns.at(-1)!.results[0]!.outcome.content}.` }
  : { start: 0 } }
const routine = composeRoutines([parseRoutine(readFileSync('bundles/text/report.md', 'utf8'))], catalog, [count],
  ['openrouter-haiku', 'word-count'], contextMode === 'summary' ? new Map([['language-report', policy]]) : undefined).routines[0]!
const history = await History.open(new FileStore(path), () => 'http-witness')
const control = (await Control.open(history, new Bindings([...catalog.bindings, count, routine.binding]), new SystemClock(), 2))
try {
  const id = mode === 'start' ? (await control.start(routine.binding.id, 'one two three', routine.permissions,
    { calls: 8, steps: 16, concurrency: 2, deadline: Date.now() + 20_000 })) : executionId!
  if (mode === 'start') {
    await control.pump()
    const end = Date.now() + 5_000
    while (!control.view(id).calls[0]?.outcome) {
      if (Date.now() > end) throw new Error('HTTP witness timed out')
      await control.pump()
      await setTimeout(5)
    }
    console.log(JSON.stringify({ id, revision: history.revision }))
  } else {
    const result = await control.run(id)
    console.log(JSON.stringify({ result, calls: control.view(id).calls.map(call => ({ id: call.id, target: call.target?.id })) }))
  }
} finally { await control.close() }
