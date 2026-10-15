import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'resource-discovery', version: '2', boundary: 'desktop', modelMode: 'none', timeoutMs: 360000,
  description: 'An unchanged ordinary conversation discovers current resource authorization before/after login, reopening, Reset and disconnect without invoking the resource.',
  evidenceBytes: 67108864,
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/resource-discovery.ts')
  },
  graders: [{id: 'current-resource-observation', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{phases: {phase: string; permission: string}[]; providerDispatches: number; paidCalls: number}>('desktop/resource-discovery/result')
    const oauth = await evidence.json<Record<string, unknown>>('desktop/result')
    const browsers = oauth.browsers
    return {status: result.phases.map(item => item.phase).join(',') === 'before,connected,restarted,reset,disconnected'
      && result.phases.every(item => item.permission === 'not-granted') && result.providerDispatches === 0 && result.paidCalls === 0
      && ['connected', 'restarted', 'resetRetained', 'disconnected', 'secretsExcluded', 'permissionsUnchanged'].every(key => oauth[key] === true)
      && oauth.exchanges === 1 && oauth.registrations === 1 && oauth.handoff === 'desktop-system-browser'
      && Array.isArray(browsers) && browsers.length === 1 && typeof browsers[0] === 'string'
      && browsers[0].startsWith('Mozilla/') && !browsers[0].includes('Electron/') ? 'pass' : 'fail',
      explanation: 'Actual packaged conversation, system-browser OAuth and managed custody with a controlled provider. Custody survives restart/reset without login replay; resource visibility grants no operation and performs no provider probe. Real vendor health or generation quality is outside this witness.',
      evidence: ['desktop/resource-discovery/result', 'desktop/result', 'desktop/system-browser', 'desktop/oauth-peer', 'desktop/connected.png', 'desktop/history.bundle']}
  }}],
})
