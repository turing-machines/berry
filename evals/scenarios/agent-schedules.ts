import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'agent-schedules', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 240000, evidenceBytes: 67108864,
  description: 'Packaged schedule management, lost command acknowledgement, direct/background identity, narrow UI, explicit notification, same-instance input and SQLite reopen.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/agent-schedules.ts')
  },
  graders: [{id: 'background-agents', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{schedules: number; modelCalls: number; notices: number; scheduledInputs: number; createRequests: number; errors: string[]}>('desktop/result')
    return {status: result.schedules === 4 && result.modelCalls === 2 && result.notices === 1 && result.scheduledInputs === 1 && result.createRequests === 2 && !result.errors.length ? 'pass' : 'fail',
      explanation: 'One exact creation survives acknowledgement loss. The same ordinary agent runs directly and in the background; timer input remains sourced, quiet work stays quiet and explicit notice occurs once across reopen. Controlled semantics do not grade live model quality.',
      evidence: ['desktop/result', 'desktop/lost-acknowledgement.png', 'desktop/narrow-editor.png', 'desktop/schedule-activity.png', 'desktop/scheduled-input.png', 'desktop/reopened-schedules.png', 'desktop/background-history.bundle']}
  }}],
})
