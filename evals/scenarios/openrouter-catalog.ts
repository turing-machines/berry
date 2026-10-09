import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'openrouter-catalog', version: '1', boundary: 'desktop', modelMode: 'none',
  description: 'The packaged provider supplies media models through the existing catalog and agent access UI, preserving grants and Targets across reopen without inference.',
  timeoutMs: 180000, evidenceBytes: 67108864,
  async run(context) {const desktop = await DesktopDriver.open(context, {credentials: []}); await desktop.run('evals/journeys/openrouter-catalog.ts')},
  graders: [{id: 'media-catalog', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{images: number; videos: number; grantsPreserved: boolean; targetsPreserved: boolean; visible: number; inferenceCalls: number}>('desktop/result')
    return {status: result.images === 7 && result.videos === 1 && result.grantsPreserved && result.targetsPreserved && result.visible === 8 && result.inferenceCalls === 0 ? 'pass' : 'fail',
      explanation: 'Eight media resources are visible as blocked choices in the actual packaged UI. Catalog inspection/reopen grants nothing, changes no accepted Target and dispatches no inference.',
      evidence: ['desktop/result', 'desktop/catalog', 'desktop/access.png', 'desktop/history.bundle']}
  }}],
})
