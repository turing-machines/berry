import { readFileSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'
import { FileStore } from '../../adapters/stores/file.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import { History } from '../../machine/history/history.ts'
import { Control } from '../../machine/control/control.ts'
import { models } from '../../composition/models.ts'
import { Routine } from '../../routines/routine.ts'
import { parseRoutine } from '../../routines/parse.ts'

const [mode, path, endpoint, executionId] = process.argv.slice(2)
if (!path || !endpoint) throw new Error('Missing witness arguments')
const catalog = models(readFileSync('assemblies/models.yaml', 'utf8'), { openrouter: 'fixture-key' },
  (url, init) => fetch(new URL(new URL(String(url)).pathname, endpoint), init))
const child = new Routine(parseRoutine(readFileSync('bundles/text/classify.md', 'utf8')), catalog, [])
const source = `---
name: triage
description: Classify a support request and explain its topic.
model:
  provider: openrouter
  id: anthropic/claude-haiku-4.5
tools: [classify-text]
---
Call classify-text for the supplied input, then report its topic.
`
const parent = new Routine(parseRoutine(source), catalog, [child.binding])
const history = new History(new FileStore(path), () => 'classification-http-witness')
const control = new Control(history, [...catalog.bindings, child.binding, parent.binding], new SystemClock(), 2)
try {
  const permissions = [...new Set([...parent.permissions, ...child.permissions])]
  const id = mode === 'start' ? control.start(parent.binding.id, 'My payment failed today.', permissions,
    { calls: 8, steps: 16, concurrency: 2, deadline: Date.now() + 20_000 }) : executionId!
  if (mode === 'start') {
    const end = Date.now() + 5_000
    while (!control.executions.find(e => e.parentCallId)?.calls[0]?.outcome) {
      if (Date.now() > end) throw new Error('Classification HTTP witness timed out')
      control.pump()
      await setTimeout(5)
    }
    console.log(JSON.stringify({ id }))
  } else {
    const outcome = await control.run(id)
    console.log(JSON.stringify({ outcome, executions: control.executions }))
  }
} finally { control.close() }
