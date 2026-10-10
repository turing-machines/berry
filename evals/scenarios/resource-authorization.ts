import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'resource-authorization', version: '2', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000,
  description: 'Packaged resource OAuth setup, exact custody, inert reopening, configured reset and disconnect against an isolated provider.',
  evidenceBytes: 67108864,
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/resource-authorization.ts')
  },
  graders: [{id: 'resource-connection', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    const browsers = result.browsers
    return {status: ['connected', 'restarted', 'resetRetained', 'disconnected', 'secretsExcluded', 'permissionsUnchanged'].every(key => result[key] === true)
      && result.exchanges === 1 && result.registrations === 1 && result.handoff === 'desktop-system-browser'
      && Array.isArray(browsers) && browsers.length === 1 && typeof browsers[0] === 'string'
      && browsers[0].startsWith('Mozilla/') && !browsers[0].includes('Electron/') ? 'pass' : 'fail',
      explanation: 'The actual packaged button opens the system browser against the controlled provider. Custody survives restart/reset without login replay. Real provider compatibility, hosted relay and mobile redirects require their own evidence.',
      evidence: ['desktop/result', 'desktop/system-browser', 'desktop/oauth-peer', 'desktop/connected.png', 'desktop/history.bundle']}
  }}],
})
