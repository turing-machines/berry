import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'account-mail', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 300000,
  description: 'Manage account-owned address names and machine access in the packaged shared client, preserving drafts, conflicts and uncertain requests.',
  evidenceBytes: 33554432,
  async run(context) {const desktop = await DesktopDriver.open(context); await desktop.run('evals/journeys/account-mail.ts')},
  graders: [{id: 'mail-management', version: '1', required: true, async assess(evidence) {
    const value = await evidence.json<Record<string, boolean | string>>('desktop/result')
    const checks = ['readOnlyOpening', 'rename', 'aliases', 'copy', 'draftRetained', 'staleEdit', 'machineAccess', 'revocation',
      'lostResponse', 'restartRecovery', 'noDuplicate', 'narrowLayout', 'unavailable', 'deliveryHonesty', 'deliveryActivity']
    return {status: checks.every(key => value[key] === true) && value.service === 'controlled-http-fixture' ? 'pass' : 'fail',
      explanation: 'Packaged machine and shared UI use a controlled HTTP peer with retained State and real clipboard. SQL invariants have separate Cloud tests. This does not establish live delivery or receiving-domain cutover.',
      evidence: ['desktop/result', 'desktop/mail-state', 'desktop/mail.png', 'desktop/mail-narrow.png', 'desktop/history.bundle']}
  }}],
})
