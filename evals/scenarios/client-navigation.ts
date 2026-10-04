import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'client-navigation', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000, evidenceBytes: 67108864,
  description: 'The packaged client separates agent launch, management and saved work, preserves exact instances after a provider becomes unavailable, and keeps diagnostics behind disclosure.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/client-navigation.ts')
  },
  graders: [{id: 'navigation', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{disclosure: boolean; exactInstances: boolean; removalConfirmed: boolean; historyRetained: boolean;
      narrowLayout: boolean; inferenceCalls: number}>('desktop/result')
    return {status: result.disclosure && result.exactInstances && result.removalConfirmed && result.historyRetained && result.narrowLayout && result.inferenceCalls === 0 ? 'pass' : 'fail',
      explanation: 'Actual packaged Windows navigation, update review, both themes, narrow layout and removal preserve installed membership and retained work. No provider inference or live agent quality is measured.',
      evidence: ['desktop/result', 'desktop/initial', 'desktop/unavailable', 'desktop/agents-light.png', 'desktop/agents-dark.png', 'desktop/work.png', 'desktop/narrow.png', 'desktop/diagnostics.png', 'desktop/history.bundle']}
  }}],
})
