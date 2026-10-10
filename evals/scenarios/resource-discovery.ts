import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'resource-discovery', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 360000,
  description: 'An unchanged ordinary conversation discovers current resource authorization before/after login, reopening, Reset and disconnect without invoking the resource.',
  evidenceBytes: 67108864,
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/resource-discovery.ts')
  },
  graders: [{id: 'current-resource-observation', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{phases: {phase: string; permission: string}[]; providerDispatches: number; paidCalls: number}>('desktop/resource-discovery/result')
    const oauth = await evidence.json<{exchanges: number; permissionsUnchanged: boolean}>('desktop/result')
    return {status: result.phases.map(item => item.phase).join(',') === 'before,connected,restarted,reset,disconnected'
      && result.phases.every(item => item.permission === 'not-granted') && result.providerDispatches === 0 && result.paidCalls === 0
      && oauth.exchanges === 1 && oauth.permissionsUnchanged ? 'pass' : 'fail',
      explanation: 'Actual packaged conversation and managed custody with a controlled OAuth provider. Resource visibility grants no operation and performs no provider probe. Real vendor health or generation quality is outside this witness.',
      evidence: ['desktop/resource-discovery/result', 'desktop/result', 'desktop/history.bundle']}
  }}],
})
