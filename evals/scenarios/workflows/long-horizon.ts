import assert from 'node:assert/strict'
import {scenario} from '../../scenario.ts'
import {trajectory} from '../../graders/trajectory.ts'
import {checkpointSources} from '../agent-builder/checkpoints.ts'
import {invoiceJourney} from './invoice-intake.ts'

// Long work is a series of bounded invocations. This scenario runs the invoice
// intake delivery under an assembly whose allowance is 64 calls per develop
// call: the loop must stop at checkpoints, the conversation must continue the
// retained candidate, and the final delivery must still pass every check of
// the ordinary scenario on the same unseen documents.
export default scenario({
  id: 'workflow-long-horizon', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 3600000, evidenceBytes: 536870912,
  description: 'The builder delivers the invoice intake workflow under a 64-call allowance per invocation, through checkpoints and continuations, with the same acceptance as the ordinary scenario.',
  async run(context) {
    const delivered = await invoiceJourney(context, checkpointSources(64, context.directory).assembly)
    await context.evidence.json('continuation', {checkpoints: delivered.checkpoints})
    assert.ok(delivered.checkpoints >= 1, 'A 64-call allowance cannot deliver this workflow in one invocation; the work must have continued through at least one checkpoint')
  },
  graders: [trajectory, {id: 'long-horizon-delivery', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    const continuation = await evidence.json<{checkpoints: number}>('continuation')
    return {status: result.passed && continuation.checkpoints >= 1 ? 'pass' : 'fail',
      explanation: `The delivery passed through ${continuation.checkpoints} checkpoint(s) and the installed workflow passed the invoice acceptance on unseen documents.`,
      evidence: ['create/work', 'create/agents', 'continuation', 'runs/first', 'runs/second', 'runs/restored', 'acceptance']}
  }}],
})
