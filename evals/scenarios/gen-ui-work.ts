import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'gen-ui-work', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Packaged Windows client and native isolated machine: two concurrent child work chips, exact read-only feeds, inert replay and narrow dock.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/gen-ui-work.ts')
  },
  graders: [{id: 'workspace', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{starts: number; notices: number; instances: number; modelCalls: number; errors: string[]}>('desktop/result')
    return {status: result.starts === 2 && result.notices === 0 && result.instances === 1 && result.modelCalls === 0 && !result.errors.length ? 'pass' : 'fail',
      explanation: 'The shared journey preserves independent drafts, restores the original dock, supports narrow layout and files, and observes one admitted recipient without replay or inference.',
      evidence: ['desktop/result', 'desktop/parallel-work.png', 'desktop/parallel-work-complete.png', 'desktop/workspace-history.bundle']}
  }}],
})
