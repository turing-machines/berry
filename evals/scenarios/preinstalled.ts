import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({
  id: 'preinstalled', version: '1', boundary: 'desktop', modelMode: 'none',
  description: 'A fresh packaged machine exposes only its two declared applications and preserves removal and open instances across restart.',
  timeoutMs: 180000, evidenceBytes: 67108864,
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/preinstalled.ts')
  },
  graders: [{id: 'membership', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{initial: string[]; reopened: string[]; sameMachine: boolean;
      retainedInstances: number; inferenceCalls: number}>('desktop/result')
    return {status: JSON.stringify(result.initial) === JSON.stringify(['agent_builder', 'assistant'])
      && JSON.stringify(result.reopened) === JSON.stringify(['assistant']) && result.sameMachine
      && result.retainedInstances === 2 && result.inferenceCalls === 0 ? 'pass' : 'fail',
      explanation: 'Default membership, explicit opening, persistent removal and retained instances use the ordinary installed client without inference.',
      evidence: ['desktop/result', 'desktop/initial', 'desktop/reopened', 'desktop/history.bundle']}
  }}],
})
