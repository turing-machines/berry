import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'routing-desktop', version: '2', boundary: 'desktop', modelMode: 'live',
  timeoutMs: 600000, evidenceBytes: 134217728,
  description: 'Packaged Assistant routes actual Agent Builder discussion, preserves its exact instance after restart, and exposes the same permitted work through both readers.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY']})
    await desktop.run('evals/journeys/routing.ts')
  },
  graders: [{id: 'packaged-routing', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{cases: number; readerAgreement: boolean; restarted: boolean; rendered: boolean}>('desktop/result')
    return {status: result.cases === 3 && result.readerAgreement && result.restarted && result.rendered ? 'pass' : 'fail',
      explanation: 'Requires three real UI requests, one unchanged delivery each, distinct projects, exact continuation after packaged restart, visible answers and common permitted work observations. Does not qualify every model, native account or media generation.',
      evidence: ['desktop/result', 'desktop/cases', 'desktop/readers', 'desktop/history.bundle']}
  }}],
})
