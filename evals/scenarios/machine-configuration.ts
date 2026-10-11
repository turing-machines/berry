import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'machine-configuration', version: '1', boundary: 'desktop', modelMode: 'none',
  description: 'The packaged machine persists flat package selections and keeps available agent work usable after an optional component is removed.',
  timeoutMs: 240000, evidenceBytes: 67108864,
  async run(context) {
    // This checks package removal/restoration, not credential import. Borrowed
    // credentials would change the initial Tool identity without belonging to
    // the later explicit, credential-free component selection.
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/machine-configuration.ts')
  },
  graders: [{id: 'configuration-and-continuation', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{configurationRetained: boolean; selectionRetained: boolean; warningVisible: boolean;
      missingCallRefused: boolean; availableWorkCompleted: boolean; restored: boolean; externalCalls: number}>('desktop/result')
    return {status: result.configurationRetained && result.selectionRetained && result.warningVisible && result.missingCallRefused
      && result.availableWorkCompleted && result.restored && result.externalCalls === 0 ? 'pass' : 'fail',
      explanation: 'Exact application selection, explicit package overrides, removal, refusal and restoration are observed in an isolated packaged desktop. No provider request or model quality is measured.',
      evidence: ['desktop/configured', 'desktop/removed', 'desktop/restored', 'desktop/warning.png', 'desktop/result', 'desktop/history.bundle']}
  }}],
})
