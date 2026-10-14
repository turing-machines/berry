import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'user-website-live', version: '1', boundary: 'desktop', modelMode: 'live',
  timeoutMs: 2400000, evidenceBytes: 536870912,
  description: 'The original Russian website request through the packaged Assistant, live media and mixed question input, with independent rendered-site observation.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY'],
      observerCredentials: ['HIGGSFIELD_EVALUATION_GRANT']})
    await desktop.run('evals/journeys/user-website-live.ts', context.input)
  },
  graders: [{id: 'working-website', version: '1', required: true, async assess(evidence) {
    const value = await evidence.json<{passed: boolean}>('desktop/result')
    return {status: value.passed ? 'pass' : 'fail', explanation: 'Requires original live generation receipts and independently rendered images and advancing video in the resulting website.',
      evidence: ['desktop/result', 'desktop/trace', 'desktop/site-desktop.png', 'desktop/site-mobile.png', 'desktop/history.bundle']}
  }}],
})
