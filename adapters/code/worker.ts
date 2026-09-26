import { parentPort } from 'node:worker_threads'
import { evaluator } from './evaluate.ts'
import type { StepInput } from '../../machine/control/step.ts'

if (!parentPort) throw new Error('JavaScript evaluation requires a worker')
parentPort.on('message', async ({ id, source, input }: { id: number; source: string; input: StepInput }) => {
  try { parentPort!.postMessage({ id, step: await evaluator.compile(source)(input) }) }
  catch { parentPort!.postMessage({ id, error: 'JavaScript step failed or exceeded its resource limit' }) }
})
