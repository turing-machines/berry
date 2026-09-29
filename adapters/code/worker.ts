import { parentPort } from 'node:worker_threads'
import { evaluator } from './evaluate.ts'
import type { StepInput } from '../../machine/control/step.ts'

if (!parentPort) throw new Error('JavaScript evaluation requires a worker')
parentPort.on('message', async ({ id, source, input }: { id: number; source: string; input: StepInput }) => {
  try { parentPort!.postMessage({ id, step: await evaluator.compile(source)(input) }) }
  catch (error) {
    // Only bounded diagnostics leave the isolated evaluator, never host stacks
    // or the QuickJS context carried by its exception object.
    const cause = error instanceof Error ? error.cause as { stack?: unknown } | undefined : undefined
    const locations = cause && typeof cause.stack === 'string'
      ? [...cause.stack.matchAll(/\broutine\.js:\d+(?::\d+)?\b/g)].slice(0, 8).map(match => match[0]).join(', ') : ''
    const line = /routine\.js:(\d+)/.exec(locations)?.[1]
    const excerpt = line ? source.split('\n')[Number(line) - 1]?.trim().slice(0, 240) : undefined
    parentPort!.postMessage({ id, error: `JavaScript step failed: ${error instanceof Error
      ? error.message.slice(0, 1700) : 'Guest threw a non-Error value'}${locations ? ` (${locations})` : ''}${excerpt ? ` Source: ${excerpt}` : ''}` })
  }
})
