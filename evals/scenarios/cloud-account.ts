import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'cloud-account', version: '2', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000,
  description: 'Open the built-in account, validate shared RN forms without external dispatch, and retain account identity across packaged desktop reopening.',
  evidenceBytes: 33554432,
  async run(context) {const desktop = await DesktopDriver.open(context, {credentials: []}); await desktop.run('evals/journeys/cloud-account.ts')},
  graders: [{id: 'native-account-management', version: '2', required: true, async assess(evidence) {
    const value = await evidence.json<{builtIn: boolean; nativeForms: boolean; noBrowserHandoff: boolean; retained: boolean}>('desktop/result')
    return {status: Object.values(value).every(item => item === true) ? 'pass' : 'fail',
      explanation: 'Packaged built-in RN forms and retained identity are checked without opening a browser or creating a live account. Controlled API tests cover sign-in and custody separately; this does not prove live payment or billed inference.',
      evidence: ['desktop/result', 'desktop/signed-out', 'desktop/reopened', 'desktop/account.png', 'desktop/history.bundle']}
  }}],
})
