import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({
  id: 'preinstalled', version: '2', boundary: 'desktop', modelMode: 'none',
  description: 'A fresh packaged machine exposes only its two declared applications and preserves removal and open sessions across restart.',
  timeoutMs: 180000, evidenceBytes: 67108864,
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/preinstalled.ts')
  },
  graders: [{id: 'membership', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{initial: string[]; reopened: string[]; sameMachine: boolean;
      retainedSessions: number; inferenceCalls: number}>('desktop/result')
    return {status: JSON.stringify(result.initial) === JSON.stringify(['agent-builder', 'assistant'])
      && JSON.stringify(result.reopened) === JSON.stringify(['assistant']) && result.sameMachine
      && result.retainedSessions === 2 && result.inferenceCalls === 0 ? 'pass' : 'fail',
      explanation: 'Default membership, explicit opening, persistent removal and retained sessions use the ordinary installed client without inference.',
      evidence: ['desktop/result', 'desktop/initial', 'desktop/reopened', 'desktop/history.bundle']}
  }}],
})
