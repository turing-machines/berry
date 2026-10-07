import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'host-capabilities', version: '2', boundary: 'desktop', modelMode: 'none',
  description: 'Packaged notifications, one shared ConPTY screen and original process recovery after abrupt backend loss.',
  timeoutMs: 240000, evidenceBytes: 67108864,
  async run(context) {const desktop = await DesktopDriver.open(context); await desktop.run('evals/journeys/host-capabilities.ts')},
  graders: [{id: 'contracts', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{noticeRetained: boolean; sharedScreen: boolean; recovered: boolean; launches: string; assistantCalls: number;
      exclusiveInput: boolean; noReplay: boolean; detachedAlive: boolean}>('desktop/result')
    return {status: result.noticeRetained && result.sharedScreen && result.recovered && result.launches === 'once\n' && result.assistantCalls === 0
      && result.exclusiveInput && result.noReplay && result.detachedAlive ? 'pass' : 'fail',
      explanation: 'Literal feed rendering and claim retention, human and Tool input on one ConPTY screen, and authenticated recovery without another launch. OS toast visibility and live model quality are not inferred.',
      evidence: ['desktop/result', 'desktop/notice', 'desktop/terminal', 'desktop/detached', 'desktop/recovered', 'desktop/history.bundle']}
  }}],
})
