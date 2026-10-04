import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'components', version: '1', boundary: 'desktop', modelMode: 'none',
  description: 'The packaged client edits installed Mail configuration, reopens with that exact selection and removes it without losing prior evidence.',
  timeoutMs: 240000, evidenceBytes: 67108864,
  async run(context) {const desktop = await DesktopDriver.open(context); await desktop.run('evals/journeys/components.ts')},
  graders: [{id: 'component-management', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{settingsApplied: boolean; removalRetained: boolean; originalOutcomeRetained: boolean;
      permissionSelectionApplied: boolean; browserViewAvailable: boolean; mailbox: string; inferenceCalls: number}>('desktop/result')
    return {status: result.settingsApplied && result.removalRetained && result.originalOutcomeRetained && result.browserViewAvailable
      && result.permissionSelectionApplied && result.mailbox === 'fixture@example.com' && result.inferenceCalls === 0 ? 'pass' : 'fail',
      explanation: 'Configuration, applied state, optional views and removal use the packaged UI and one installation owner. No real mail delivery or model quality is measured.',
      evidence: ['desktop/result', 'desktop/pending', 'desktop/reopened', 'desktop/removed', 'desktop/history.bundle']}
  }}],
})
