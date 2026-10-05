import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'desktop-cancellation', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 120000, evidenceBytes: 67108864,
  description: 'Controlled cooperative cancellation of an owned native desktop after it connects to its isolated machine.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/cancellation.ts')
  },
  graders: [{id: 'cancellation-history', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{waiting: boolean}>('desktop/cancellation-ready')
    return {status: result.waiting ? 'pass' : 'fail', explanation: 'The cancellation witness reached its own connected machine and retained History before its Job Object closed.', evidence: ['desktop/cancellation-ready', 'desktop/history.bundle']}
  }}],
})
