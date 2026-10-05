import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'components', version: '4', boundary: 'desktop', modelMode: 'none',
  description: 'The packaged client configures credentials, applies provider settings, edits Mail configuration and removes it without losing prior evidence.',
  timeoutMs: 240000, evidenceBytes: 67108864,
  async run(context) {const desktop = await DesktopDriver.open(context, {credentials: []}); await desktop.run('evals/journeys/components.ts')},
  graders: [{id: 'component-management', version: '4', required: true, async assess(evidence) {
    const result = await evidence.json<{settingsApplied: boolean; removalRetained: boolean; originalOutcomeRetained: boolean;
      permissionSelectionApplied: boolean; browserViewAvailable: boolean; credentialsConfigured: boolean; applyReopened: boolean; audioSourcesObserved: boolean; deviceUiRefreshed: boolean; mailbox: string; inferenceCalls: number}>('desktop/result')
    return {status: result.settingsApplied && result.removalRetained && result.originalOutcomeRetained && result.browserViewAvailable
      && result.permissionSelectionApplied && result.credentialsConfigured && result.applyReopened && result.audioSourcesObserved && result.deviceUiRefreshed && result.mailbox === 'fixture@example.com' && result.inferenceCalls === 0 ? 'pass' : 'fail',
      explanation: 'Configuration, applied state, optional views and removal use the packaged UI and one installation owner. Packaged audio enumerates endpoints through a granted Tool without opening a microphone. No audio capture, real mail delivery or model quality is measured.',
      evidence: ['desktop/result', 'desktop/device-ui', 'desktop/audio-sources', 'desktop/pending', 'desktop/reopened', 'desktop/removed', 'desktop/history.bundle']}
  }}],
})
