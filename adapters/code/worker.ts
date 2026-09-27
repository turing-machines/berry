import { parentPort } from 'node:worker_threads'
import { evaluator } from './evaluate.ts'
import type { StepInput } from '../../machine/control/step.ts'

if (!parentPort) throw new Error('JavaScript evaluation requires a worker')
parentPort.on('message', async ({ id, source, input }: { id: number; source: string; input: StepInput }) => {
  try { parentPort!.postMessage({ id, step: await evaluator.compile(source)(input) }) }
  catch (error) {
    // Only bounded diagnostics leave the isolated evaluator, never host stacks
    // or the QuickJS context carried by its exception object.
    parentPort!.postMessage({ id, error: `JavaScript step failed: ${error instanceof Error
      ? error.message.slice(0, 2048) : 'Guest threw a non-Error value'}` })
  }
})
