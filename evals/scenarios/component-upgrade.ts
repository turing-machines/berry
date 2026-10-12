import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'component-upgrade', version: '2', boundary: 'desktop', modelMode: 'none',
  description: 'Retain Web v1 acceptance, settings and completed work without migration, then explicitly grant and connect a current search installation to the original package through reviewed selection in the packaged Windows backend.',
  timeoutMs: 240000, evidenceBytes: 67108864,
  async run(context) {const desktop = await DesktopDriver.open(context); await desktop.run('evals/journeys/component-upgrade.ts')},
  graders: [{id: 'retained-agent', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{available: boolean; selectionRetained: boolean; outcomeRetained: boolean; resourceUpdated: boolean; reopenings: number; inferenceCalls: number}>('desktop/result')
    return {status: result.available && result.selectionRetained && result.outcomeRetained && result.resourceUpdated && result.reopenings === 2 && result.inferenceCalls === 0 ? 'pass' : 'fail',
      explanation: 'The packaged backend retains historical acceptance, selection and completed work, refuses implicit adoption of supplier-scoped search, and activates the reviewed resource update. No external search or model quality is measured.',
      evidence: ['desktop/before.bundle', 'desktop/opening/0', 'desktop/opening/1', 'desktop/updated', 'desktop/result', 'desktop/history.bundle']}
  }}],
})
