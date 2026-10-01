import {scenario} from '../scenario.ts'
import {isDeepStrictEqual} from 'node:util'
import {MachineDriver} from '../drivers/machine.ts'
import type {Execution, Observation} from '../../clients/shared/api.ts'
import {trajectory} from '../graders/trajectory.ts'

type Result = {first: string; retry: string; restored: string; separate: string; identity: string; restoredIdentity: string;
  outcome: Execution['outcome']; separateOutcome: Execution['outcome']; calls: Observation; restoredCalls: Observation}

export default scenario({
  id: 'finite-recovery', version: '1', description: 'Parallel native children, exact delivery retry, independent input and durable reopening.',
  boundary: 'api', modelMode: 'none', timeoutMs: 60000, evidenceBytes: 16_777_216,
  async run(context) {
    const driver = await MachineDriver.open(context, 'evals/fixtures/finite.yaml')
    const first = await driver.start([2, 5, 9], 'original')
    const outcome = (await driver.wait(first)).outcome
    const retry = await driver.start([2, 5, 9], 'original')
    const calls = await driver.api.calls(first, context.signal)
    const identity = (await driver.api.info(context.signal)).machineId
    await driver.reopen()
    const restoredIdentity = (await driver.api.info(context.signal)).machineId
    const restored = await driver.start([2, 5, 9], 'original')
    const restoredCalls = await driver.api.calls(restored, context.signal)
    const separate = await driver.start([3, 7], 'independent')
    const separateOutcome = (await driver.wait(separate)).outcome
    await context.evidence.json('result', {first, retry, restored, separate, identity, restoredIdentity, outcome, separateOutcome, calls, restoredCalls})
  },
  graders: [
    trajectory,
    {id: 'result', version: '1', required: true, async assess(evidence) {
      const result = await evidence.json<Result>('result')
      const ok = isDeepStrictEqual(result.outcome, {status: 'completed', content: {sum: 16, maximum: 9}})
        && isDeepStrictEqual(result.separateOutcome, {status: 'completed', content: {sum: 10, maximum: 7}})
      return {status: ok ? 'pass' : 'fail', explanation: 'Both independent inputs must produce their actual calculated results.', evidence: ['result']}
    }},
    {id: 'durable-identity', version: '1', required: true, async assess(evidence) {
      const r = await evidence.json<Result>('result')
      const original = r.calls.calls.map(call => call.id).sort(), restored = r.restoredCalls.calls.map(call => call.id).sort()
      const ok = r.first === r.retry && r.first === r.restored && r.first !== r.separate && r.identity === r.restoredIdentity
        && original.length === 2 && JSON.stringify(original) === JSON.stringify(restored)
      return {status: ok ? 'pass' : 'fail', explanation: 'Reopening and retry retain the same execution and two child calls; independent work stays distinct.',
        evidence: ['result'], metrics: {childCalls: original.length}}
    }},
  ],
})
