import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'cloud-commercial-desktop', version: '1', boundary: 'desktop', modelMode: 'live', timeoutMs: 600000,
  evidenceBytes: 67108864, description: 'A fresh packaged desktop signs into the original public sandbox account, uses its shared paid allowance through a real Tool turn, manages renewal and retains Home across restart.',
  async run(context) {
    const {email, origin, accountId} = context.input
    assert.ok(typeof email === 'string' && /^delivered\+berry-commercial-[a-f0-9-]+@resend\.dev$/.test(email))
    assert.equal(origin, 'https://billing.stage.strawberry.ai')
    assert.equal(typeof accountId, 'string')
    const desktop = await DesktopDriver.open(context, {account: 'external', credentials: [], observerCredentials: ['BERRY_CLOUD_ACCEPTANCE_PASSWORD']})
    await desktop.run('evals/journeys/cloud-commercial.ts', {email, origin, accountId})
  },
  graders: [{id: 'native-commercial-cycle', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{checks: string[]}>('desktop/result')
    const expected = ['provider-keys-absent', 'same-paid-account', 'home-ready-without-setup', 'real-tool-settled',
      'undo-cancellation', 'cancel-renewal', 'same-home-after-restart', 'balance-retained', 'signout-signin',
      'continued-tool-after-restart-and-signin']
    return {status: expected.every(name => result.checks.includes(name)) ? 'pass' : 'fail',
      explanation: 'Actual Windows package with an isolated profile, real public Cloud, original sandbox subscription and no local provider keys. This qualifies the retained commercial journey, not production payments or capacity.',
      evidence: ['desktop/result']}
  }}],
})
