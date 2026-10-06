import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'mail-component-upgrade', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000,
  description: 'Review and update retained Resend 2 and Account Mail 1 descriptors through the packaged UI, preserving settings, permissions and completed work across restart.', evidenceBytes: 33554432,
  async run(context) {const desktop = await DesktopDriver.open(context, {credentials: []}); await desktop.run('evals/journeys/mail-component-upgrade.ts')},
  graders: [{id: 'reviewed-mail-update', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, boolean>>('desktop/result')
    return {status: ['reviewed', 'settingsRetained', 'permissionsRetained', 'outcomeRetained', 'applied'].every(key => result[key]) ? 'pass' : 'fail',
      explanation: 'The actual packaged component UI updates the exact retired descriptor pair without changing saved configuration, authority or completed work. No provider credentials or correspondence are used.',
      evidence: ['desktop/result', 'desktop/before', 'desktop/selected', 'desktop/applied', 'desktop/mail-update.png', 'desktop/history.bundle']}
  }}],
})
