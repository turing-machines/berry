import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'service-restoration', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000, evidenceBytes: 33554432,
  description: 'Actual packaged private website, native boot identity, controlled prior-boot restoration, original receipts and explicit predecessor reconciliation.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/service-restoration.ts')
  },
  graders: [{id: 'service-restoration', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    const fields = ['bootRestored', 'originalReceipts', 'rendered', 'predecessorRefused', 'reconciledWithoutLaunch', 'explicitResume']
    return {status: fields.every(key => result[key] === true) && result.incarnation === 2 ? 'pass' : 'fail',
      explanation: 'Windows child/listener and browser are real; only old boot/missing terminal evidence is controlled. No physical OS reboot or public internet route is claimed.',
      evidence: ['desktop/result', 'desktop/restored.png', 'desktop/history.bundle']}
  }}],
})
