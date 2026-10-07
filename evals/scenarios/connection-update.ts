import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'connection-update', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 360000, evidenceBytes: 67108864,
  description: 'Configure search custody and explicitly continue an existing Home using the same packaged code and permissions in isolated Windows.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY']})
    await desktop.run('evals/journeys/connection-update.ts')
  },
  graders: [{id: 'retained-connection-update', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('desktop/result')
    const ok = result.originalUnchanged && result.homeUnchanged && result.draftRetained && result.availableAfterRestart
      && result.preparationChanged && result.permissionsUnchanged && result.dispatches === 0 && result.instanceCount === 1
    return {status: ok ? 'pass' : 'fail', explanation: 'A real packaged client reviews and applies a changed search connection to the same Home, retains its draft and original execution, and survives restart without inference or search. The native transcript witness is separate; this does not qualify external networking.',
      evidence: ['desktop/result', 'desktop/review.png', 'desktop/history.bundle']}
  }}],
})
