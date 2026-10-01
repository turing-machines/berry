import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
export default scenario({
  id: 'desktop-failure', version: '1', description: 'Controlled failure after actual Windows startup.',
  boundary: 'desktop', modelMode: 'none', timeoutMs: 90000, evidenceBytes: 33554432,
  async run(context) {await (await DesktopDriver.open(context)).run('evals/fixtures/desktop-failure-journey.ts')},
  graders: [{id: 'failure-retained', version: '1', required: true, async assess(evidence) {
    await evidence.json('desktop/failure')
    return {status: 'fail', explanation: 'An observed failure cannot pass.', evidence: ['desktop/failure']}
  }}],
})
