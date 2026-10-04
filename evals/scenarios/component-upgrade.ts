import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'component-upgrade', version: '1', boundary: 'desktop', modelMode: 'none',
  description: 'Upgrade an isolated Web v1 machine in the packaged Windows backend without replacing its accepted agent or search provider.',
  timeoutMs: 240000, evidenceBytes: 67108864,
  async run(context) {const desktop = await DesktopDriver.open(context); await desktop.run('evals/journeys/component-upgrade.ts')},
  graders: [{id: 'retained-agent', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{available: boolean; selectionRetained: boolean; outcomeRetained: boolean; reopenings: number; inferenceCalls: number}>('desktop/result')
    return {status: result.available && result.selectionRetained && result.outcomeRetained && result.reopenings === 2 && result.inferenceCalls === 0 ? 'pass' : 'fail',
      explanation: 'The packaged backend retains the exact accepted search dependency, agent selection and prior outcome across migration and reopening. No external search or model quality is measured.',
      evidence: ['desktop/before.bundle', 'desktop/opening/0', 'desktop/opening/1', 'desktop/result', 'desktop/history.bundle']}
  }}],
})
