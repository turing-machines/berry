import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'resource-authorization', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000,
  description: 'Packaged resource OAuth setup, exact custody, inert reopening, configured reset and disconnect against an isolated provider.',
  evidenceBytes: 67108864,
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/resource-authorization.ts')
  },
  graders: [{id: 'resource-connection', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    return {status: ['connected', 'restarted', 'resetRetained', 'disconnected', 'secretsExcluded', 'permissionsUnchanged'].every(key => result[key] === true)
      && result.exchanges === 1 && result.registrations === 1 ? 'pass' : 'fail',
      explanation: 'Actual packaged setup and custody survive restart/reset without login replay. The observer follows the controlled authorization handoff over HTTP; real provider login, the OS browser launch, hosted relay and mobile redirects are separate gates.',
      evidence: ['desktop/result', 'desktop/connected.png', 'desktop/history.bundle']}
  }}],
})
