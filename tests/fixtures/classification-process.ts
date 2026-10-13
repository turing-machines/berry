import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import { readFileSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'
import { FileStore } from '../../adapters/stores/file.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import { History } from '../../machine/history/history.ts'
import { Control } from '../../machine/control/control.ts'
import { Bindings } from '../../machine/control/bindings.ts'
import { models } from '../../composition/models.ts'
import { composeRoutines } from '../../composition/native.ts'
import { parseRoutine } from '../../native/parse.ts'

const [mode, path, endpoint, executionId] = process.argv.slice(2)
if (!path || !endpoint) throw new Error('Missing witness arguments')
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], { openrouter: 'fixture-key' },
  (url, init) => fetch(new URL(new URL(String(url)).pathname, endpoint), init))
const childSource = parseRoutine(readFileSync('bundles/classify/classify.md', 'utf8'))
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
const routines = composeRoutines([childSource, parseRoutine(source)], catalog, [], ['openrouter-haiku', 'openrouter-jev', 'classify-text']).routines
const child = routines.find(r => r.binding.id === 'classify-text')!
const parent = routines.find(r => r.binding.id === 'triage')!
const history = await History.open(new FileStore(path), () => 'classification-http-witness')
const control = (await Control.open(history, new Bindings([...catalog.bindings, child.binding, parent.binding]), new SystemClock(), 2))
try {
  const permissions = parent.permissions
  const id = mode === 'start' ? (await control.start(parent.binding.id, 'My payment failed today.', permissions,
    { calls: 8, steps: 16, concurrency: 2, deadline: Date.now() + 20_000 })) : executionId!
  if (mode === 'start') {
    const end = Date.now() + 5_000
    while (!control.executions.find(e => e.parentCallId)?.calls[0]?.outcome) {
      if (Date.now() > end) throw new Error('Classification HTTP witness timed out')
      await control.pump()
      await setTimeout(5)
    }
    console.log(JSON.stringify({ id }))
  } else {
    const outcome = await control.run(id)
    console.log(JSON.stringify({ outcome, executions: await Promise.all(control.executions.map(view => control.details(view.id))) }))
  }
} finally { await control.close() }
