import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'cloud-account', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000,
  description: 'Install the optional Cloud connection, open and cancel native browser authorization, and retain its machine identity across packaged desktop reopening.',
  evidenceBytes: 33554432,
  async run(context) {const desktop = await DesktopDriver.open(context, {credentials: []}); await desktop.run('evals/journeys/cloud-account.ts')},
  graders: [{id: 'native-account-management', version: '1', required: true, async assess(evidence) {
    const value = await evidence.json<{optional: boolean; browserIPC: boolean; refusedForeignMachine: boolean; cancelled: boolean; retained: boolean}>('desktop/result')
    return {status: Object.values(value).every(item => item === true) ? 'pass' : 'fail',
      explanation: 'Packaged local authorization UI, finite browser IPC and retained identity are checked without opening the user browser or creating a Cloud account. This does not prove live provider access or a completed browser login.',
      evidence: ['desktop/result', 'desktop/signed-out', 'desktop/cancelled', 'desktop/reopened', 'desktop/account.png', 'desktop/history.bundle']}
  }}],
})
