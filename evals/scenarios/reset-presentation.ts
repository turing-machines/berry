import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'reset-presentation', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000, evidenceBytes: 33554432,
  description: 'Expanded groups follow page flow; reset immediately replaces settings with centered Berry progress, handles refusal and opens fresh Home.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/reset-presentation.ts')
  },
  graders: [{id: 'reset-presentation', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, boolean>>('desktop/result')
    const checks = ['groupsInFlow', 'responsive', 'cancelPreservesGeneration', 'immediateProgress', 'centeredLogo', 'exclusiveProgress',
      'refusalVisible', 'refusedDraftRetained', 'automaticHome', 'freshDraft', 'singleDispatch', 'observersRetired']
    return {status: checks.every(key => result[key] === true) ? 'pass' : 'fail',
      explanation: 'Actual packaged UI verifies nested groups, both widths and the entire controlled reset transition without touching the user profile or dispatching inference.',
      evidence: ['desktop/result', 'desktop/groups', 'desktop/expanded-390.png', 'desktop/expanded-1180.png', 'desktop/resetting.png', 'desktop/fresh-home.png']}
  }}],
})
