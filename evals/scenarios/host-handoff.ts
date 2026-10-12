import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'host-handoff', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000,
  description: 'The packaged native Host admits idle shutdown, exits its original writer and reopens the same isolated machine and account without inference.',
  evidenceBytes: 33554432,
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/host-handoff.ts')
  },
  graders: [{id: 'retained-host', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    const checks = ['admitted', 'originalProcessExited', 'identityRetained', 'valuesRetained', 'selectionsRetained', 'accountRetained', 'usageTotalsUnchanged']
    return {status: checks.every(key => result[key] === true) ? 'pass' : 'fail',
      explanation: 'Actual native process exit and reopen retain the isolated machine, account, original History values and Usage. This does not qualify a candidate runtime transition, Cloud rollout, unresolved external services or zero downtime.',
      evidence: ['desktop/result', 'desktop/handoff/stopped', 'desktop/history.bundle']}
  }}]})
