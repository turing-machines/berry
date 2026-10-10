import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'agent-workspace', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Packaged Windows client and native isolated machine: admitted work chips, shared main/dock workspace, files and one settled notification.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/agent-workspace.ts')
  },
  graders: [{id: 'workspace', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{starts: number; notices: number; instances: number; modelCalls: number; errors: string[]}>('desktop/result')
    return {status: result.starts === 1 && result.notices === 1 && result.instances === 2 && result.modelCalls === 0 && !result.errors.length ? 'pass' : 'fail',
      explanation: 'The shared journey preserves independent drafts, restores the original dock, supports narrow layout and files, and observes one admitted recipient without replay or inference.',
      evidence: ['desktop/result', 'desktop/working.png', 'desktop/finished.png', 'desktop/workspace-history.bundle']}
  }}],
})
